# Module · Nginx

> Status: §0 is v1 (built 2026-12-23, checked on a real node, released in 0.1.0-alpha.52); the sections after it are the earlier Draft and stay as the wider design. Where they differ, §0 and [ADR-0014](../adr/0014-nginx-sites-live-on-the-node.md) win. · Agent module: `nginx` · Capability: `nginx` · External details: [kb/nginx.md](../kb/nginx.md)

## 0. v1 scope (2026-12-23)

Nginx sites were the last open P0 feature. The director asked on 2026-12-23 to move the project forward; the strategy docs had it frozen to security fixes until the February 2027 review, so that request is the reason this work exists. Scope and defaults below are Claude's, open to review.

| In v1 | Deferred, and why |
|---|---|
| Sites from three templates (proxy, static files, redirect), with domains, IPv6, WebSocket, body limit and timeout | Several upstreams, extra locations, access rules, basic auth, PHP, HTTP/3: each is more form than most sites need |
| HTTPS with certificate files **already on the node** (certbot and similar), listed for choosing | Sending a panel certificate to a node (`cert.deploy`): private keys leave the panel, so it gets its own design. Until then the Certificates page serves the panel only |
| Test, apply, automatic rollback; enable, disable, remove; conflict and hand-edit detection | A raw editor (ADR-0014), and restoring old versions in the UI. The agent already keeps the last 20 files per site in `/var/lib/unpanel-agent/backups/nginx/<slug>/` |
| Read-only list of other `server` blocks; access and error logs; test and reload buttons | Editing files Unpanel did not write; log streaming; `nginx.dump` |

Contract: `packages/protocol/src/methods/nginx.ts` and the renderer `nginx-render.ts` beside it (frozen for v1; extend, do not reshape). The browser imports both through `@unpanel/protocol/nginx`.

### 0.1 Files

