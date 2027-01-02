# Changelog

## 0.1.6

### Fixed

- Fixed the SSH authentication dropdown losing its border after changing
  options while focused. All panel dropdowns now use a custom control built
  from ordinary elements instead of a native `<select>`, so borders and arrows
  remain visible while focused, opened, or after a selection; the control
  supports keyboard navigation, Escape and outside-click dismissal.
- Fixed host form fields shifting when switching SSH authentication modes. The
  second field row uses a fixed four-column grid (two columns below 980px);
  the vpn-agent path spans two columns in pasted-key mode.
- Fixed ghost double edges on plugin cards under DSH 0.2.1 desktop by pinning
  plugin-scoped `corner-shape: round`.

### Changed

- Updated the SSH key setup instructions to pass `-C "vps"` as the key comment
  and rely on the interactive passphrase prompt instead of an empty `-N`
  argument; the `ssh-copy-id` step is unchanged.

## 0.1.5

### Added

- Added VLESS/Hysteria2 speed-limit settings backed by `vpn-agent`:
  a settings card for the global limit switch, default user download limit
  (1–100 Mbps, default 20), general default limit (1–100 Mbps, default 50) and
  Hysteria2 protocol cap (0–1000 Mbps, default 100; 0 = unlimited).
- Added per-user VLESS download limit overrides (0–100 Mbps or restore the
  role default), editable from the user dialog; owner remains unlimited and
  read-only.
- Added a `GET /speed` endpoint and independent 4-second live-rate polling
  without changing the summary refresh interval. The summary now preserves
  speed settings, `speed_limit`, `speed`, and per-user
  `download_limit_mbps` / `download_limit_override`.
- Added a live-rate card to the realtime overview showing VLESS/Hysteria2
  download/upload rates, with AnyTLS shown as not counted.
- Added a live-rate column to the users table, placed before monthly usage,
  and a live-rate column to the VLESS/Hysteria2 tables in the online detail
  dialog. Online-detail rates use the per-user protocol aggregate because
  `vpn-agent` does not split rates by IP or instance; stale, unavailable and
  refresh-error states are shown.
- Added `speed` and `set-speed-limit` commands to the agent allowlist and a
  `限速` event kind for `speed_limit` events.

### Changed

- Renamed the Chinese live-rate wording from 实时速度 to 实时速率 (English:
  Live rate) across the panel and documentation.
- User table column order is now: user, online count, protocols, live rate,
  monthly usage, quota, speed limit, status, actions.
- `POST /settings` accepts speed-limit keys through its `agent` branch while
  quota and global settings remain host-managed.

### Fixed

- Prevented duplicate rendering of the users panel during live-rate refreshes
  by using distinct sibling keys for the users and speed-limit panels.

## 0.1.4

### Added

- Host overview adds a `用户 / 在线` column after `本月用量`, showing per-host
  user count, online users and online count from the host summary.
- Added cross-version route authentication: DSH 0.2.3+ keeps native
  `auth: 'required'`; DSH 0.2.1/0.2.2 (which ignore route auth and have no
  `connection:authentication` service) enforce Host/Origin and browser-cookie
  admission via `connection.admit(req)` inside the route handler.

### Changed

- `engines.dsh` widened to `>=0.2.1-rc.1 <0.5.0`.
- Chinese sidebar plugin entry is now `VPS`; the in-panel page title remains
  `VPS 面板`.
- Online cells in the users table now display `2（VLESS : 1  ·  HY : 1）`
  without the word `在线`; the fallback without breakdown displays only the
  count.
- Host overview columns use tighter cell padding and column widths while
  keeping the original 12px font and single-line values; mobile horizontal
  scrolling remains available.
- The realtime overview `用户 / 在线` card description uses `在线用户` without
  the unit `人`.

## 0.1.3

### Changed

- Add-user and edit-user dialogs now use compact horizontal-aligned forms:
  fixed the vertical field stretching caused by row-oriented `fieldWrap`
  styles, reduced form spacing, and placed quota and protocols side by side.
- Both add-user and edit-user dialogs now have a compact 340px width with
  full-width inputs aligned to the dialog content area.
- Realtime overview user cards now use the same adaptive flex wrapping as the
  top summary cards (`flex: 1 1 200px`, `minWidth: 170px`), so three cards fit
  side by side at the same container widths. The user-card subheading and hint
  line were removed.
- The monthly usage / global quota card subtitle is now a single line combining
  usage, period and vnstat outbound:
  `45.49 GB / 2T · 周期 : 2026-12（UTC） · vnstat 出站`.

