# 07 · HTTP and Browser WebSocket API

> Status: Draft

This is the v1 API design, including routes and conventions not yet shipped (custom/tag-based role bindings, API tokens, general sudo mode, generic streams and several modules). Alpha.25 includes single/team mode, built-in roles, explicit node scopes and demo locks; see [the shipped user API](../kb/users-and-permissions.md). Current handlers are in `apps/panel/src/http/api.ts`, `auth/account-api.ts`, `auth/users-api.ts`, `http/services.ts`, `tls/api.ts` and `alerts/api.ts`; use their shared contracts when implementing a client.

## Current alert API

All routes below are prefixed with `/api/v1/alerts`, require an owner or administrator session, and return `{ data: ... }` or `{ error: { code, message } }`. Mutating requests check a supplied Origin against the panel's allowed origin. Credentials never appear in response objects.

- `GET` at the base path: rules, incidents, redacted channels and the latest delivery records.
- `POST /rules`, `PUT /rules/:id`, `DELETE /rules/:id`: configure or remove rules.
- `POST /incidents/:id/acknowledge`, `POST /incidents/:id/silence`: acknowledgement or a bounded silence in seconds; zero resumes notifications.
- `POST /channels/email`, `PUT /channels/:id/email`: select a shared `emailMethodId`, recipients and channel settings. Credentials are managed once under Settings → Email. Legacy inline SMTP/Resend/Postmark payloads remain compatible, with shared-use safeguards.
- `PUT /channels/:id/telegram`: edit a Telegram channel's name, enabled state and severity filter.
- `PATCH /channels/:id`, `DELETE /channels/:id`, `POST /channels/:id/test`: enable/disable, remove or enqueue a rate-limited delivery test. Explicit rule references must be changed before removing their channel.
- `POST /telegram/setup`: start owner-bound discovery from a bot token. `POST /telegram/:id/poll` and `/restart` discover or reset conversation candidates. `POST /telegram/:id/confirm` saves an explicitly selected candidate; optional `channelId` reconnects an existing channel. `DELETE /telegram/:id` cancels the temporary session.

Payload and response types are in `packages/shared/src/alerts.ts`. Setup sessions expire after ten minutes and are never persisted. All alert settings mutations and setup lifecycle actions are audited; routine polling is omitted from success logs.

## Current sign-in restriction errors

Password login errors may include `ipAttemptsLeft` and `panelAttemptsLeft`. From alpha.32, these warnings are retained on retries blocked by existing restrictions. Concurrent active restrictions are returned as `restrictionWarnings: [{ code, message, retryAfter? }]`, in addition to the primary error; wait times are seconds for each restriction. Clients should show every warning and omit expired or disabled restrictions.

## Current security update API

All paths below have the `/api/v1` prefix. `GET /updates` requires a session and returns `{ data: { current, update, versions, error, security } }`. `versions` is the bounded release catalog with compatibility availability, reason, changes, known issues, and features lost by a downgrade. Security includes only affected, published advisories, the effective policy, last check time, automatic-install eligibility time and any hold reason. Network failures retain known warnings and pause unattended installation. Checks are coalesced and cached for 60 seconds. `GET /updates/history` requires a session and returns the newest 50 locally measured update/downgrade operations; traces contain versions, status and step durations, not logs or secrets.

`GET /updates/policy` requires an owner. `POST /updates/policy` also requires recent account reauthentication and accepts `{ criticalAction: "notify" | "install_after_deadline", graceHours: 6 | 24 | 72, notifyChannels: boolean }`. Saving is audited. `POST /updates?version=<reviewed-version>` requires an owner or administrator; a changed or incompatible offered version returns a conflict. Explicit version confirmation is mandatory for downgrades and releases requiring manual review. Node scopes do not grant panel-update authority.

See [security updates](../kb/security-updates.md) for the policy, notification and registry contract.

## Current Services API

Implemented in `apps/panel/src/http/services.ts`; the methods and schemas are in `packages/protocol/src/methods/service.ts` ([modules/services.md](../modules/services.md), Q18 in [open-questions.md](../open-questions.md)). Every operation is `POST /api/v1/nodes/:id/service/<operation>` with a JSON body holding the method's parameters (an empty body means none). Success is `200 { "data": <method result> }`; failure is `{ "error": { code, message } }` with the status from the protocol's error table.

