# Open questions

> Status: living document. Every item has a **current default**; development proceeds on the default. Once confirmed or overturned, move it to "Decided" and link the ADR.

## Open

| # | Question | Current default | Affects | Ref |
|---|---|---|---|---|
| Q6 | Support Caddy / OpenResty? | v1: Nginx only, with a web-server abstraction left open | nginx module | [modules/nginx.md](./modules/nginx.md) |
| Q7 | Support Podman? | Not guaranteed in v1; may work through its Docker-compatible API | docker module | [modules/docker.md](./modules/docker.md) |
| Q8 | Support non-systemd distros (Alpine/OpenRC)? | No | Deployment, services module | [design/09](./design/09-deployment.md) |
| Q9 | App store / one-click templates? | Not in v1; Compose stack management covers it | docker module | — |
| Q10 | Depend on restic for backups? | No; built-in tar + gzip + encryption, optional restic when detected | backup module | [modules/backup.md](./modules/backup.md) |
| Q12 | SQLite driver | better-sqlite3; evaluate `node:sqlite` during M0 | Panel, packaging | [ADR-0006](./adr/0006-sqlite-drizzle.md) |
| Q13 | Who may use the file manager, and when must they confirm their identity? | Owners and admins only. Listing needs no confirmation; reading contents, downloading and every change need a sudo session (identity confirmed in the last five minutes) | Files, RBAC | [modules/terminal-files.md](./modules/terminal-files.md) §2.1 |
| Q14 | Can an existing certificate change its HTTP-01 validation method (temporary listener ↔ web root)? | No. The method is fixed at issuance and reused by every renewal; request a new certificate for the domain to switch | Certificates | [modules/certificates.md](./modules/certificates.md) §3.2.1 |
| Q16 | Should the website send Chinese-language browsers to `/zh/` automatically? | No. Both languages link to each other in the navigation; search engines get `hreflang` alternates | Website | [design/11](./design/11-website.md) §5 |
| Q17 | Should the website answer unknown paths with 404, or keep sending them to `index.html`? | 404 (`try_files $uri $uri/ =404;`). The fallback made `/robots.txt`, `/sitemap.xml` and every mistyped URL a soft 404, and the site has no client-side routes. The host's plain 404 page is enough until the site has more than two pages (2026-11-03). Applied on the host 2026-11-04 by Claude at the director's go-ahead: `/etc/nginx/sites-available/unpanel.codenav.dev`, `location /` now `try_files $uri $uri/ =404;` (backup `.bak-2026-11-04`), reloaded after `nginx -t`; site deployed from main the same day (Deploy website run 41773645319, tag v0.1.0-alpha.50). Checked: `/robots.txt` text/plain, `/sitemap.xml` text/xml, `/nope-xyz` 404, `/zh` 301 → `/zh/`, installers and `channels.json` unchanged | Website, host config | [design/11](./design/11-website.md) §7 |
| Q18 | Who may use the Services page (systemd units and their journal), and when must they confirm their identity? | Owners and admins only, like the file manager (journals can hold secrets). Listing, reading unit files and logs need no confirmation; every change (start, stop, restart, reload, enable, disable, daemon-reload) needs a sudo session. Stopping or disabling a protected unit also needs its name typed; the agent's own unit cannot be changed at all (2026-11-06, Claude's default, pending the director's review) | Services, RBAC | [modules/services.md](./modules/services.md) §0, §2 |
| Q19 | Who may manage Nginx sites, and when must they confirm their identity? | Owners and admins only, like Services (access logs hold addresses and URLs). Reading sites, certificates and logs and running a test need no confirmation; saving, enabling, disabling, removing and reloading need a sudo session (2026-12-23, Claude's default, pending the director's review) | Nginx, RBAC | [modules/nginx.md](./modules/nginx.md) §0 |
| Q20 | Do a node's Files limits also apply to folders published by Nginx sites? | Yes. A static site's folder must be inside `UNPANEL_FILES_ALLOW` when that is set, and `UNPANEL_FILES=off` refuses every static site; proxies and redirects are unaffected, and an existing site can still be disabled or removed. Alternatives: ignore the limits and document the gap (a compromised panel could publish folders the node's owner closed to it), or a separate `UNPANEL_NGINX_ROOTS` setting (one more thing to configure) (2026-12-23, Claude's default after the independent review, pending the director's review) | Nginx, Files | [modules/nginx.md](./modules/nginx.md) §0.2 |

## Decided

| # | Question | Decision | Ref |
|---|---|---|---|
| Q1 | Connection direction between panel and agents | Agents dial the panel (WSS; Unix socket for the local agent). Nodes open no ports | [ADR-0002](./adr/0002-agent-initiated-connection.md) |
| Q2 | User model | Switchable: single-user mode by default, team mode with node-scoped RBAC. One authorization engine in both modes | [ADR-0009](./adr/0009-multi-user-rbac.md), [design/04](./design/04-auth.md) §12.5 |
| Q3 | Frontend component library | Ant Design Vue 4, with our own wrappers for signature visuals and a single theme source to limit exposure to its slow release cadence | [ADR-0007](./adr/0007-ant-design-vue.md) |
| Q4 | Agent implementation language | Node (TypeScript), protocol kept language-agnostic | [ADR-0008](./adr/0008-node-agent-language-agnostic-protocol.md) |
| Q5 | Project name | **Unpanel** ("the server panel that doesn't act like one"). Binaries `unpanel` / `unpanel-agent`; paths `/etc/unpanel`, `/var/lib/unpanel`, `/run/unpanel`; units `unpanel.service` / `unpanel-agent.service`; env prefix `UNPANEL_`. Repository: `codenav-ltd/unpanel`; project domain: `unpanel.codenav.dev` ([kb/release-process.md](./kb/release-process.md) §2) | [kb/conventions.md](./kb/conventions.md) §3 |
| Q11 | License | AGPL-3.0-or-later (replaces the MIT license of the initial commit; no code had been published under it). Bundled third-party code must be permissive; no code copied from other panels; source link in the UI | [ADR-0011](./adr/0011-agpl-license.md), [kb/conventions.md](./kb/conventions.md) §10–11 |
| Q15 | How do remote agents learn a new panel address? | Over the live connection: `agent.endpoint.update` when the address or certificate changes and when an agent connects with an older address. The agent probes the new address, saves it first and keeps earlier ones as fallbacks. A sudden IP change cannot be announced, so Settings recommends a domain | [design/03](./design/03-node-lifecycle.md) §11 |
