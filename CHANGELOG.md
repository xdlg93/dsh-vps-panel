# Changelog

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