| Operation | Risk | Body |
|---|---|---|
| `list`, `timers` | read | `{}` |
| `get`, `cat` | read | `{ unit }` |
| `logs` | read | `{ units[1..4], lines?, cursor?, since?, until?, priority?, grep? }` |
| `action` | write | `{ unit, action: start \| stop \| restart \| reload \| try-restart, confirm? }` |
| `enable` | write | `{ unit, now? }` |
| `disable` | write | `{ unit, now?, confirm? }` |
| `daemonReload` | write | `{}` |

- Owners and admins only, on nodes they can see (`E_FORBIDDEN` 403 otherwise). Anonymous requests get `E_UNAUTHENTICATED` 401.
- Reads need no step-up. Writes need a sudo session: `E_SUDO_REQUIRED` 403.
- Parameters are validated with the protocol schema: `E_INVALID_PARAMS` 400.
- Changes to `unpanel-agent.service` are refused in the panel as well as on the agent: `E_POLICY_DENIED` 403. Stopping or disabling a protected unit needs `confirm` set to the unit name; the agent enforces it and returns `E_PRECONDITION` 412.
- A node without the `systemd` capability, or with an agent too old to have it, returns `E_CAPABILITY_MISSING` 409. Agent errors pass through with their code (`E_NODE_OFFLINE`, `E_TIMEOUT`, ...).
- Every write is audited, on success and on failure: action `service.<operation>`, target the unit name (none for `daemonReload`), `params.detail` the sentence Logs shows ("Restarted nginx.service.", "Could not stop sshd.service."), plus `params.action` (`restart`, ...) or `params.now`. A change the panel refuses (`unpanel-agent.service`) is recorded with result `denied`. Reads, and journal content, are never audited or logged.

## Current Nginx API

Implemented in `apps/panel/src/http/nginx.ts`; the methods and schemas are in `packages/protocol/src/methods/nginx.ts` ([modules/nginx.md](../modules/nginx.md) §0, Q19 in [open-questions.md](../open-questions.md)). Every operation is `POST /api/v1/nodes/:id/nginx/<operation>` with a JSON body holding the method's parameters (an empty body means none). Success is `200 { "data": <method result> }`; failure is `{ "error": { code, message } }` with the status from the protocol's error table. The gates, body parsing and audit writing are shared with the Services API (`apps/panel/src/http/node-operations.ts`).

| Operation | Risk | Body |
|---|---|---|
| `status`, `sites`, `certificates`, `test` | read | `{}` |
| `read` | read | `{ slug }` |
| `logs` | read | `{ slug, kind: access \| error, lines? }` |
| `apply` | write | `{ spec, expectedHash }`; `expectedHash: null` creates the site |
| `remove` | write | `{ slug, expectedHash }` |
| `reload` | write | `{}` |

- Owners and admins only, on nodes they can see (`E_FORBIDDEN` 403 otherwise). Anonymous requests get `E_UNAUTHENTICATED` 401.
- Reads need no step-up. Writes need a sudo session: `E_SUDO_REQUIRED` 403.
- Parameters are validated with the protocol schema: `E_INVALID_PARAMS` 400, with the schema's first message.
- A change that Nginx refuses is not an HTTP error: `apply`, `remove` and `reload` answer `200` with `{ status: "rejected", output, alreadyBroken }` as the agent sent it. A removal or a save as disabled that is kept although the configuration fails for another reason answers `applied` with `reloaded: false` and `stillFailing` (the test output), and its audit detail says that Nginx was not reloaded. Writes may take up to 110 s.
- `E_CAPABILITY_MISSING` 409 means the agent is too old to manage sites or Nginx is not installed. The agent's own message is passed through when it names Nginx; otherwise the panel says both. Other agent errors pass through with their code (`E_CONFLICT`, `E_BUSY`, `E_PRECONDITION`, `E_NODE_OFFLINE`, ...).
- Every write is audited: action `nginx.<operation>`, target the slug (none for `reload`), `params.detail` the sentence Logs shows ("Created site my-app for example.com.", "Could not remove site my-app."), plus `params.domain` (the first one) and `params.targetKind` for `apply`. A `rejected` answer is recorded with result `error` and `E_PRECONDITION`. Reads are never audited, and certificate paths, targets, log lines and Nginx output are never recorded.

## 1. Conventions

