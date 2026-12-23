# 08 · Frontend

> Status: Draft · Related ADR: [0007](../adr/0007-ant-design-vue.md) · Reference: [kb/ui-reference-3x-ui.md](../kb/ui-reference-3x-ui.md)

## Current implementation and interaction contract

The alpha uses Vue 3, custom accessible dialogs/selects, Ant Design icons, and shared CSS tokens. The broader stack below is a design target, not an installed dependency list. Alerts is a lazy-loaded route with guided Telegram discovery and explicit identity confirmation. Named SMTP/Resend/Postmark delivery methods are configured once in Settings → Email and selected by Alerts or email OTP. Channels remain independently configurable. The product should feel professional without requiring users to know internal identifiers.

The implemented interaction rules are:

- Resolve the server session before displaying a login/setup card. Pending session checks use a neutral screen; connection failures offer a retry. A cached theme is a visual preference only and never substitutes for server authorization.
- Separate descriptions, status labels and primary actions with explicit layout spacing. Use the shared `.actions` group instead of placing a button directly after a hint. Mobile settings reveal the current tab and wrap important values rather than hiding them behind ellipses.
- `.spinner` has an explicit inline box and a visible ring. Async controls expose pending state and block duplicate submissions. Initial account/email/user content has a loading state; failed requests have a distinct error and retry rather than looking like an empty list.
- Page and settings navigation use 200 ms entry and 120 ms exit transitions. Step forms keep required fields mounted immediately and animate only their entry. Navigation keys exclude live sample timestamps, so polling never replays page transitions.
- Native dialogs retain modal focus behavior and immediate `close()` semantics; supporting browsers animate the closing surface using discrete display/overlay transitions. Select menus keep focus on the combobox, support keyboard navigation, and fit scrollable dialog and viewport bounds. The mobile drawer makes underlying content inert while open.
- Backdrop dismissal requires a primary pointer press and release both outside the dialog. A drag across the boundary, right click or cancelled gesture leaves it open; close buttons and Escape keep their usual behavior. Pointer state is reset when a dialog closes or reopens.
- Protected actions are attempted directly. When the panel answers `E_SUDO_REQUIRED`, the identity dialog opens over the current form and the same action runs again after verification. Nothing is unlocked in advance, and verification lasts five minutes.
- Services (`/nodes/:id/services`, `ServicesPage`, lazy-loaded) is for owners and admins (Q18): the sidebar entry is hidden for everyone else and a deep link falls back to the node's dashboard. A node's capabilities are not part of the node list yet, so the entry stays visible on every node and the page itself answers `E_CAPABILITY_MISSING` (no systemd, or an agent without Services) with a "not available on this node" state that quotes the panel's reason and offers "Check again".
  - The list shows every unit systemd knows about, failed units first, then active ones, then the rest by name. Search matches name and description; filter chips (All, Running, Failed, Enabled) carry counts. When any unit has failed, a banner above the list names the count and toggles the Failed filter. The list refreshes every 15 s while the tab is visible and nothing is open or running; a failed refresh keeps the rows and says they may be out of date.
  - Each row has one quick button (Start for a stopped unit, Restart for an active one) and an action menu (Details, Logs, Stop, Reload, enable/disable at boot, with "and start/stop now" variants). Changes are attempted directly and, on `E_SUDO_REQUIRED`, retried after the identity dialog. A confirmation floats at the bottom instead of pushing the list. Only stop and disable of a protected unit (`serviceGuard(...) === "confirm"`) open a dialog that asks for the unit name, which is sent as `confirm`; the agent's own unit (`"refused"`) shows its actions disabled with the reason in a tooltip and in a "Managed by Unpanel" tag. Disabled actions use `aria-disabled` so they stay focusable and keep the tooltip. Names with backslash escapes, which the protocol refuses, are listed without actions.
  - The detail view is a dialog (not a separate route) with Overview, Unit file and Logs tabs. Overview shows main PID, running time (only while active), restarts, memory, CPU time, tasks, last result, unit file path and drop-ins; anything systemd does not account for is "—". The unit file is read-only. The Timers tab lists `service.timers` by next run.
  - Filters, tabs and the open unit are not in the URL yet.
