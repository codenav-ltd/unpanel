# 0014 · Nginx sites live on the node and the agent renders them

- Status: Accepted (Claude's decision on 2026-12-23 while the director asked for progress on the project; open to the director's review)
- Date: 2026-12-23
- Related: [modules/nginx.md](../modules/nginx.md) §0, [design/06](../design/06-data-model.md) §8, [ADR-0003](./0003-unprivileged-panel-local-agent.md), Q19

## Context

- The Draft design kept each site in the panel database (`nginx_sites`, `config_revisions`), rendered the configuration on the panel and sent the finished text to the agent as `content`.
- The panel is the internet-facing, unprivileged half; the agent runs as root. A method that writes any text into Nginx's configuration as root gives a compromised panel a way to read files through `alias`, load modules or proxy to internal services, on every node.
- Two copies of a site (database and file) drift: a panel restored from a backup, a node moved to another panel, or a file edited over SSH each leave them disagreeing.
- Nothing exists yet: neither table was ever created.

## Decision

1. The agent accepts a **site description** (`NginxSiteSpec`), validates it and renders the file itself. No method takes configuration text or a file path; the path comes from the slug.
2. The renderer is one pure function in `packages/protocol`, so the browser previews exactly what the agent writes.
3. The node is the only store. The managed file carries its description and a checksum in its header. The panel keeps no site table; `nginx_sites` is dropped from the design.
4. Changes carry the hash of the file the user saw, so an edit made meanwhile is a conflict and not a silent overwrite.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Description to the agent, state in the file (chosen) | No arbitrary root write; one copy; survives panel loss and re-enrollment | Offline nodes show no sites; history lives in node-local backups |
| Panel database, panel renders, agent writes `content` (the draft) | Sites visible while a node is offline; central history | Arbitrary configuration write from the exposed process; two copies to reconcile |
| Panel database, agent renders | No arbitrary write; central history | Still two copies, plus a reconcile job |

## Consequences

- A raw editor, if it comes, needs its own `danger` method and its own decision. It cannot be slipped in through `apply`.
- What a compromised panel can still do through `apply`: proxy to any `http(s)://host:port` the node reaches, loopback and cloud metadata addresses included, and publish any folder Files may reach that Nginx can read. The first is what a proxy is for; the second follows the node's Files limits. It cannot write configuration text, choose a file path or read files outside those folders.
- New site options need an agent update, because the agent renders them. The panel says so when an agent is too old.
- When to revisit: if users need to see or edit sites while a node is offline, or need history longer than the node's backups.