| Item | Convention |
|---|---|
| Prefix | `/<basePath>/api/v1` (`basePath` omitted below) |
| Format | JSON requests and responses (except file upload/download) |
| Naming | kebab-case plural nouns in paths; camelCase JSON fields |
| Time | Unix milliseconds (number) |
| Success | `200 {"data": ...}`; `201` on create; `204` for no content |
| Lists | `{"data":[...], "nextCursor": "..." \| null}`, with `?limit=50&cursor=...`; limit ≤ 200 |
| Errors | `{"error":{"code":"E_...","message":"...","details":...,"requestId":"..."}}` |
| Request IDs | Every request gets an `X-Request-Id` (or reuses one from a trusted proxy); it appears in logs and audit records |
| Auth | Session cookie or `Authorization: Bearer pt_...` |
| CSRF | Non-GET requests must have an `Origin` (or `Referer`) in the allowed origins and `Content-Type: application/json` (uploads require the custom header `X-Panel-Upload: 1` instead) |
| Shared types | The frontend uses Hono's `hc` client for end-to-end types; node pass-through routes take their types from `packages/protocol` |
| Messages | `message` is English; the frontend localizes by `code` when a translation exists |

### 1.1 Error codes → HTTP status

In addition to the protocol error codes ([design/02](./02-agent-protocol.md) §4.5), the panel defines:

| Code | HTTP | Meaning |
|---|---|---|
| `E_UNAUTHENTICATED` | 401 | Not logged in or session expired |
| `E_FORBIDDEN` | 403 | RBAC denied |
| `E_SUDO_REQUIRED` | 403 | Step-up authentication required |
| `E_RATE_LIMITED` | 429 | Rate limited; includes `Retry-After` |
| `E_SETUP_REQUIRED` | 409 | First-run setup not completed |
| `E_MFA_ENROLL_REQUIRED` | 403 | Policy requires 2FA but the user has not enrolled |

## 2. Node-scoped routes

Every single-node operation lives under `/nodes/:nodeId/` and maps one-to-one to a protocol method:

```
Protocol method                  HTTP
docker.container.list      →   GET    /nodes/:nodeId/docker/containers
docker.container.inspect   →   GET    /nodes/:nodeId/docker/containers/:id
docker.container.start     →   POST   /nodes/:nodeId/docker/containers/:id/start
docker.container.remove    →   DELETE /nodes/:nodeId/docker/containers/:id
```

The panel registers them with the `nodeRoute()` factory:

```ts
nodeRoute(app, {
  method: "POST",
  path: "/docker/containers/:id/restart",
  rpc: dockerContainerRestart,              // from packages/protocol
  params: (c) => ({ id: c.req.param("id"), ...c.req.valid("json") }),
});
// Handles: session/token auth → RBAC (rpc.permission + node scope) → sudo check for risk=danger
//          → zod validation → hub.call → audit → error mapping
```

## 3. Route catalog (v1)

Auth routes are listed in [design/04](./04-auth.md) §9.

### 3.1 Global

| Method | Path | Permission |
|---|---|---|
| GET | `/about` | Any signed-in user. Returns version, commit, license, `sourceUrl`, and third-party notices. The login page shows only the source link, never the version |
| GET | `/overview` | `node:read` (only visible nodes: online count, alert count, core metrics per node) |
| GET/POST | `/nodes` | read / `node:danger` (create node + enrollment token) |
| GET/PATCH/DELETE | `/nodes/:id` | read / write / danger |
| POST | `/nodes/:id/enrollment-token` | `node:danger` |
| POST | `/nodes/:id/disable` · `/enable` | `node:write` |
| POST | `/nodes/:id/maintenance` | `node:write` (`{until}` or `{clear:true}`) |
| POST | `/nodes/:id/update` | Session. Updates a connected remote agent to the running panel version. Returns `501 E_UNSUPPORTED` for agents that predate remote self-update; those nodes must be re-enrolled once. |
| GET | `/tags` | `node:read` |
| GET/POST | `/batch` | Permission of the batched action |
| GET | `/jobs` · `/jobs/:id` · `/jobs/:id/logs` | Creator or `admin` |
| POST | `/jobs/:id/cancel` | Same |
| GET | `/audit` | `audit:read` |
| POST | `/nodes/:id/restart` · `/nodes/:id/stop` | Session. Asks that node's agent to `systemctl` the panel unit; answers before the unit goes down. `501 E_UNSUPPORTED` when the host has no systemd. |
| GET/POST | `/nodes` | Session. List nodes with live overview fields, or create a pending node. The body may include `publicUrl`, the origin the new server can reach. The response includes two filled scripts: one when `unpanel-agent` is already installed, and one that clones the source first. |
| POST | `/_agent/enroll` | No session. `{ token, publicKey }` pins the agent key and returns `{ agentId, panelPublicKey, wsUrl }`. Failures share one message. |
| GET/PATCH | `/nodes/:id` | Session. Live snapshot plus `prefs` (`name`, `tags`, `maintenance`). `:id` is `local` for this machine. |
| POST | `/nodes/:id/disable` · `/enable` | Session. Disable closes the agent with `4403`; the agent retries once an hour. Enable marks a keyed node active again. |
| POST | `/nodes/:id/enrollment-token` | Session. Remote nodes only. Clears the key, burns unused tokens, and returns a new one-hour command. |
| DELETE | `/nodes/:id` | Session. Remote nodes only. The id stays revoked, so a later handshake is `4403`. |
| GET | `/nodes/:id/history?minutes=` | Session. Minute averages. `minutes` must be `60`, `1440`, or `10080`. |
| GET | `/backup/panel` | Session. Downloads an online SQLite snapshot of `panel.db`. Does not include `master.key`. |
| POST | `/backup/panel` | Session. Stages a previous snapshot as `pending-restore.db`; the next process start replaces the live database. |
| GET/PATCH | `/settings` | Session today: `{ theme, publicUrl }`. `publicUrl` is the origin agents dial. Later: `settings:read` / `settings:danger`. |
| POST | `/me/password` | Session. `{ current, next }`. |
| GET/POST/PATCH/DELETE | `/users[/:id]` | `user:*`; creating users and changing bindings requires team mode ([design/04](./04-auth.md) §12.5) |
| GET/POST/PATCH/DELETE | `/roles[/:id]` | `user:*`; team mode only |
| GET | `/settings/user-mode/preview?mode=single` | `user:danger` (users, sessions, and tokens that switching would disable or revoke) |
| POST | `/settings/user-mode` | `user:danger` + sudo (`{mode: "single" \| "team"}`) |