## 0.1.2

### Added

- `normalizeSummary` preserves `online_vless`, `online_hysteria2`, `online_ips`
  and `online_detail`, with whitelisted fields and unavailable flags for older
  agents.
- Users and quotas card shows an online summary (online users, online count,
  offline users), an "online only" filter, and a clickable online count column
  next to each user. Online rows read `2 online (VLESS : 1  ·  HY : 1)`;
  offline rows show a muted offline state.
- Online detail dialog groups `online_ips` by protocol: VLESS IPs with last-seen
  time and Hysteria2 IP:port instances with connection time. It marks details
  available/unavailable and complete/incomplete, preserves partial entries and
  reports missing counts.
- Realtime overview now includes a responsive multi-column grid of user cards:
  owner first, general second, remaining users online-first. Each card shows
  role, online status/count with protocol breakdown, and monthly usage with
  upload/download detail; quota and actions are intentionally omitted.
- Added an in-memory panel cache across sidebar panel switches. Re-entering the
  plugin renders the last overview, users, online cards, events and settings
  immediately with a cached label while refreshing in the background. Cache is
  not written to disk and is cleaned up when a host is removed.

### Changed

- Removed the green status badge from the monthly usage / global quota card.
- Reduced the online/offline and online-summary number font sizes, and unified
  protocol breakdown formatting to `VLESS : n  ·  HY : n` in cards, table rows
  and the detail dialog.
- The realtime overview users/online card now shows total users, online users
  and online count separately.
- Documented the difference between vnstat host outbound traffic and vpn-agent
  per-user upload/download accounting.

### Fixed

- Re-entering the plugin no longer waits on the summary SSH call just to show
  the overview and users cards; cached data renders immediately and refreshes
  in the background.

## 0.1.1

### Added

- Events API now returns `has_more` by probing one event beyond the requested
  limit, while still returning at most the requested number of events.

### Changed

- Page header is flattened into one baseline-aligned row: the VPS panel title
  is followed by host, period, update time and cache state.
- The push notifications card uses a shared two-column grid: delivery target
  and message format share a row, threshold alerts and usage digests share the
  next row, and both columns align on their left and right edges. Narrow
  screens fall back to one column.
- Add-user, save-notifications and send-test buttons use compact button
  styling; the notification actions and test hint share one footer row.
- The events card note is a single line that includes the host-terminal query
  command `vpn-agent events --limit 500`; the separate command block and copy
  button are gone.
- Global traffic quota is consistently decimal GB/T across the host form,
  real-time overview, host overview, `GET /summary`, quota alerts and
  daily/monthly digests. A 2000 GB quota renders as `2T` instead of binary
  `1.82 TB`.

### Fixed

- Notification digests and global quota alerts no longer show binary TB values
  for the configured decimal global quota.
- Client quota fallbacks no longer convert global quota bytes with 1024-based
  units.

## 0.1.0

### Added

- Multi-host VPS panel backed by `hosts.json`: add, test, edit, remove and
  switch hosts with a host switcher, host overview, inline host form and
  per-host panels.
- SSH host setup supports a local private key path (`~` expansion) or a pasted
  passphrase-free private key stored in DSH credentials. Hosts can also be
  seeded from the legacy single-host `host.json` and config.
- Real-time overview with collapsible service, vnstat global quota and user
  count cards. Collapsed panels show only the title and the collapse button.
- Per-host global traffic quota (in T, 2T default) shown in the host form and
  compared with vnstat all-outbound monthly traffic.
- Users and quotas table with single-line rows, uniform action buttons, edit
  dialog, quota progress, links dialog and role-aware quota limits (`general`
  up to 1 TiB, regular users up to the host agent maximum).
- VLESS, Hysteria2 and AnyTLS connection links with masked-by-default reveal
  flow; AnyTLS is supported for `owner` and `general` when returned by
  `vpn-agent`.
- Independent push notifications card for DSH-IM targets, thresholds, daily
  and monthly digests, and test messages; notification state is isolated per
  host under `hosts/<name>/notify-state.json`.
- Host overview shows host name, status, monthly usage and actions.
- Consistent modal styling shared with the add/edit host form, and automatic
  retry when the initial host summary fails to load.

### Security

- All routes are registered under the authenticated `/api/dsh-vps-panel`
  prefix. Private keys are never written to host config, logs or audit files;
  temporary key files are `0600` and removed after each SSH call.
- All VPS writes and destructive host actions require confirmation.
