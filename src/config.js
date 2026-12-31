/**
 * Plugin configuration defaults and plain-object resolution.
 *
 * DSH passes schemastery fields that may be live accessors. `index.js`
 * unwraps them with `plainConfig`, and `resolveConfig` fills every missing
 * field so the rest of the plugin only sees a complete plain object.
 */

export const DEFAULT_NOTIFY = Object.freeze({
  enabled: true,
  botId: '',
  targetId: '',
  format: 'plain',
  user80: true,
  user100: true,
  global80: true,
  global100: true,
  daily: false,
  monthly: false,
})

export const DEFAULTS = Object.freeze({
  host: '',
  port: 22,
  user: 'root',
  keyPath: '',
  agentPath: '/usr/local/bin/vpn-agent',
  refreshSeconds: 60,
  defaultQuotaGB: 20,
  maxQuotaGB: 100,
  globalBudgetGB: 2000,
  globalEnforce: false,
  ownerName: 'owner',
  generalName: 'general',
  notify: DEFAULT_NOTIFY,
})

function bool(value, fallback) {
  if (value === undefined || value === null) return fallback
  return value === true
}

function text(value, fallback) {
  return typeof value === 'string' ? value : fallback
}

/**
 * Resolve a partial config (from DSH or tests) into the complete plain shape.
 * Values are deliberately not clamped beyond what prevents an unusable plugin;
 * SSH/agent validation still happens at the transport boundary.
 */
export function resolveConfig(input = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const notifySrc = src.notify && typeof src.notify === 'object' ? src.notify : {}
  const refresh = Number(src.refreshSeconds)
  const port = Number(src.port)
  const defaultQuota = Number(src.defaultQuotaGB)
  const maxQuota = Number(src.maxQuotaGB)
  const globalBudget = Number(src.globalBudgetGB)
  const format = text(notifySrc.format, DEFAULT_NOTIFY.format) === 'markdown' ? 'markdown' : 'plain'
  return {
    host: text(src.host, DEFAULTS.host).trim(),
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULTS.port,
    user: text(src.user, DEFAULTS.user).trim() || DEFAULTS.user,
    keyPath: text(src.keyPath, DEFAULTS.keyPath),
    agentPath: text(src.agentPath, DEFAULTS.agentPath).trim() || DEFAULTS.agentPath,
    refreshSeconds: Number.isFinite(refresh) ? Math.min(3600, Math.max(10, Math.round(refresh))) : DEFAULTS.refreshSeconds,
    defaultQuotaGB: Number.isFinite(defaultQuota) ? defaultQuota : DEFAULTS.defaultQuotaGB,
    maxQuotaGB: Number.isFinite(maxQuota) ? maxQuota : DEFAULTS.maxQuotaGB,
    globalBudgetGB: Number.isFinite(globalBudget) ? globalBudget : DEFAULTS.globalBudgetGB,
    globalEnforce: bool(src.globalEnforce, DEFAULTS.globalEnforce),
    ownerName: text(src.ownerName, DEFAULTS.ownerName).trim() || DEFAULTS.ownerName,
    generalName: text(src.generalName, DEFAULTS.generalName).trim() || DEFAULTS.generalName,
    notify: {
      enabled: bool(notifySrc.enabled, DEFAULT_NOTIFY.enabled),
      botId: text(notifySrc.botId, DEFAULT_NOTIFY.botId).trim(),
      targetId: text(notifySrc.targetId, DEFAULT_NOTIFY.targetId).trim(),
      format,
      user80: bool(notifySrc.user80, DEFAULT_NOTIFY.user80),
      user100: bool(notifySrc.user100, DEFAULT_NOTIFY.user100),
      global80: bool(notifySrc.global80, DEFAULT_NOTIFY.global80),
      global100: bool(notifySrc.global100, DEFAULT_NOTIFY.global100),
      daily: bool(notifySrc.daily, DEFAULT_NOTIFY.daily),
      monthly: bool(notifySrc.monthly, DEFAULT_NOTIFY.monthly),
    },
  }
}

/** Plugin-side default settings; the VPS agent's `settings` remain authoritative. */
export function agentDefaults(cfg) {
  return {
    default_quota_gb: cfg.defaultQuotaGB,
    max_quota_gb: cfg.maxQuotaGB,
    global_budget_gb: cfg.globalBudgetGB,
    global_enforce: cfg.globalEnforce,
  }
}