One file per site, `<conf dir>/conf.d/unpanel-<slug>.conf`, and nothing shared: the WebSocket `map` has a per-site variable (`$unpanel_upgrade_<8 hex of the slug's hash>`; the slug itself made it too long for Nginx's default `variables_hash_bucket_size` from 31 characters on) and TLS settings are inline, so no include or map can clash with the user's. A disabled site is the same file named `unpanel-<slug>.conf.disabled`, which `conf.d/*.conf` does not match. The header:

```nginx
# Managed by Unpanel. Edits made here are detected, and replaced when the site is next saved.
# unpanel-site: {"slug":"my-app",...}
# unpanel-sha256: <hash of the description line and everything below this line>
```

- `hash` (in requests) covers the whole file; the header's checksum covers the description and the body and answers "was this edited by hand?" (`modified`).
- Saving a site as disabled skips the folder, certificate, port and `conf.d` include checks, so a site whose files have vanished can still be switched off.
- A file whose description is missing or fails validation is listed with `spec: null`. It can be removed, not edited.
- `/var/www/unpanel-acme` (0755) answers `/.well-known/acme-challenge/` on every managed site, on both ports. `certbot --webroot -w /var/www/unpanel-acme` works on any node. The page suggests it with `--deploy-hook "systemctl reload nginx"`: a renewal replaces the files, but a running Nginx keeps the old certificate until it reloads. The Certificates page finds the folder by itself on the panel's own machine.

### 0.2 Applying a change

1. One change at a time per node; a second one answers `E_BUSY`.
2. Refuse before writing: `E_CAPABILITY_MISSING` without Nginx, `E_PRECONDITION` when Nginx does not load `conf.d`, a static root is, or contains, a system or Unpanel folder (same deny list as Files, plus `/`, `/etc`, `/root`, `/proc`, `/sys`, `/dev`, `/boot`; so `/var` and `/var/lib` are refused too) or is not a folder, or is outside what Files may reach on this node (`UNPANEL_FILES_ALLOW`, or `UNPANEL_FILES=off`, which refuses every folder), a certificate file is missing, a managed name or `/var/www/unpanel-acme` is a link, or a running Nginx would need port 80 or 443 while another program holds it (`nginx -t` ignores that and the failed reload only reaches the error log); `E_CONFLICT` when the file's hash is not `expectedHash` or a new slug is taken (enabled or disabled); `E_NOT_FOUND` when the site to change is gone.
3. Back up the current file, write the new one to a temporary name outside the include pattern, then rename it over. The file is read again just before writing, so an edit saved in the meantime is an `E_CONFLICT`. From the first write until the test passes, `backups/nginx/.change-in-progress.json` holds the previous files: an agent that starts and finds it puts them back, unless someone has edited the site since. Without it, a crash in those seconds would leave an untested file for Nginx's next start.
4. `nginx -t`. If it fails, put the previous files back and test again: the answer is `status: "rejected"` with the output, and `alreadyBroken` says whether the second test failed too. One exception: when both tests fail, a removal or a save as disabled is kept, Nginx is not reloaded, and the answer is `applied` with `stillFailing` holding the output. Two sites that lost the same certificate would otherwise keep each other from being switched off.
5. Reload through systemd when it manages Nginx, otherwise `nginx -s reload`. If the reload fails or Nginx is not running a second later, put the files back, reload again and answer `rejected`. If Nginx was not running to begin with, keep the change, do not start it, and answer `reloaded: false`.

Removing follows the same steps. `[warn]` lines (such as `conflicting server name`) come back as `warnings`; they do not stop a change.

### 0.3 Panel and page

- Owners and admins only. Reads need no confirmation; `apply`, `remove` and `reload` need a sudo session and are audited with the slug as target (Q19). A `rejected` answer is an HTTP 200 with that status and is audited as an error with `E_PRECONDITION`.
- `POST /api/v1/nodes/:id/nginx/<operation>`, one per method, like Services.
- The page: a status line (version, running, test result), managed sites, other sites (read-only), and a site form with a live preview of the file. The capability is reported by every Linux agent of this release or later, installed or not, so installing Nginx needs no agent restart; `status` says `installed: false`.

## 1. Detection

- `nginx -V` (output on stderr): version, `--conf-path`, `--prefix`, compiled modules (whether `http_v2`, `http_v3`, `stream`, `http_stub_status` are present);
- Service management: systemd if `systemctl is-enabled nginx` succeeds, otherwise `nginx -s`;
- Config layout: use `nginx -T` (full config dump) to check whether the http block includes `conf.d/*.conf` and/or `sites-enabled/*`;
- OpenResty (`openresty -V`) is recognized too: different paths, same behavior.

Capability metadata: `{version, confPath, layout: "debian"|"confd"|"custom", includesConfD: boolean, modules: [...], managedBy: "systemd"|"signal"}`.

## 2. Management model (non-invasive)

The panel only manages **its own, clearly marked files** and never edits the user's existing configuration:

| File | Purpose |
|---|---|
| `/etc/nginx/conf.d/unpanel-00-maps.conf` | Shared http-level definitions, e.g. the WebSocket `map $http_upgrade $connection_upgrade` |
| `/etc/nginx/conf.d/unpanel-<slug>.conf` | One file per managed site |
| `/etc/nginx/unpanel/snippets/acme.conf` | `location ^~ /.well-known/acme-challenge/ { root /var/lib/unpanel-agent/acme; default_type text/plain; }` |
| `/etc/nginx/unpanel/snippets/proxy.conf` | Common reverse-proxy headers |
| `/etc/nginx/unpanel/snippets/ssl.conf` | TLS parameters (protocols, ciphers, session cache, OCSP stapling off — see the KB for why) |

The first line of every managed file:

```nginx
# Managed by Panel (site=<id>, rev=<revId>). Manual edits will be detected and may be overwritten.
```

If `nginx -T` shows that `conf.d/*.conf` is not included (a few custom installs), the UI asks the user to add `include /etc/nginx/conf.d/unpanel-*.conf;` inside `http {}` and offers a one-click fix (showing the diff, requiring confirmation, and going through the same test-and-rollback flow).

## 3. Site model

```ts
interface SiteSpec {
  serverNames: string[];                    // each must match ^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$ or be an IP
  listen: { http: boolean; https: boolean; http2: boolean; http3?: boolean; ipv6: boolean; defaultServer?: boolean };
  tls?: { certificateId: string; forceHttps: boolean; hsts?: { maxAge: number; includeSubDomains: boolean } };
  template:
    | { kind: "reverse_proxy"; upstreams: string[] /* http(s)://host:port or unix:/path */;
        websocket: boolean; preserveHost: boolean; timeouts?: { connect: number; read: number; send: number };
        bodyLimit?: string /* "50m" */; headers?: Record<string, string>; buffering?: boolean }
    | { kind: "static"; root: string; index: string[]; spa: boolean; autoindex: boolean }
    | { kind: "redirect"; to: string; code: 301 | 302 | 307 | 308; preservePath: boolean }
    | { kind: "php_fpm"; root: string; socket: string };          // P2
  locations?: { path: string; upstream?: string; root?: string; extra?: string }[];  // extra locations
  access?: { allow: string[]; deny: string[]; basicAuth?: { realm: string; users: { name: string; hash: string }[] } };
  gzip: boolean;
  logs: { access: boolean; error: boolean };   // paths fixed at /var/log/nginx/unpanel-<slug>.{access,error}.log
  extra?: string;                              // inserted verbatim into the server block (requires nginx:danger)
}
```

Two modes:

- **Template mode**: the panel renders the config from `SiteSpec`. The renderer is a pure TypeScript function with strict field validation: no field may contain `;`, `{`, `}`, newlines, or `$` (except `extra`), preventing config injection.
- **Raw mode**: the user edits the full config text; requires `nginx:danger`.

A template-mode site can be "converted to raw" at any time (one way; it can no longer be edited with the form afterwards).

## 4. Apply flow (test → apply → roll back)

```mermaid
sequenceDiagram
  participant M as Panel
  participant A as Agent
  M->>M: Render config → check referenced certificates are deployed to this node (deploy first if not)
  M->>A: nginx.site.apply {slug, content, expectedHash?}
  A->>A: Acquire the node-level nginx lock
  A->>A: Current file hash ≠ expectedHash → E_CONFLICT (edited by hand; user decides)
  A->>A: Back up current file → write new file atomically
  A->>A: nginx -t
  alt Test fails
    A->>A: Restore backup (or delete the new file)
    A-->>M: E_PRECONDITION {stderr}
  else Test passes
    A->>A: systemctl reload nginx (or nginx -s reload)
    A->>A: After 1 s, confirm nginx is still active
    A-->>M: ok {hash}
  end
```

- `nginx -t` checks the whole configuration, so the new file must be in its real location before testing; the lock is held throughout and failures are reverted immediately.
- `nginx -t` errors include locations like `in /etc/nginx/conf.d/unpanel-x.conf:23`; the UI parses them and jumps to the line in the editor.
- Every successful apply is recorded in `config_revisions`. The UI shows history, diffs, and one-click rollback to any revision (rollback uses the same flow).
- Deleting a site: delete file → test → reload; restore on failure.

## 5. Other methods

| Method | Risk | Notes |
|---|---|---|
| `nginx.status` | read | Version, running state, worker count, master start time, config test result |
| `nginx.test` | read | Run `nginx -t` only and return the output |
| `nginx.reload` / `nginx.restart` | write | Test first; act only if it passes |
| `nginx.dump` | read | `nginx -T`, for read-only browsing of the full config in the UI |
| `nginx.sites.discover` | read | Parse unmanaged `server` blocks from `nginx -T` (server_name, listen, file) for read-only display |
| `nginx.file.read` / `nginx.file.write` | read / danger | Read/write any file under `/etc/nginx`; writes use the same test-and-rollback flow |
| `nginx.logs` | read (stream) | Access/error logs for a site or globally |
| `nginx.drift` | read | Current hashes of all managed files, for drift detection |

## 6. Certificate integration

- Sites reference a `certificateId`. Before applying a site, the panel makes sure the certificate is deployed to `/etc/unpanel-agent/certs/<certName>/` and points `ssl_certificate` and `ssl_certificate_key` there.
- After renewal, deployment includes "test Nginx config and reload" (see [certificates.md](./certificates.md)).
- Managed sites with HTTP listening automatically include the `acme.conf` snippet, so HTTP-01 needs no extra setup.

## 7. P2

- Per-minute status code distribution from managed sites' access logs, for 5xx-ratio alerts and traffic overview;
- `stub_status` parsing for connection metrics;
- Caddy support (behind a `WebServer` interface; see [open-questions.md](../open-questions.md) Q6).