### 3.2 Monitoring

| Method | Path | Notes |
|---|---|---|
| GET | `/nodes/:id/metrics?from&to` | History; the source table (1m or 1h) is chosen automatically |
| GET | `/nodes/:id/traffic?period=2026-10` | Monthly traffic for a billing period |
| GET | `/metrics/compare?nodes=a,b&metric=cpu&from&to` | Multi-node comparison |

Live data comes through WebSocket topics (§4).

### 3.3 Feature modules (node-scoped, summary)

| Module | Route prefix | Details |
|---|---|---|
| system | `/nodes/:id/system/{info,processes,ports}` | [modules/monitoring.md](../modules/monitoring.md) |
| docker | `/nodes/:id/docker/{containers,images,networks,volumes,stacks}` | [modules/docker.md](../modules/docker.md) |
| pm2 | `/nodes/:id/pm2/{homes,processes}` | [modules/pm2.md](../modules/pm2.md) |
| nginx | `POST /nodes/:id/nginx/{status,sites,read,certificates,logs,test,apply,remove,reload}` (see [Current Nginx API](#current-nginx-api)) | [modules/nginx.md](../modules/nginx.md) |
| service | `POST /nodes/:id/service/{list,get,cat,action,enable,disable,daemonReload,timers,logs}` (see [Current Services API](#current-services-api)) | [modules/services.md](../modules/services.md) |
| fs | `/nodes/:id/fs/{list,stat,read,write,mkdir,rename,delete,chmod,upload,download}` | [modules/terminal-files.md](../modules/terminal-files.md) |
| fw | `/nodes/:id/firewall/{status,exposure,apply,confirm,revert}` | [modules/firewall.md](../modules/firewall.md) |
| cron | `/nodes/:id/cron[/:jobId/run]` | [modules/cron.md](../modules/cron.md) |

### 3.4 Global resources

| Resource | Routes | Details |
|---|---|---|
| Certificates | `/certificates`, `/certificates/:id/{issue,renew,deploy,download}`, `/acme-accounts`, `/dns-providers` | [modules/certificates.md](../modules/certificates.md) |
| Alerts | `/alert-rules`, `/incidents`, `/incidents/:id/ack`, `/silences` | [modules/alerting.md](../modules/alerting.md) |
| Notifications | `/notification-channels`, `/notification-channels/:id/test`, `/telegram/bind-code` | [modules/notifications.md](../modules/notifications.md) |
| Probes | `/probes`, `/probes/:id/results` | [modules/probes.md](../modules/probes.md) |
| Backups | `/backup-targets`, `/backup-plans`, `/backup-plans/:id/run`, `/backup-runs` | [modules/backup.md](../modules/backup.md) |

## 4. Browser WebSocket

### 4.1 Connection

- URL: `wss://<host>/<basePath>/api/ws`
- Auth: session cookie; `Origin` is checked during the handshake. It must be present and equal the request's own origin or the configured public URL's origin; otherwise the upgrade is refused with 403. A missing or invalid session gets 401.
- The session is rechecked every 30 s; the panel also pings every 30 s and drops a tab that stops answering.
- A malformed message closes the connection with `4400`.
- Activating HTTPS closes every WebSocket accepted over plain HTTP, browser and agent alike, so a terminal never continues unencrypted.
- One connection per browser tab. The frontend's singleton `WsClient` reconnects with backoff (1 s → 30 s) and resubscribes after reconnecting.
- When the session becomes invalid, the server closes with `4401` and the frontend redirects to login.

### 4.2 Messages

Text frames (JSON):

```ts
// client → server
type C2S =
  | { op: "sub";   id: number; topic: string }
  | { op: "unsub"; id: number; topic: string }
  | { op: "sopen"; id: number; node: string; m: string; p?: unknown; win: number }
  | { op: "scredit"; ch: number; n: number }
  | { op: "sclose"; ch: number }
  | { op: "ping" };

// server → client
type S2C =
  | { op: "ack"; id: number; ok: true; ch: number; win: number } | { op: "ack"; id: number; ok: false; error: ApiError }
  | { op: "evt"; topic: string; data: unknown; ts: number; dropped?: number }
  | { op: "sclose"; ch: number; error?: ApiError }
  | { op: "scredit"; ch: number; n: number }
  | { op: "pong" };
```

Stream data uses the same binary frame layout as the agent protocol (`kind + channel + payload`); the channel number is local to the browser connection and mapped by the gateway.

- `sopen.win` is the browser's receive window; the gateway caps it per method and passes it to the agent unchanged. `ack.win` is the agent's window for browser → agent data.
- The gateway forwards browser credit to the agent but never more than the bytes it has delivered on that channel, so the panel holds at most one window per stream. A tab that lets more than 16 MiB queue up is disconnected.
- Each stream method on the gateway authorizes the open itself (user, node, parameters) and chooses the parameters sent to the agent.
- Implementation: `apps/panel/src/http/gateway.ts`. Topics (`sub`/`unsub`) are not implemented yet and are answered with `E_UNSUPPORTED`; pages poll instead.

### 4.3 Topics

| Topic | Content | Permission |
|---|---|---|
| `nodes` | Node online/offline/state changes and the 10 s `metrics.fast` summary (overview page) | `node:read` (filtered to visible nodes) |
| `node:<id>:metrics` | 2 s live metrics (subscribing puts the agent into live mode) | `metrics:read` |
| `node:<id>:docker` | Container state changes | `docker:read` |
| `node:<id>:pm2` | Process state changes | `pm2:read` |
| `node:<id>:services` | Watched unit state changes | `service:read` |
| `incidents` | Incidents fired / resolved / acknowledged | `alert:read` |
| `job:<id>` | Job progress, log lines, completion | Creator or admin |

Subscribing immediately delivers a snapshot, followed by incremental updates.

### 4.4 Backpressure

- The gateway keeps a credit window per browser stream (see [design/02](./02-agent-protocol.md) §5.2). The browser returns credit as it consumes data; only then does the gateway return credit to the agent.
- Topics are not credit-controlled, but each connection has a send-buffer cap: when `bufferedAmount > 4 MiB`, metric events are dropped and the next message carries `dropped: n`.

## 5. File upload and download

- Upload: `POST /nodes/:id/fs/upload?path=...` with `Content-Type: application/octet-stream`. The body is piped through the panel into the agent's `fs.upload` stream, never written to the panel's disk or buffered whole in memory. The limit is 2 GiB per file. The HTTP adapter passes this one route's body through as a stream (other JSON bodies stay capped at 64 KiB, file saves at 6 MiB) and streams every response body at the client's pace. Resumable uploads are P2. Both routes accept `check=1` to confirm access before any bytes move ([modules/terminal-files.md](../modules/terminal-files.md) §2.5).
- Download: `GET /nodes/:id/fs/download?path=...`, streamed with `Content-Disposition: attachment`; directories are packed into `tar.gz` on the fly by the agent.

## 6. Versioning

- `/api/v1` only changes in backward-compatible ways (new fields, new routes).
- Breaking changes go into `/api/v2`, and v1 is kept for at least one major release. The bundled frontend always matches the panel, so v2 mainly matters for API-token automation.
- `GET /api/v1/openapi.json`, generated from route schemas (P1), for external integrations.
