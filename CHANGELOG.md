# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0-alpha.52] - 2026-12-23

### Added

- Nginx page for owners and admins: publish a site as a proxy to an app, a folder of files or a redirect, with HTTPS from certificate files already on the server. A live preview shows the exact configuration. Unpanel runs `nginx -t` before each change takes effect and puts the previous files back if Nginx refuses it. Changes ask you to confirm your identity and are audited. Needs the agent from this release.
- The Nginx page also lists sites written outside Unpanel without changing them, reads each site's access and error logs, tests and reloads Nginx, and asks before replacing a site file that was edited by hand.

### Security

- Update bundled libraries with published advisories: ws (memory exhaustion from pings), zod (memory exhaustion on oversized lists), Hono (middleware skipped on some paths), Nodemailer (address parsing that could redirect mail), axios and follow-redirects (used for Let's Encrypt requests). Update the panel and every agent.

## [0.1.0-alpha.51] - 2026-11-06

### Added

- Services page for owners and admins: list a node's systemd services, filter by running, failed or enabled, start, stop, restart, reload, enable or disable them, and read their journal live with level, time and text filters. Stopping or disabling SSH, Docker and other protected units needs the unit name typed; the agent's own unit cannot be changed. Changes ask you to confirm your identity and are audited. A Timers tab lists systemd timers. Needs the agent from this release.

## [0.1.0-alpha.50] - 2026-10-25

### Fixed

- The Container down alert no longer fires for short-lived `docker run --rm` jobs, such as code sandboxes, that a check catches while Docker removes them. A container now counts as down once two checks in a row, 30 seconds apart, find it down. Restarting the panel no longer closes an open container alert and sends it again.

## [0.1.0-alpha.49] - 2026-10-18

### Fixed

- Arm servers show their CPU, such as ARM Neoverse-N1 on AWS Graviton2 or HiSilicon TaiShan-v110 on Kunpeng 920, instead of "unknown". When the CPU cannot be named, the dashboard leaves the model out. Needs the agent from this release.

## [0.1.0-alpha.48] - 2026-10-18

### Added

- Remote servers follow a new panel address. Saving it in Settings sends it to every online agent, which checks that it reaches this panel, saves it and keeps the old one as a fallback. Settings lists each server as reached, saved, offline or needing an update. Switching to HTTPS or a new self-signed certificate sends the certificate too. Needs the agent from this release.
- Settings warns when the panel address is an IP: if it changes, servers cannot find the panel again. A domain lets them follow DNS.

## [0.1.0-alpha.47] - 2026-10-18

### Changed

- The dashboard's CPU, Memory, Swap and Storage charts use a fixed 0–100% scale, like System history. They used to stretch to the highest recent reading, so 3% CPU filled the whole card.
- The server command is now `unpanel`: `sudo unpanel restart`, `sudo unpanel unlock`, `sudo unpanel reset-2fa alice`. `unpanel-manage` keeps working as the same command, so existing scripts and notes need no change. Updating to this release adds the new name.

## [0.1.0-alpha.46] - 2026-10-18

### Added

- Let's Encrypt certificates work when Nginx, Apache or another web server already uses port 80: choose Existing web server and the agent writes the validation file into that site's web root, then removes it. Renewals use the same folder.
- Certificates checks port 80 when you enter a domain. It finds the web root from the Nginx or Apache configuration and confirms it by fetching a test file from this server, or recommends the temporary listener when port 80 is free. Needs this release on the panel and its local agent.
- Files edits with its own find and replace bar: match case, whole word and regular expression toggles, a live match count, and replace one or all. The status bar adds Go to line (Ctrl+G) and a Wrap toggle.
- Files can duplicate items and copy or move them to another folder with a folder picker. Copies keep modes and owners, links stay links, and nothing is ever replaced. Needs the agent from this release.
- Files selects several items at once (checkboxes, Shift and Ctrl/⌘ clicks, or the keyboard), then cuts, copies, pastes, duplicates, moves or deletes them together. The listing also gets a filter, a hidden files toggle, keyboard navigation and a menu on empty space.
- Files compresses items to tar.gz or zip and extracts zip, tar and tar.gz archives into a new folder. Extraction refuses paths outside the archive, never writes through links and keeps 1 GiB of disk free. Needs the agent from this release.
- Files moves items when you drag them onto a folder, a breadcrumb or the tree (hold Alt or Ctrl to copy), and uploads whole folders, dropped or chosen with Upload folder in the empty-space menu.

## [0.1.0-alpha.45] - 2026-10-15

### Changed

- Files shows that a folder is loading: a progress line runs above the listing, the previous folder fades if the next one is slow, and the folder spins in the tree.
- Update details list the web terminal (0.1.0-alpha.43) and the file manager (0.1.0-alpha.44). Panels before this release hid those entries because they were long: Node → Terminal opens a login shell on a server, and Node → Files browses, uploads, downloads and edits its files. Both need the agent updated too.

### Fixed

- Update details no longer leave out entries longer than 500 characters; they are shortened instead.
- GitHub release notes keep names such as `UNPANEL_FILES_ALLOW` intact instead of removing their underscores.

## [0.1.0-alpha.44] - 2026-10-15

### Added

- File manager: Node → Files browses the server with a folder tree, quick places, breadcrumbs and a path field. Create, rename, move and delete files and folders, change mode and owner (optionally for everything inside), and copy paths.
- File uploads: use Upload or drop files on the listing, up to 2 GiB each, with progress and cancel. An existing name asks before it is replaced. Files and whole folders (as `.tar.gz`) can be downloaded.
- File editor: text files up to 2 MiB open with syntax colours for Nginx, shell, YAML, JSON, env files and more. If the file changed on the server while you edited, both versions are shown and you choose per change before saving.
- File ownership: new files and folders take the owner of their folder; saved or replaced files keep their mode and owner.
- File access: only owners and admins can use files. Reading contents, downloading and every change need an identity confirmation within the last five minutes and are recorded in Audit.
- File safety: the agent always refuses Unpanel's own key folders and `/etc/shadow`, and never deletes or recursively changes system folders such as `/etc` or `/usr`. In its `agent.env`, `UNPANEL_FILES_ALLOW` limits it to some folders, `UNPANEL_FILES_DENY` adds refused paths and `UNPANEL_FILES=off` turns files off. Files need this release on both the panel and the agent.

### Fixed

- Closing a terminal now ends its shell at once. The hang-up only reached `runuser`, which does not pass it on, so the shell kept running until it was killed 10 seconds later and still counted against the server's 8 terminals until then. The whole session now receives the hang-up, and anything that ignores it is still stopped after 10 seconds. Updating the agent fixes it.

## [0.1.0-alpha.43] - 2026-10-15

### Added

- Web terminal. Node → Terminal opens a login shell on the server in the browser, with several sessions as tabs, the account to log in as when the server allows more than one, links that open on click, and a key bar with Ctrl, Alt, Esc, Tab, arrows, `|` and `~` on phones and tablets. Pasting several lines asks first unless the shell protects pastes itself. Only owners and admins can open a terminal, after confirming their identity within the last five minutes; each session is recorded in Audit with the account, source address and duration. On the server each shell runs as a login shell in its own systemd scope, is closed after 30 minutes without input or output, and everything it started is stopped when the terminal closes. Servers allow terminals as root by default; set `UNPANEL_TERMINAL=off` or `UNPANEL_TERMINAL_USERS=root,deploy` in the agent's `agent.env` to change that. Terminals need this release on both the panel and the server's agent.

## [0.1.0-alpha.42] - 2026-10-14

### Added

- Docker container alerts. A Container down rule watches every container on its nodes and opens one incident per container that crashes, keeps restarting or fails its health check, and resolves it when the container runs again. Containers that exited cleanly, containers stopped or paused from Unpanel's Docker page, and containers that failed days before the panel saw them run are not reported. It uses the container list agents already provide, so it works with older agents too.
- System disk forecast alerts. A System disk filling up rule fits the last six hours of disk usage and warns when, at that rate, the disk would be full within a set number of hours (72 by default) and turns critical closer to it (12). A forecast needs two hours of history, and it clears once the disk stops growing.
- Inode alerts. Agents now report how many of the system disk's inodes are in use, and a Disk inodes rule warns at 80% and turns critical at 90%, catching disks filled by small files while space remains. Filesystems that allocate inodes on demand, such as Btrfs, report none and are not checked.
- New installations also start with the disk forecast and inode rules. All three are in Alerts → Rules → Add from templates.

### Changed

- Download release packages from unpanel.codenav.dev first, through Cloudflare, and fall back to GitHub when the mirror is missing or answers wrongly. The installers, `unpanel-manage update`, panel updates and remote agent updates all check the published SHA-256 whichever copy they use. On a network where GitHub release downloads ran at about 30 KB/s, the same 1.5 MB came from Cloudflare in under 3 seconds.
- Run the panel and agents with a 1 MB V8 young generation. Idle memory for the panel and local agent together drops from about 140 MB to 124 MB. New installs and panel updates rewrite the units; remote agents receive the option as a systemd drop-in on their next update.

### Fixed

- The Docker page and Docker dashboard card failed to list containers on Docker Engine 29 when any container published no ports, because the engine now reports their ports as null. Updating the agent fixes it.

## [0.1.0-alpha.41] - 2026-10-14

### Added

- More alert conditions: load per CPU core, inbound and outbound traffic in Mbit/s, open TCP connections, server restarted (uptime under a few minutes), and expiry of every managed certificate, not only the panel's. Alerts → Rules → Add from templates lists them with the panel's existing conditions, grouped by resources, network, availability and certificates, each with why it matters and the warning and critical levels it starts with.
- Update all remote agents from Settings → Updates. Update all updates the online agents that are behind the panel one at a time, waits for each to reconnect on the new version before starting the next, and stops at the first that does not come back so a bad release is not pushed to the whole fleet. Stop after this agent ends the run cleanly; offline agents and agents that need manual steps are skipped and counted in the result.
- Alert rules can warn early and then turn critical. Give a critical rule a warning level with its own threshold and duration; one incident opens as a warning and is raised to critical in place, with a single “Now critical” notification that also reaches critical-only channels. It steps back to warning quietly when the reading drops under the critical level, recovers below the warning level, and repeats reminders only while critical. The rule editor shows Warning and Critical as two rows that can each be turned off.

### Changed

- New installations start with earlier two-level rules: CPU, memory and disk warn at 80% and turn critical at 90%, swap warns at 50% and turns critical at 80%, an offline node warns after 1 minute and is critical after 5, and the panel certificate warns at 21 days and is critical at 7. Existing installations keep their rules; Alerts → Rules offers Use recommended rules while the old defaults are unchanged, and it keeps any rule you edited.

## [0.1.0-alpha.40] - 2026-10-14

### Added

- Dashboard cards can be reordered, resized and removed. Customize now edits the dashboard in place: drag a card or use its arrows, pick a quarter, third, half or full width, remove cards and add them back. The layout is saved in this browser and applies to every node.
- Add node is now two short steps. Name the server (the panel address is shown as one line and only opens as a field when it is missing or local-only), then copy the install command and watch the server connect: the dialog switches to “connected” and offers Open dashboard when the agent reports in. The one-line installer for a new server is now the default, and the command is shown in a monospace block with Copy and its expiry time.
- Docker and Alerts dashboard cards. Docker shows running, stopped and failing containers with the failing ones listed first; Alerts shows this node's active incidents, or how many rules watch it. The system strip is now three separate cards: uptime, process memory and IP addresses.

### Changed

- Alerts is reorganized around three tabs with counts: Incidents, Rules and Channels. The decorative header and summary strip are gone, and the setup prompt is one line that hides on Channels. Rules are compact rows with an on/off switch, the condition as one sentence (“Memory ≥ 95% for 5 min · All nodes”), severity and destinations; removal is an icon behind the existing confirmation. Incidents switch between Active and Resolved, show relative times with the exact time on hover, and link the node. The delivery log is now Recent deliveries under Channels, showing the newest eight with Show all; a failed delivery's reason always wraps instead of being cut off.
- Rename Re-enroll to Reconnect agent and ask before it runs. The dialog explains when it is needed, and for an online node warns that its agent is disconnected until the new command runs. Before, one click from the node menu or Host page replaced the key and disconnected the server immediately.
- Remove the warning banner that was always shown to owners at the top of Settings → Updates. It repeated the Security update policy section below it, which still shows the active policy. Security warnings at the top of the page now only appear when an advisory affects the installed version.

### Fixed

- Draw System history on a fixed 0–100% scale with 0%, 50% and 100% reference lines. The chart used to stretch to its highest reading, so 11% memory filled the full height.
- Give page headers a shared `.page-head` style that owns the space below it. On Docker, the subtitle sat directly on the loading skeleton and the not-installed panel.
- Start panel updates sooner after clicking Update. A manual install now reuses the release information reviewed in the last ten minutes instead of reading the site manifest and GitHub again before the download starts. Those two sources are now read in parallel, and a restarted panel reads them immediately so Settings → Updates is ready when the page reloads. The success notice also shows the time measured in the browser from clicking Update to the new page loading, next to the server-side timings in update history.

## [0.1.0-alpha.39] - 2026-10-14

### Changed

- Redesign the overview as one row per node with the nodes that need attention first. A summary line counts online nodes and nodes needing attention; offline nodes and readings at the warn or danger threshold get an accent edge and are named under the node. Rows show the CPU Pulse Rail, memory and storage bars with used of total, and network rate, plus Maintenance and Agent behind chips. The Small/Medium/Large card sizes are removed.
- Remove Unlock changes and Unlock user management. Security, user, update policy and Docker actions are attempted directly; when the panel asks for verification, the identity dialog opens over the current form and the same action continues afterwards. Actions verified in the last five minutes no longer ask again. The panel answers `E_SUDO_REQUIRED` for a missing verification instead of a generic 403.
- Redesign downgrades. Settings → Updates lists the installed release with newer and compatible earlier releases, says what each downgrade would undo, and marks downgrades that remove security fixes or reach a release affected by a published advisory. Releases that cannot be installed are collapsed with their reasons. Downgrade opens its own dialog listing the security exposure, the undone features, improvements and fixes with their releases, and known issues; a downgrade with security exposure needs an explicit acknowledgement. The update check now returns every reverted change and the advisories that affect each release.
- Size controls, inputs, tabs and select values at 14px to match body text; they had inherited the browser's 16px. Inputs stay at 16px on narrow screens so iOS does not zoom on focus.
- Hide modules that are not built yet from the sidebar instead of listing nine entries that open nothing.
- Show a QR code for the authenticator during first-run setup and group the secret in fours. State the 10-character password rule before typing and check it before submitting. Hide the setup token field when the page was opened from the printed link.
- Move Update check and Install updates automatically from Settings → Panel to Settings → Updates. Panel keeps dashboard refresh and history retention under Monitoring.
- Put Restart and Stop last in the dashboard toolbar, after a divider. Demote Disable and Re-enroll on the Host page to secondary buttons.
- Raise muted text, light-theme primary, ok and warn, and dark-theme danger to at least 4.5:1 contrast on every surface. Tint per-core load fills so their figures stay readable in the light theme.
- Fit all five dashboard cards on one row from 1200px wide. List IP addresses one per line and leave out link-local IPv6.

### Fixed

- Keep the mobile header on screen: the title truncates beside its status and toolbars scroll on their own line.
- Style links with the theme colour instead of the browser default, and open in-app links without reloading the page.
- Use a monospace font stack that resolves in Chrome on macOS instead of falling back to Courier.
- Show the node name in the Docker page title instead of `local`, center the unavailable-state actions, and hide resource tabs until Docker is ready.

## [0.1.0-alpha.38] - 2026-10-10

### Changed

- Move Docker container creation beside Refresh and make desktop/mobile container lists compact, with IDs, image and creation information, Compose ownership, state indicators and port details. Distinguish start/resume, danger-styled stop/delete and secondary actions; expose logs, statistics, processes, commands, settings and lifecycle actions through keyboard-accessible row menus without extra background polling.
- Put Version history and Update history last in Settings → Updates. Add a top warning banner explaining the active security policy and linking to its preferences; distinguish saved policy, unsaved changes and ordinary automatic updates, and rename the save action to Review and save policy.

### Fixed

- Refresh the selected Docker resource tab from the page header, load the actual restart policy before opening container settings, and keep mobile warning text readable beside its action.

## [0.1.0-alpha.37] - 2026-10-09

### Fixed

- Check panel readiness immediately after accepting an update, retry every 250 ms and bound stalled probes to one second. Preserve the two-minute recovery budget, cancel monitoring when leaving Settings, and confirm rollback from the current update trace instead of treating brief network failures as rollback.

## [0.1.0-alpha.36] - 2026-10-09

### Fixed

- Include the bundled YAML parser's copyright and permission notice in both architecture packages. This packaging correction retains the Docker management functionality introduced in alpha.35.

## [0.1.0-alpha.35] - 2026-10-09

### Added

- Add node-scoped Docker management with container search, lifecycle controls, guided creation, resource settings, recent/live-refreshed logs, statistics, processes and verified command execution. Standalone image updates preserve volumes and restore the original container when replacement startup fails.
- Add image pulls and cleanup, bridge networks, named volumes, storage usage and managed Compose stacks with validation, task progress and preservation of volume data. External Compose projects remain read-only; permissions follow node scopes and administrative operations require identity verification.
- Add Docker availability detection and a three-step setup guide for missing Engine, stopped services, denied socket access and missing Compose. Docker requests, command output, task concurrency and polling are bounded; observations run on demand.

## [0.1.0-alpha.34] - 2026-10-09

### Changed

- Reuse unchanged installation configuration during panel updates, checking the target layout before downtime and starting the new binary directly. Existing updaters also avoid repeating installation when applying this release. Changed layouts retain the full installer and rollback path.
- Probe readiness every 50 ms during early startup, bound health requests, and check the expected release version. Record preparation outside downtime and keep update timing accurate on older Linux coreutils.

## [0.1.0-alpha.33] - 2026-10-08

### Fixed

- Declare the verified application downgrade range back to alpha.29. Distinguish unavailable compatibility metadata from a release that explicitly disables downgrade; older targets retain a minimum-version explanation.

## [0.1.0-alpha.32] - 2026-10-08

### Fixed

- Keep IP and whole-panel remaining-attempt warnings on login retries during a username cooldown. Show concurrent rate limits, address bans and panel locks together, with each restriction's retry time; blocked retries do not add failures.
- Dismiss shared dialogs only when a primary pointer press and release both land on the backdrop. Dragging from the dialog to its backdrop or back into the dialog, and cancelled pointer gestures, keep it open. Close buttons, Escape and intentional backdrop clicks or taps still work.

## [0.1.0-alpha.31] - 2026-10-06

### Fixed

- Move version history out of Panel appearance and into Updates, replace the internal compatibility-policy error with actionable language, and keep version rows readable on narrow mobile screens.
- Prevent mobile browsers from independently enlarging selected text blocks, keeping the interface typography consistent with the designed scale.

### Changed

- Build the public version history from every GitHub release whose metadata matches its published SHA-256, while rejecting corrupted metadata and assets outside the official repository.

## [0.1.0-alpha.30] - 2026-10-06

### Added

- Add a bounded release catalog with fail-closed downgrade compatibility, target-version known issues, lost-feature review, and architecture-aware package selection.
- Record the newest 50 panel update operations locally with download, verification, staging, extraction, downtime, restart and readiness timings; expose update history and copyable diagnostics in Settings.

### Changed

- Complete updates and compatible downgrades use the same verified, atomic swap and automatic rollback path. The success notice now links to a responsive diagnostics drawer, and unavailable versions remain visible with an explanation.
- Website deployment merges checksummed release metadata into the canonical catalog while GitHub remains a single-release fallback mirror.

## [0.1.0-alpha.29] - 2026-10-03

### Added

- Expand `unpanel-manage` with service status/start/stop/restart, bounded or following logs, update checks and installation, security status, account listing, targeted IP unban, Turnstile recovery, private password reset and confirmed 2FA reset.
- Recovery changes revoke affected sessions and pending challenges, preserve account access settings, and commit their audit record atomically. Database access uses the installed data directory and drops to the service account to preserve SQLite ownership.

### Fixed

- Privileged terminal commands now check administrator access first and suggest the exact `sudo` command instead of throwing filesystem exceptions. Missing databases are refused without creating an empty replacement.
- Keep the audit chain valid across panel and terminal writers and transaction rollbacks.
- Turnstile setup uses correctly aligned controls, normal or compact challenge sizes, clear expired/error states and retry controls. Render after the script's load event without calling the `ready()` helper that rejects async/defer scripts. Old widget callbacks cannot alter a newer challenge; failed server tests remain visible during retries.
- Keep Node installation checksum output out of the returned executable path; reject invalid runtime paths and stop on failed installation or copying.

### Changed

- Terminal updates honor releases requiring review and require approval of the exact available version. Documentation separates available recovery commands from planned runbooks.
- Enabling or replacing Turnstile keys requires a successful setup test bound to the current session and configuration. Setup verifies its own action and hostname; its short-lived authorization expires after five minutes and is consumed on save.

## [0.1.0-alpha.28] - 2026-10-03

### Fixed

- Restore readable spacing between settings descriptions, status labels and actions, including security update policy, Turnstile, password changes, authentication methods and recovery codes. Mobile settings keep the selected tab visible and show complete release versions.
- Loading indicators now render as visible rings in text as well as buttons. More async actions show their own pending state, while account, email and user settings distinguish loading, empty, success and failure states.
- Refreshing an authenticated panel uses a neutral session-loading screen instead of briefly displaying a login card. Startup reuses one session check, offers a retry on connection errors and restores the last theme before mounting.
- Render the Turnstile challenge and remaining-attempt warnings on the sign-in form, where they are required, instead of the first-run setup form.
- Dialogs opened on mount now enter the native modal layer correctly. Dropdowns stay within the viewport and dialog boundaries; keyboard navigation, nested-dialog focus restoration and mobile sidebar focus handling are improved.

### Changed

- Page navigation, settings sections, setup steps and dialogs use shared short transitions and honor reduced-motion preferences. Live polling does not restart page animations. These changes add no UI framework or runtime dependency.

## [0.1.0-alpha.27] - 2026-10-03

### Fixed

- Give panel outbound address attempts two seconds to connect, fixing Telegram setup failures on slower working IPv4 routes when another resolved address is unreachable. Explicit Node timeout settings remain authoritative; dual-stack selection, TLS verification and overall request deadlines are preserved.
- Telegram setup now distinguishes DNS, connection, TLS and invalid-response failures without claiming that a notification may have been sent. Safe error codes identify network problems without exposing bot tokens. Provider HTTP errors and cooldowns remain available even when a gateway responds with HTML.

## [0.1.0-alpha.26] - 2026-10-03

### Added

- Version-scoped security advisories support four severity levels, affected ranges, fixed versions, mitigation guidance and publisher deadlines. Critical advisories show a persistent red notice and an hourly reminder dialog; high and critical advisories can reuse enabled Telegram and email Alert channels.
- Owners can authorize critical fixes after a 6, 24 or 72-hour grace period through a reviewed, reauthenticated policy. Maintenance, incompatible packages, manual-review releases, failed metadata checks and bounded retry limits prevent unattended installation; notify-only remains the default.

### Changed

- Update checks share a bounded cache, preserve known security warnings during outages and persist notification and retry limits across restarts. Manual installation confirms the reviewed target version. Security notices and policy controls load on demand.
- Release documentation now distinguishes shipped HTTPS/checksum verification from planned cryptographic release signing, and documents the cumulative advisory registry without declaring synthetic vulnerabilities.

## [0.1.0-alpha.25] - 2026-10-03

### Added

- Owner-verified user management with single-user/team modes, four built-in roles, explicit node scopes, account disable/delete and password reset. Switching to single-user mode atomically revokes every other user's access without losing their permissions.
- Read-only demo accounts protect both infrastructure and account credentials. Assigned monitoring remains accessible while writes, provider configuration, global logs and backups are denied by the API.

### Security

- Central authorization checks protect node routes and global modules, filter node lists, enforce same-origin writes and revoke sessions on access changes. Older binaries reject non-owner logins and sessions instead of granting accidental administrative access.

### Fixed

- Large overview cards now fit narrow screens; read-only access labels stay separate from navigation controls.

## [0.1.0-alpha.24] - 2026-10-03

### Changed

- Email alert destinations now select a named delivery method from Settings → Email. SMTP/API credentials are configured once and can be reused by Alerts and email OTP. Existing alert credentials migrate automatically without changing channel IDs, routing or queued deliveries.
- Shared email methods show their linked-use count and cannot be disabled or removed while still referenced. Provider changes are resolved when a notification is delivered, so credentials do not need copying into every consumer.
- Alert rules start with useful names, thresholds and duration presets. The default editor focuses on conditions and destinations; node targeting, severity, recovery and reminders are under Advanced options. Choosing specific nodes or channels requires an explicit nonempty selection.

## [0.1.0-alpha.23] - 2026-10-03

### Added

- Security now manages named TOTP, passkey and verified email OTP methods, with a configurable per-account requirement and allowed method types. Users can add, rename, replace and remove methods through guided dialogs.
- Sign-in offers a choice of allowed methods and single-use recovery codes. TOTP setup includes a QR code; initial enrollment helps users save recovery codes. Account-security changes require recent password and, when required, second-factor verification.
- Settings → Email stores named SMTP, Resend and Postmark delivery methods for email OTP. Credentials are encrypted, test delivery is available, and referenced methods cannot be removed or disabled. Alert migration to shared methods follows in the next release.

### Security

- Existing TOTP accounts retain replay protection and required verification on upgrade. Removing the last allowed method is blocked; policy and credential changes end other sessions and pending sign-ins.
- Email and passkey challenges are short-lived, single-use and bound to their account and purpose. Email sends and verification attempts are bounded. Passkey verification checks the signature, origin, RP ID, counter and user verification; changing the panel origin is blocked while passkeys exist.
- Managed 2FA accounts fail closed in older binaries instead of falling back to password-only sign-in. Deliberate downgrades require a matching pre-upgrade database and master key; see the account-security runbook.

## [0.1.0-alpha.22] - 2026-10-03

### Changed

- Password changes use a three-step dialog with confirmation of the new password and a clear explanation of which sessions will end.
- Cloudflare Turnstile setup guides administrators through connecting a widget, verifying a real browser challenge on the server, and reviewing the change before saving. Failed script loads can be retried.
- Panel access settings link directly to certificate management beside the public address, replacing the empty HTTPS section.

### Fixed

- Waiting for the panel to restart after an update uses the standard loading spinner instead of rotating the cloud update icon.

## [0.1.0-alpha.21] - 2026-10-03

### Fixed

- Background refresh preserves unsaved host settings and ignores responses for a previously selected node or history window. Overview shows stale-data failures with a retry action, and node menu actions report lost replies.
- Backups exported by the panel can be restored through the HTTP server up to the documented 64 MiB limit. Anonymous uploads are rejected before buffering; oversized requests return a readable error.
- Missed agent heartbeats and unanswered monitoring requests no longer leave nodes permanently online or sampling stuck. Replacing a connection clears old requests and ignores late replies from the replaced socket.
- Manual certificate renewal preserves a disabled automatic-renewal setting. A stale certificate reload cannot overwrite a newly started issuance job or stop its progress polling.
- Dialogs expose their visible title to assistive technology. Closed mobile menus and collapsed node lists no longer receive keyboard focus, and malformed client-side routes recover safely.

### Changed

- Metric retention uses a time index and prunes at most once per minute instead of scanning all retained history after every node sample. A repeatable million-row benchmark is included without claiming unmeasured Linux fleet budgets.
- Documentation clarifies current features, validation and runtime requirements separately from the v1 roadmap, with alert API, provider/setup lifecycle, retention benchmark and backup scope details.

### Security

- Password changes revoke other sessions and pending MFA sign-ins atomically while keeping the caller signed in. Concurrent changes cannot overwrite a newer password, and an in-flight old-password login cannot create a fresh session afterward.

## [0.1.0-alpha.20] - 2026-10-03

### Added

- Alerts now watches CPU, memory, system disk, swap, offline nodes and active panel certificate expiry, with configurable rules, persistent incidents, recovery notifications, acknowledgement, reminders and timed incident silences.
- Notification channels can be enabled independently and selected per rule. Email supports verified SMTP with provider presets, Resend API and Postmark API, with encrypted credentials, send tests and visible delivery results.
- Telegram setup guides users from a BotFather token to a one-time message, displays the detected user or group for confirmation, and saves the chat ID automatically after approval.
- A bounded SQLite notification queue preserves pending deliveries across restart, retries temporary provider failures, respects cooldowns and keeps a delivery log.

### Fixed

- Background monitoring now requests metrics even with every browser closed. Stale or missing readings cannot falsely resolve an incident, and maintenance mode suppresses notifications without erasing incident history.
- Connecting the first eligible channel notifies existing active incidents. Rule edits, recovery, silences and channel disabling cancel obsolete queued messages; provider cooldowns survive restart.
- Telegram channels can be edited or reconnected without breaking rule selections, and closing or leaving a setup guide releases its temporary session.

### Security

- Telegram setup is owner-bound, expires after ten minutes, ignores unrelated messages and never removes another application's webhook. Notification credentials and credential-bearing provider responses are not returned to the browser or audit log.

## [0.1.0-alpha.19] - 2026-10-03

### Added

- Certificates can generate a self-signed certificate, import a PEM chain and matching key, or request a Let's Encrypt production or staging certificate through HTTP-01. The panel stores private keys encrypted and renews ACME certificates automatically with retry backoff.
- Applying a certificate enables real HTTPS and WSS on the existing panel port, verifies the served certificate locally, and saves the domain or IP address. Self-signed node enrollment commands include the public certificate needed for TLS verification.
- Available panel updates now have a structured release-details dialog with one row per new feature, improvement, bug fix, security item, critical item, deprecation, or breaking change.
- Release packaging derives update details and the GitHub Release body from the matching version in `CHANGELOG.md`.

### Changed

- New direct-access installations start with self-signed HTTPS and print the certificate fingerprint. Existing installations keep their access mode until an administrator applies a certificate.
- Releases that remove existing behavior require review in Settings and are not installed by unattended automatic updates.

### Fixed

- The update check button now remains visible and disabled with a spinner while the panel checks for a new release.

### Security

- Native HTTPS uses Secure host cookies, redirects plain HTTP reads, rejects plain HTTP writes, and requires a new HTTPS sign-in after activation. Certificate changes reject a mismatched hostname, key, validity period, or chain.
- Agents reject RPC requests until the panel's handshake signature has been verified.

## [0.1.0-alpha.18] - 2026-10-02

### Changed

- Agents that predate remote self-update now say that a one-time manual upgrade is required and explain that later updates will work from the panel.

### Fixed

- Panel updates keep their target version in the URL, show a reconnecting loader, probe the panel automatically, reload the new frontend when it returns, and show the confirmed version after the refresh. A rollback or timeout now produces a specific recovery message.

## [0.1.0-alpha.17] - 2026-10-02

### Added

- Security settings can enable server-verified Cloudflare Turnstile, configure progressive or fixed sign-in delays, ban individual IP addresses, and optionally lock panel sign-in temporarily or permanently.
- Active IP bans can be reviewed and removed in Settings. A whole-panel lock can be cleared over SSH with `sudo unpanel-manage unlock`.
- After two failed passwords, the sign-in page shows how many attempts remain before an IP or whole-panel lock.
- Remote Linux agents can update to the running panel release from Settings, with architecture checks, SHA-256 verification, service restart verification, and automatic rollback when the new agent does not stay active.

### Changed

- Settings categories have icons, and settings and swap choices now use a keyboard-accessible custom dropdown.
- Updates has its own Settings screen with panel-first fleet guidance, per-node agent versions, and one-at-a-time update states. Panel update notices now live above Sign out in the sidebar, while About focuses on the running build, source, and license.

## [0.1.0-alpha.16] - 2026-10-02

### Changed

- Settings and swap choices use one keyboard-accessible control instead of browser-native select menus.

### Fixed

- A lost browser reply no longer claims a write did not happen. Restart, stop, update, settings, node, authentication, backup, and restore actions tell the user how to verify the result before retrying.
- Control and update failures keep their full, user-visible reason in Logs, including unexpected server errors.
- Local lint checks ignore generated release trees while continuing to check source files.

## [0.1.0-alpha.15] - 2026-10-02

### Fixed

- Creating a swap file no longer says that nothing changed when the page loses the reply. Logs records the request, the agent's reason, and a lost reply, and the row shows that sentence.

## [0.1.0-alpha.14] - 2026-10-02

### Added

- The address bar follows Overview, a node, Host, and Settings. Refresh opens that page. An unknown path says so and opens the overview.
- System history keeps every minute. The times sit under the chart. Moving across it shows that minute's reading, or that there was none. A gap is not drawn as zero.
- Settings saves how often the dashboard asks for numbers, how long minute history is kept, and how often to look for a release. A new release is shown on every page. Automatic install stays off until it is turned on, and it updates only this machine.
- Host can create a 1, 2, 4, or 8 GiB swap file when the machine has none. The root agent writes `/var/lib/unpanel-swap/swapfile`. An existing swap file is not replaced.
- The agent reports its package version. A remote node that is behind says to run its install command again. Updating the panel does not update a remote agent.
- A screen that is not built, including alerts and certificates, says what was not done.

### Changed

- Failed actions name what did not happen. Sign-in explains the existing attempt limits. The panel is not locked for every address. Turnstile is not connected. Automatic certificates are not issued.

## [0.1.0-alpha.13] - 2026-10-02

### Fixed

- Adding a node asks for the address of this panel, the one the new server opens. The field says so.
- When the agent cannot reach the panel, the installer names that address and why the connection failed.

## [0.1.0-alpha.12] - 2026-10-02

### Fixed

- The release package directory is mode 755. A mode 0700 directory stopped the unprivileged panel from starting. The swap sets that mode before the new process is started, and restores the previous directory if it still does not answer.

## [0.1.0-alpha.11] - 2026-10-02

### Changed

- Updates download the release package for this machine and check its SHA-256. The current install is moved to `/opt/unpanel.previous` before the new package replaces it. If the new process does not answer, that directory, the systemd units, and panel.env are put back.

## [0.1.0-alpha.10] - 2026-10-02

### Fixed

- A failed update no longer leaves the panel unreachable. The next version is built beside the running install. The running process is stopped only to swap in a finished tree. If that tree does not answer, the previous program, systemd units, and panel.env are put back and started. A package built for another architecture is refused before anything is stopped.

## [0.1.0-alpha.9] - 2026-10-02

### Added

- Release packages are built for linux-arm64 as well as linux-x64. The installer picks the package that matches the machine.
- When Node.js 24 is not already installed, the installer downloads the official linux-x64 or linux-arm64 build and checks its SHA-256.

## [0.1.0-alpha.8] - 2026-10-02

### Fixed

- The linux package from 0.1.0-alpha.7 stored the password hasher as a symlink to the CI machine. This release contains the binary.

## [0.1.0-alpha.7] - 2026-10-02

### Added

- A release tag builds a linux-x64 package in CI. `install.sh` downloads that package and checks its SHA-256. It does not clone the repository or build on the server.
- Settings → About checks for a newer release and can install it. The local agent downloads the package, and a failed start restores the previous install. The database is kept.
- A server that does not run the panel installs only the agent with `curl -fsSL https://unpanel.codenav.dev/install-agent.sh`.

## [0.1.0-alpha.6] - 2026-10-02

### Fixed

- Copy works on the plain HTTP panel page. The Clipboard API is unavailable there, so the button copies by selecting the text.
- A failed copy no longer says to start the panel with `pnpm dev`.
- The enrollment script runs under `sudo bash`, so pasting it into a login shell cannot close that session when a command fails.

## [0.1.0-alpha.5] - 2026-10-02

### Changed

- The installer detects the machine's public IPv4 when the address on the network interface is private. It asks the cloud metadata service first, then what address the internet sees. A saved private panel address is replaced when a later start has a public one.

## [0.1.0-alpha.4] - 2026-10-02

### Changed

- After install, the script prints the next steps in order: allow the panel's TCP port on the server and at the server provider, open the setup address and create the owner account, then sign in later without the token. A private address tells you to use the machine's public IP.

## [0.1.0-alpha.3] - 2026-10-02

### Fixed

- A fresh install no longer prints `id: 'unpanel': no such user`. That check runs before the system user exists, and the account is created on the next line.

## [0.1.0-alpha.2] - 2026-10-02

### Added

- Public site in `apps/site` for `unpanel.codenav.dev`. The one-line install is `curl -fsSL https://unpanel.codenav.dev/install.sh | sudo bash`. The built site includes that script.

### Fixed

- The installer no longer crashes with `Cannot access 'systemHost' before initialization` after the web build. The command was reading that object while it was still being created.

## [0.1.0-alpha.1] - 2026-10-02

### Fixed

- `curl | sudo bash` no longer insists on root's `node`. sudo resets PATH, so Ubuntu's Node 18 was selected instead of the Node 24 belonging to the account that ran sudo. A Node 24 that lives under a home directory is copied to `/usr/local/lib/unpanel-node` so the systemd service can run it.

## [0.1.0-alpha.0] - 2026-10-02

First pre-alpha. One command installs this version on Linux. There is no signed package yet.

### Added

- Monorepo skeleton: pnpm workspace, shared product identifiers, protocol error codes, web shell, and CI for lint, typecheck, and tests.
- Local agent handshake over an IPC socket, `system.info`, live CPU, memory, and disk tiles with sparklines, and uptime on the local node, and a dev page that shows the host after first-run setup and password plus TOTP login.
- Audit log with a hash chain over sign-in, sign-out, first-run setup, and node connection changes, readable at `GET /api/v1/audit` and from the dashboard's Logs dialog.
- Swap tile, an overall speed card with upload against download plus lifetime sent and received totals, and a connection stats card with TCP and UDP socket counts. Values a host cannot report stay unavailable instead of reading as zero.
- System strip showing panel and OS uptime, panel and agent memory, and the node's IP addresses behind an eye toggle that blurs them.
- Customize dialog to choose which dashboard cards are shown, remembered per browser.
- Restart and Stop ask the local agent to act on the panel systemd unit, behind a confirm dialog. Hosts without systemd refuse instead of killing a guessed process.
- Backup & Restore downloads an online snapshot of the panel database, or stages a previous snapshot to apply on the next process start. `master.key` is not in the file.
- System history opens in its own dialog with CPU, Memory, and Storage tabs and 1 hour / 24 hour / 7 day windows of minute averages.
- Host page for the local node: display name, tags, maintenance, and host facts.
- Settings page: Dark / Light / Ultra-dark stored on the panel, change password, and About (license and source URL). The login page shows the source link. Sections are Panel, Security, and About, with the panel address agents use to enroll.
- Add node on the overview. A one-hour enrollment token lets another `unpanel-agent enroll` and connect over WebSocket. Dashboard and Host follow the node you open.
- Disable, enable, re-enroll, and remove nodes. The local node cannot be re-enrolled or removed. A removed id stays revoked. A disabled agent retries once an hour. Right-click a sidebar node or an overview card for the same actions; Edit opens the Host form.
- One-command install of this version: `curl -fsSL https://raw.githubusercontent.com/codenav-ltd/unpanel/v0.1.0-alpha.0/scripts/install.sh | sudo bash`. It clones the tag, builds the web UI, and starts the panel and local agent under systemd. `scripts/update.sh` moves to a newer release tag, or fast-forwards a branch, and restores the previous version if the new process does not answer.
- Overview card size sits after the Overview title. Small shows name, status, usage, and tags. Medium adds the CPU rail and uptime. Large adds capacity, swap, load, traffic, and sockets. The choice stays in the browser.
- Design documentation: overview, architecture, agent protocol, node lifecycle, authentication, security, data model, HTTP API, frontend, deployment, testing.
- Module designs for monitoring, alerting, notifications, Docker, PM2, Nginx, systemd services, certificates, terminal and files, firewall, cron, probes, and backups.
- Architecture Decision Records 0001–0011.
- Trademark policy and Contributor License Agreement (drafts).

### Changed

- License changed from MIT to AGPL-3.0-or-later before any code was published ([ADR-0011](./docs/adr/0011-agpl-license.md)).
- Project named **Unpanel**; binaries, paths, systemd units, and environment variables use the `unpanel` prefix.
- Maintenance knowledge base for external systems, conventions, release process, troubleshooting, and runbooks.
- Repository community files: README, contributing guide, security policy, code of conduct, issue and pull request templates.