- Nginx (`/nodes/:id/nginx`, `NginxPage`, lazy-loaded) is for owners and admins (Q19) and hides its sidebar entry like Services. A node without Nginx, an agent from before Nginx sites, an offline node and a failed read are separate whole-page states; the first links to the terminal, the second to Settings → Updates.
  - Requests go through `nginx-client.ts`; form rules, certificate matching and list helpers are pure functions in `nginx-view.ts`. The form is validated by the contract's own `nginxSiteSpec` and previewed by `renderNginxSite`, the renderer the agent uses, both imported through `@unpanel/protocol/nginx`. While a field is invalid the preview keeps the last complete version and says so.
  - The editor is a wide dialog: form and preview side by side, stacked below 900 px. Escape or Cancel with unsaved edits asks first. A refused change keeps the form and shows the `nginx -t` output above it. If the file changed on the node, Save waits until the current version is loaded, so nothing is overwritten unseen.
  - Enable and disable write the whole site again, so a hand-edited site asks before its edits are replaced. A site whose description cannot be read can only be viewed or removed. If Nginx does not load `conf.d`, the page shows the include line to add and creating, editing and enabling stay off; disabling and removing still work. When a site was disabled or removed but the configuration still fails for another reason (`stillFailing`), a notice says that Nginx was not reloaded and the test output opens.
  - The page does not refresh itself; every change and the Refresh button read the node again. Logs show the last 200 lines.
- Transitions use shared motion tokens and honor `prefers-reduced-motion`. No animation library or full UI framework is added for these interactions.

## 1. Stack

| Item | Choice | Notes |
|---|---|---|
| Framework | Vue 3.5 + `<script setup lang="ts">` | |
| Build | Vite | |
| Components | Ant Design Vue 4 | On-demand via `unplugin-vue-components` + `AntDesignVueResolver` ([ADR-0007](../adr/0007-ant-design-vue.md)) |
| Icons | `@ant-design/icons-vue`, imported per icon | Never the whole set |
| Routing | vue-router 4 | All routes lazy-loaded |
| Server state | `@tanstack/vue-query` | Caching, invalidation, retries |
| Client state | Pinia | Session, UI preferences, node list, WS state |
| API client | Hono `hc` typed client + a thin wrapper | Central error interception |
| Live data | In-house `WsClient` singleton | See §6 |
| Charts | uPlot | Time series and bars; no ECharts in v1 |
| Gauges | `a-progress type="dashboard"` | Same approach as 3x-ui, zero extra dependencies |
| Terminal | `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links` | Lazy-loaded |
| Editor | CodeMirror 6 + `@codemirror/legacy-modes` (nginx, shell) + yaml/json | Lazy-loaded |
| i18n | vue-i18n; **`en` is the default and source locale**, `zh-CN` ships as the first translation | Locale bundles lazy-loaded |
| Dates | dayjs (an antdv dependency) | |
| Tests | Vitest + `@vue/test-utils`; Playwright for E2E | |

**Size budget**: the initial load (login + shell + overview) is ≤ 300 KB of gzipped JS. Terminal, editor, file manager, and each module page are separate chunks. CI produces a `rollup-plugin-visualizer` report and fails the build over budget.

## 2. Visual direction

Keep what people like about 3x-ui — **dark-first, dense but not cramped, card-based dashboard, trend charts on each resource, a stable left navigation** — and add an identity of our own.

### 2.1 Color tokens

Three themes: **Dark** (default), **Light**, and **Ultra-dark** (OLED black, following 3x-ui's ultra-dark idea: page `#000`, with one clear brightness step between page and cards). All three use the same token names with different values.

| Token | Dark | Light | Use |
|---|---|---|---|
| `ink` | `#0D1520` | `#F4F6F9` | Page background |
| `surface` | `#141E2B` | `#FFFFFF` | Cards, sidebar |
| `raised` | `#1B2737` | `#F9FAFB` | Overlays, inputs, table headers |
| `line` | `#25344A` | `#E3E8EF` | Dividers, borders |
| `text` / `text-2` / `text-3` | `#E6EDF5` / `#9AABBF` / `#808FA1` | `#16202C` / `#4A5868` / `#67717D` | Primary / secondary / muted text |
| `primary` ("signal teal") | `#19B3A0` | `#0C7F72` | Primary actions, selection, brand |
| `ok` | `#3FB97A` | `#19814B` | Online, healthy |
| `warn` | `#E6A23C` | `#9D640B` | Warnings |
| `danger` | `#E7625B` | `#CF3A32` | Errors, offline, destructive actions |
| `info` | `#4C9AFF` | `#2F6FD6` | Information |

Ultra-dark values are defined in `tokens.ts` alongside the others (page `#000000`, surface ≈ `#0E1014`, raised ≈ `#181B21`).

- Status colors come as triplets: `--danger`, `--danger-tint` (12% alpha), `--danger-border` (30% alpha). Tags, banners, icon tiles, and hover states of destructive buttons all derive from them.
- Interaction states are translucent overlays: `--bg-hover: rgb(255 255 255 / 0.05)` (dark), `rgb(0 0 0 / 0.04)` (light). One token works over every surface.
- Load color scale for CPU/memory/disk: `< 60%` → `primary`, `60–85%` → `warn`, `≥ 85%` → `danger`. Thresholds live in `theme/thresholds.ts`.
- Status is never conveyed by color alone: online/offline/alert states also have an icon or text.

### 2.2 Typography

| Role | Font | Notes |
|---|---|---|
| UI text | System stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif` | No web fonts; CJK fallbacks for translated locales |
| Numbers in data | `"JetBrains Mono"`, woff2 subset with digits and common symbols only (≈ 20 KB), `font-variant-numeric: tabular-nums` | Live numbers keep a fixed width and do not jitter; this is where the dashboard's "precision instrument" feel comes from |
| Terminal / editor | `"JetBrains Mono", "Cascadia Mono", Consolas, monospace` | The full font is lazy-loaded with the terminal page |

Type scale: 12 / 13 (tables, default body) / 14 / 16 / 20 / 28 (dashboard figures). Sentence case for labels and buttons.

### 2.3 Signature element: the Pulse Rail

Every node card has a 4 px strip at the top made of 60 cells — the last 10 minutes of CPU samples — colored by the load scale, with new samples sliding in from the right. On the overview page you can see at a glance which machine was busy a moment ago, which says more than a single current value. When a node is offline, the rail turns into a dashed `danger` line and stops moving.

Everything else stays restrained: no decorative gradients, no background textures.

### 2.4 Radius, shadows, spacing

- Radius: `4` (tags) / `6` (inputs, buttons) / `10` (cards) / `14` (dialogs).
- Shadows only on floating layers (dropdowns, dialogs, drawers); cards are separated by `line` borders and background steps.
- 4 px spacing grid; 16 px card padding; 16 px page gutters (12 px on mobile).
- A page that has its own heading uses `.page-head` (title, optional `.hint`, actions on the right). The header owns the 20 px below it, so the gap is the same whether a tab row, an empty state, a skeleton or an error follows. Never rely on the next element's top margin for that space.

### 2.5 Single source

All tokens are defined in `apps/web/src/theme/tokens.ts`, which generates both:

1. CSS variables injected on `:root` / `[data-theme="..."]` (used by our own components);
2. antdv `ConfigProvider` `theme.token` and `components` overrides (`algorithm` is `darkAlgorithm` or `defaultAlgorithm`).

Hand-written colors, radii, shadows, or durations in components are **not allowed**; a custom ESLint rule flags hex colors in `.vue` files.

Component-level overrides that tokens cannot express go into `theme/antd-overrides.css` and nowhere else. Signature visuals (`VitalTile`, `PulseRail`, chart cards) are our own components, and pages never pass antdv-specific props through them, so that replacing the component library later only touches generic components ([ADR-0007](../adr/0007-ant-design-vue.md)).

### The mark

A panel without its top wall (a U) with the pulse inside it: the product is a panel that does not close over your server. Drawn on a 32-unit grid: the U at stroke 3 in `text`, the pulse at 2.4 in `primary`, round caps and joins.

| Where | File |
|---|---|
| Sidebar brand, before the product name | `apps/web/src/components/AppSidebar.vue` (`.brand-mark` in `theme/global.css`) |
| Panel favicon | `apps/web/public/favicon.svg` (dark tile `#0D1520`, fixed colours: a favicon cannot read the theme) |
| Site nav and favicon | `apps/site/src/App.vue`, `apps/site/public/favicon.svg` |

The same mark is used by codenav.dev and the Day One film. Chosen 2026-10-16 over a corners-only variant.

## 3. Motion and feedback

Lightweight describes the install and the idle process, not the screen. A feature is not done while an action can finish with no visible change, a view can appear or disappear in a jump cut, or a failure is only in the console. Design the feedback with the feature.

```css
--ease-out: cubic-bezier(0.22, 1, 0.36, 1);
--ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
--dur-fast: 120ms;
--dur: 200ms;
--dur-slow: 350ms;
--transition: 0.2s var(--ease-out);
```

- Animate `transform` and `opacity`. Never `transition: all`. A new sample should be seen arriving: the headline figure updates immediately, and the sparkline gains the point.
- Exits are faster than entrances. Route changes: content `opacity + translateY(4px)` at `--dur`.
- Live text (uptime, byte totals, tables, the tile figure) updates immediately and is not tweened. Threshold colors transition on their own.
- A global `prefers-reduced-motion` block; with reduced motion the Pulse Rail swaps cells instead of sliding.
- Interactive elements have all five states: default, hover, active, focus-visible, disabled.
- Async actions have all four states: loading (on the control that was clicked), empty (an empty state with a sentence and the action that fixes it), error (visible to the user), success (mutations toast; destructive actions confirm first).
- Content areas load with skeletons that match the real layout; buttons use their loading state.

## 4. Layout

```
┌──────────┬────────────────────────────────────────────────────────┐
│  Logo    │  [Node switcher ▾ hk-01 ●]   [⌘K Search]     🔔3  ◐  👤  │ ← Header 56px
│──────────│────────────────────────────────────────────────────────│
│ Overview │                                                        │
│ ─ Node ─ │                                                        │
│ Dashboard│                    Content                             │
│ Docker   │       (node-scoped pages show a node status bar;       │
│ PM2      │        an offline banner when showing a snapshot)      │
│ Nginx    │                                                        │
│ Services │                                                        │
│ Files    │                                                        │
│ Terminal │                                                        │
│ Firewall │                                                        │
│ Cron     │                                                        │
│ ─ Global─│                                                        │
│ Certs    │                                                        │
│ Alerts   │                                                        │
│ Probes   │                                                        │
│ Backups  │                                                        │
│ Settings │                                                        │
└──────────┴────────────────────────────────────────────────────────┘
  Sidebar 220px, labels always visible. Below 768px it becomes a drawer.
```

- **Node switcher**: searchable, grouped by tag, shows online state and CPU; shortcut `⌘/Ctrl + J`. Switching nodes **keeps the current sub-page** (`/nodes/a/docker` → `/nodes/b/docker`); if the target lacks the capability, it falls back to b's dashboard with a notice.
- **Planned modules are not listed**: the diagram above is the v1 target. A module appears in the sidebar when it ships; the list does not carry entries that open nothing.
- **Menu reflects capabilities**: when the current node has no Docker, the Docker item is disabled with a tooltip "Docker was not detected on this node" rather than hidden (hidden items confuse people).
- **Global search `⌘/Ctrl + K`**: nodes, containers, PM2 processes, sites, services, and certificates across all nodes, plus page navigation and common actions.
- **Alert bell**: count of open incidents; opens a drawer.

## 5. Routes and pages

| Route | Page | Highlights |
|---|---|---|
| `/setup` | First-run setup | Steps: account → TOTP → confirm recovery codes |
| `/login` | Login | Passkey button first (conditional UI autofill); username/password; second-factor step; footer link "Source code (AGPL-3.0)" to `about.source_url` ([ADR-0011](../adr/0011-agpl-license.md)) |
| `/` | Multi-node overview | One row per node, nodes needing attention first; CPU Pulse Rail, memory and storage bars, network rate; summary of online nodes and how many need attention; tag filter |
| `/nodes/:id` | Node dashboard | 3x-ui style: resource tiles (CPU, memory, swap, disk), each with the current figure, used/total, average, peak, and a sparkline; system strip; throughput and connections cards; System history dialog (1h/24h/7d); monthly traffic bar later |
| `/nodes/:id/docker/*` | Containers, images, networks, volumes, stacks | Batch actions; container drawer with overview/logs/terminal/stats/inspect |
| `/nodes/:id/pm2` | PM2 | Process table grouped by PM2 user; log drawer |
| `/nodes/:id/nginx` | Nginx sites | Status line; managed sites; other sites (read-only); site form with a live preview; a refused change shows the `nginx -t` output beside the form (modules/nginx.md §0) |
| `/nodes/:id/services` | systemd | Services and Timers tabs; filters (all/running/failed/enabled) and search; failed-units banner; detail dialog with properties, unit file and journal logs. The watch list is deferred (modules/services.md §0) |
| `/nodes/:id/files` | File manager | Tree + list; drag-and-drop upload; inline editing |
| `/nodes/:id/terminal` | Terminal | Tabs; reconnect notice |
| `/nodes/:id/firewall` | Firewall | Rule table; 60 s confirmation countdown after changes; exposure view |
| `/nodes/:id/cron` | Scheduled jobs | Managed jobs + read-only list of unmanaged entries |
| `/nodes/:id/settings` | Node settings | Today: Host page with name, tags, maintenance, and host facts. Later: traffic quota, read-only policy, upgrade, remove |
| `/certificates` | Certificates | Expiry timeline; issuance wizard; deployment targets |
| `/alerts` | Alerts | Tabs with counts: Incidents (Active / Resolved), Rules (rows with an on/off switch), Channels (with Recent deliveries) |
| `/notifications` | Channels | Telegram binding wizard; test message |
| `/probes` | Probes | Availability bars; latency charts per vantage point |
| `/backups` | Backups | Plans, targets, runs, restore |
| `/jobs` | Jobs | Progress and logs of long-running and batch operations |
| `/audit` | Audit log | Filterable table; chain verification result |
| `/settings/*` | Panel settings | Today: appearance (theme), change password, About (version, license, source URL). Later: general; security (port/path/domain/RP ID/2FA policy/IP allowlist); users (in single-user mode: only the "Enable team mode" card); roles (team mode only); third-party notices |
| `/me/*` | Account | Profile, password, TOTP, passkeys, recovery codes, sessions, API tokens |

Node-scoped pages share `NodeLayout`, which loads the node, checks capabilities, shows the offline banner, and drops the node's live subscriptions when the route is left.

### 5.1 Node dashboard details

- **Cards** sit on a 12-column grid (`DashboardGrid`, model in `dashboard-layout.ts`). Each card has a width — quarter, third, half or full — limited to the widths it reads well at. Below 1100px quarter and third become half and half becomes full; below 640px every card is full width. Cards: CPU, memory, swap, storage, overall speed, connection stats, breakdown, Docker (running, stopped and failing counts, then failing containers first, polled every 20 s while the tab is visible), Alerts (this node's active incidents, or how many rules watch it), uptime, process memory, and IP addresses. A card without data on the node (no storage reading, no `system.info` yet) stays out of the view.
- **Customize** turns the dashboard itself into edit mode, not a dialog. Each card shows its name, a drag handle, width buttons, earlier/later arrows (for touch and keyboard) and Remove; removed cards wait in an Add row in the edit bar, and Reset restores the defaults. Moves are announced to screen readers. The layout is per-browser `localStorage` and shared by every node. A card added in a later release is appended once (tracked by `known`); a card the user removed stays removed. The earlier show/hide map is migrated, and its `system` strip becomes the uptime, process memory and IP address cards.
- **Unavailable is not zero**: a host that cannot report swap, network rates, or socket counts gets an em dash and a one-line reason, never `0.0%` or `0 B`. 3x-ui prints `0.0%` for a host with no swap; we do not.
- **IP addresses** sit behind an eye toggle on their card. Pressing it **blurs** the value (`filter: blur(6px)`) rather than removing it, so the card never reflows and a screenshot can be taken without redaction.
- **Restart / Stop** open a confirm dialog, then `POST /nodes/local/{restart,stop}`. The agent answers first and acts after a short delay, because a successful stop takes the panel down with it. A host without systemd (Windows, a `pnpm dev` tree) returns `E_UNSUPPORTED` instead of guessing a process to kill.
- **Backup & Restore** downloads a consistent copy of `panel.db`, or stages a previous copy to apply on the next panel start. This is the 3x-ui-style panel-database action, not the later multi-source backup module.
- **Versions** (Settings → Updates) lists newer releases, the installed one, and earlier releases marked compatible with it. Each earlier release states what going back would undo, and turns red when that includes security fixes or the release is affected by a published advisory. Releases that cannot be installed are collapsed behind a count, with their reasons. Downgrade opens a dialog that lists security exposure first, then undone changes grouped by kind with the release that introduced each, then known issues; a downgrade with security exposure needs an explicit acknowledgement. Nothing changes until it is confirmed, and the install then runs through the Panel release card like an update.
- **System history** is a dialog, not an inline dashboard section. Tabs are CPU, Memory, and Storage. Windows are the last hour, 24 hours, and 7 days (`GET /nodes/local/history?minutes=`). Only minute averages we persist are shown; gaps are omitted, not drawn as zero.
- **Host** is the node page: display name, tags, a maintenance flag, host facts from `system.info`, and access actions. Disable and enable work for every node. Reconnect agent and remove are remote-only. The sidebar lists every node and ends with Add node. A tag filter sits on the overview. Right-click a sidebar row or an overview card for Dashboard, Edit (the Host form), Disable or Enable, and, for a remote node, Reconnect agent and Remove. Traffic quota, read-only policy, and upgrade are not in this slice.
- **Settings** is one page with a section list (a tab row below 768px): Panel (theme and the public origin agents use), Security (change password), and About (version, license, source URL). Listen address and other boot-time keys stay in the file. The login page shows the source link only, never the version.
- **Add node** is the primary button at the right of the Overview title bar, and again under the collapsible Nodes list in the sidebar. Step one asks for the server name and optional tags; the panel address appears as one line with Change, and opens as a field only when it is missing, malformed or a loopback address (a warning, since an agent on the same machine can use it). Step two (`EnrollSteps`) shows the install command in a monospace block with Copy — the one-line installer for a new server by default, the heredoc for a server that already has the agent — then waits for the node to report in (polling the node list every 2.5 s) and offers Open dashboard. The command works once and its expiry time is shown.
- **Reconnect agent** (formerly Re-enroll) replaces a remote node's key and issues a new command. It asks first, explains when it is needed (reinstalled server, agent cannot connect, panel address changed, lost command), and when the node is online says it will be disconnected until the new command runs; the confirm button is then a danger button. The result uses the same `EnrollSteps` view.
- **Overview** answers "does anything need me, and where". A summary line gives online nodes and how many need attention. Each node is one row: name with a status dot, then CPU (Pulse Rail and figure), memory and storage (bar, figure, used of total) and network rate. A node needs attention when it is offline or a reading is at the warn or danger threshold; those rows sort first (offline, danger, warn), carry an accent edge, and name the readings under the node name. Waiting and disabled nodes sort last without metrics. Maintenance and an agent older than the panel show as chips; tags are filtered from the summary line rather than repeated on rows. Below 640px a row stacks the name above three metric columns. Unread values stay an em dash.

## 6. Live data

### 6.1 `WsClient`

- Singleton, connected after login.
- `subscribe(topic, handler)` returns an unsubscribe function. Subscriptions are **reference-counted**: several components on one topic send a single `sub`; after the last one leaves, `unsub` is sent 5 s later (avoids churn during navigation).
- After reconnecting, all topics are resubscribed automatically.
- **When the page is hidden** (`document.visibilityState === "hidden"`), all `node:*:metrics` subscriptions are paused and resumed when it becomes visible again. This directly reduces work on every agent and is an important part of "lightweight".

### 6.2 Composables

```ts
const { data, connected } = useTopic<LiveMetrics>(() => `node:${nodeId.value}:metrics`);
const stream = useStream({ node, method: "docker.container.logs", params, onData, window: 1 << 20 });
const sudo = useSudo();              // await sudo.ensure() shows the step-up dialog
const confirm = useConfirmDanger();  // await confirm({ title, typeToConfirm: containerName })
```

### 6.3 Chart rendering

- uPlot instances are reused per component; points live in `Float64Array` ring buffers outside the reactivity system (`shallowRef` + manual `setData`).
- Updates are coalesced with `requestAnimationFrame`, at most one render per frame.
- Percentage charts (`Sparkline` default `full` scale) always draw 0–100%, so a line's height matches its value: the dashboard's CPU, memory, swap and storage tiles and System history, which adds 0/50/100% reference lines. Only unbounded values (throughput, connections) use `scale="auto"`, which follows the peak.
- Live charts keep the last 5 minutes (150 points at 2 s). Selecting a historical range fetches over HTTP and stops live appends.

## 7. Key components

| Component | Purpose |
|---|---|
| `PulseRail` | The node pulse strip (§2.3) |
| `VitalTile` | Resource card: figure, detail, average, peak, and a sparkline on the fixed 0–100% scale. Load-scale coloring |
| `HistoryDialog` | System history: CPU / Memory / Storage tabs and 1h / 24h / 7d windows of persisted minute averages |
| `MetricChart` | uPlot wrapper: multiple series, unit formatting (bytes/rates/percent), hover readout, theme-aware |
| `NodeStatusDot` | Online (solid green) / offline (red) / maintenance (grey striped) / alerting (orange, pulses once then solid) |
| `LogViewer` | Journal lines of one or more units from `service.logs`. Opens on the newest 200 lines, then follows by asking every 2 s for entries after the last cursor (immediately again while a read comes back truncated). Following stops while the tab is hidden, the dialog is closed or another tab is open, and on any failure (status turns "Live updates stopped" with a Reconnect button; a rejected cursor reloads from the tail instead). Pause and Resume keep the cursor. Level, time range and text search restart from the tail. At most 2,000 lines are rendered; older ones are dropped and a notice says so, as it does when the node reports more entries than it returned. Auto-scroll sticks to the bottom until the reader scrolls up, then a "Jump to latest" button counts what arrived. Errors and worse, warnings and debug are coloured through theme tokens and tagged in text so colour is never the only signal. Copy and Download use the lines on screen. No virtual scrolling or ANSI parsing: journal messages are rendered as plain text |
| `TerminalPane` | xterm.js wrapper; fits and sends resize; overlay with reconnect on disconnect |
| `CodeEditor` | CodeMirror 6 wrapper; syntax modes, diff view against the previous revision, read-only mode |
| `DangerConfirm` | Confirmation for destructive actions; can require typing the resource name |
| `SudoDialog` | Passkey / TOTP / password step-up |
| `JobDrawer` | Job progress, live log, cancel |
| `SnapshotBanner` | "Node offline — showing data from N minutes ago" |
| `EmptyState` | Icon + one sentence + the action that resolves it |
| `CapabilityGate` | Wraps capability-dependent areas; explains what is missing and how to fix it |
| `BytesText` / `RateText` / `DurationText` | Consistent number formatting with tabular digits |

## 8. Directory layout

```
apps/web/src/
├── main.ts
├── app/            App.vue, providers (ConfigProvider, vue-query, i18n)
├── router/         Routes and guards (login, first-run setup, forced 2FA enrollment)
├── api/            hc client, error interceptor, query/mutation helpers per module
├── ws/             WsClient, useTopic, useStream
├── stores/         session, ui, nodes
├── layouts/        AppLayout, NodeLayout, AuthLayout
├── pages/          Organized by route
├── components/     Shared components (§7)
├── composables/    useSudo, useConfirmDanger, useCapability, useHotkeys, ...
├── theme/          tokens.ts, thresholds.ts, global.css, antd-overrides.css
├── i18n/           en.ts (source), zh-CN.ts (lazy-loaded)
└── utils/          format, ansi, time
```

## 9. i18n rules

- English strings in `en.ts` are the source of truth; keys are namespaced by page (`docker.container.restart`).
- Never concatenate translated fragments; use ICU-style placeholders (`"{count} containers stopped"`, with plural forms).
- Units and numbers are formatted with `Intl` according to the active locale; times are shown in the user's time zone, with the node's time zone available on hover where it matters (cron, traffic periods).
- Missing translations fall back to English. CI fails if `en.ts` has unused keys or other locales have keys that do not exist in `en.ts`.

## 10. Errors and edge states

| Situation | Behavior |
|---|---|
| `E_UNAUTHENTICATED` | Clear caches, redirect to login with `redirect` |
| `E_SUDO_REQUIRED` | Show `SudoDialog`; replay the original request on success |
| `E_NODE_OFFLINE` | Disable actions with an explanation; show the snapshot banner |
| `E_CAPABILITY_MISSING` | `CapabilityGate` explains why, with a link to setup instructions |
| `E_POLICY_DENIED` | "Blocked by this node's local policy", with the policy file path |
| `E_PRECONDITION` (e.g. `nginx -t` failed) | Show the full output (`details.stderr`) and jump to the failing line |
| WS disconnected | Thin top bar "Live connection lost, reconnecting…"; no modal |
| Network error | vue-query retries twice; then an error state with a retry button |

## 11. Accessibility and responsiveness

- Every icon-only button has an `aria-label`; clickable elements are real `<button>`s or `<RouterLink>`s.
- All core tasks can be done with the keyboard; focus rings use `:focus-visible`.
- Breakpoint `< 768px`: the sidebar becomes a drawer, tables become card lists, dashboard tiles go two per row; the terminal gets a key toolbar (Ctrl, Tab, Esc, arrows).
- Contrast: body text, muted text (`text-3`, used for field labels) and status colours used as text are ≥ 4.5:1 on `ink`, `surface` and `raised` in all three themes. Dividers (`line`) are decorative and exempt.

## 12. Frontend security constraints

- No `v-html` for any external data (ESLint `vue/no-v-html` as error; any exception needs an inline justification and review).
- No credentials in `localStorage`; only UI preferences.
- Sensitive values (token plaintext, recovery codes, private keys) appear only in one-time display components, are cleared from memory when the component closes, and offer copy and download.
- Show a notice after writing to the clipboard; never read the clipboard automatically.
