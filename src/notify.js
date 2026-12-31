/**
 * Quota notification planning and message rendering.
 *
 * State is keyed by UTC period (alerts) and by local day / UTC month
 * (digests). Only one digest or alert per threshold is emitted for a period;
 * a delivered batch is committed to state by the caller. Rendering never
 * includes connection links or credentials.
 */

export const GIB = 1024 ** 3
const TIB = 1024 ** 4

export function emptyNotifyState() {
  return { version: 1, users: {}, global: null, daily: null, monthly: null }
}

function own(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key)
}

function isoNow(now) {
  return now instanceof Date ? now.toISOString() : new Date(now).toISOString()
}

export function localDay(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function formatLocalDateTime(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Normalize persisted notify-state JSON; malformed fields become empty. */
export function normalizeNotifyState(raw) {
  const out = emptyNotifyState()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  if (raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users)) {
    for (const [name, entry] of Object.entries(raw.users)) {
      if (!entry || typeof entry !== 'object') continue
      const level = Number(entry.level)
      if (level !== 80 && level !== 100) continue
      if (typeof entry.period !== 'string' || !entry.period) continue
      out.users[name] = {
        period: entry.period,
        level,
        sent_at: typeof entry.sent_at === 'string' ? entry.sent_at : null,
      }
    }
  }
  if (raw.global && typeof raw.global === 'object') {
    const level = Number(raw.global.level)
    if ((level === 80 || level === 100)
      && typeof raw.global.period === 'string' && raw.global.period) {
      out.global = {
        period: raw.global.period,
        level,
        sent_at: typeof raw.global.sent_at === 'string' ? raw.global.sent_at : null,
      }
    }
  }
  out.daily = typeof raw.daily === 'string' ? raw.daily : null
  out.monthly = typeof raw.monthly === 'string' ? raw.monthly : null
  return out
}

/** True when notifications are enabled, configured, and at least one event is on. */
export function hasNotifyTarget(cfg) {
  if (!cfg || cfg.enabled !== true) return false
  if (!cfg.botId || !cfg.targetId) return false
  return Boolean(cfg.user80 || cfg.user100 || cfg.global80 || cfg.global100
    || cfg.daily || cfg.monthly)
}

function thresholdTarget(level, threshold80, threshold100) {
  if (level >= 100 && threshold100) return 100
  if (level >= 80 && threshold80) return 80
  return 0
}

function calcUserLevel(user) {
  const quota = Number(user?.quota_bytes) || 0
  const used = Number(user?.used_bytes) || 0
  if (!(quota > 0) || user?.role === 'owner') return 0
  if (used >= quota) return 100
  if (used * 100 >= quota * 80) return 80
  return 0
}

function calcGlobalLevel(global) {
  const budget = Number(global?.budget_bytes) || 0
  const used = Number(global?.used_bytes) || 0
  if (!(budget > 0)) return 0
  if (used >= budget) return 100
  if (used * 100 >= budget * 80) return 80
  return 0
}

function userPercent(used, quota) {
  if (!(quota > 0)) return null
  return Math.round((used * 10000) / quota) / 100
}

function previousEntry(entry, period) {
  if (!entry || entry.period !== period) return { level: 0, sent_at: null }
  return { level: entry.level, sent_at: entry.sent_at || null }
}

/**
 * Plan one notification batch.
 *
 * Returns:
 *   alerts         list of threshold crossings to include in the message
 *   digests        `{daily, monthly}` flags for due digests
 *   baseState      state after clearing stale entries but without marking the
 *                  new alerts/digests as sent (use when delivery fails/skips)
 *   deliveredState state to persist after a successful send or queue
 */
export function planNotifications(summary, cfg, state, now = new Date()) {
  const prev = normalizeNotifyState(state)
  const period = typeof summary?.period === 'string' ? summary.period : ''
  const baseUsers = {}
  const sentUsers = {}
  const alerts = []

  for (const user of Array.isArray(summary?.users) ? summary.users : []) {
    const name = typeof user?.name === 'string' ? user.name : ''
    if (!name) continue
    const level = calcUserLevel(user)
    const target = thresholdTarget(level, cfg.user80, cfg.user100)
    if (target === 0) continue

    const old = own(prev.users, name) ? previousEntry(prev.users[name], period) : { level: 0, sent_at: null }
    const sentAt = isoNow(now)
    if (target > old.level) {
      alerts.push({
        type: 'user',
        name,
        role: user.role,
        threshold: target,
        percent: userPercent(user.used_bytes, user.quota_bytes),
        used_bytes: Number(user.used_bytes) || 0,
        quota_bytes: Number(user.quota_bytes) || 0,
        blocked_reason: user.blocked_reason || '',
        enabled: user.enabled !== false,
      })
      if (old.level > 0) {
        baseUsers[name] = { period, level: old.level, sent_at: old.sent_at || sentAt }
      }
      sentUsers[name] = { period, level: target, sent_at: sentAt }
    } else {
      const entry = { period, level: target, sent_at: old.sent_at || sentAt }
      baseUsers[name] = entry
      sentUsers[name] = { ...entry }
    }
  }

  alerts.sort((a, b) => b.threshold - a.threshold
    || (b.percent ?? 0) - (a.percent ?? 0)
    || a.name.localeCompare(b.name))

  const gLevel = calcGlobalLevel(summary?.global)
  const gTarget = thresholdTarget(gLevel, cfg.global80, cfg.global100)
  let baseGlobal = null
  let sentGlobal = null
  let globalAlert = null
  if (gTarget > 0) {
    const old = previousEntry(prev.global, period)
    const sentAt = isoNow(now)
    if (gTarget > old.level) {
      const used = Number(summary?.global?.used_bytes) || 0
      const budget = Number(summary?.global?.budget_bytes) || 0
      globalAlert = {
        type: 'global',
        threshold: gTarget,
        percent: userPercent(used, budget),
        used_bytes: used,
        budget_bytes: budget,
        budget_gb: Number(summary?.global?.budget_gb) || budget / 1e9,
        enforce: summary?.global?.enforce === true,
        status: typeof summary?.global?.status === 'string' ? summary.global.status : 'ok',
      }
      if (old.level > 0) {
        baseGlobal = { period, level: old.level, sent_at: old.sent_at || sentAt }
      }
      sentGlobal = { period, level: gTarget, sent_at: sentAt }
    } else {
      const entry = { period, level: gTarget, sent_at: old.sent_at || sentAt }
      baseGlobal = entry
      sentGlobal = { ...entry }
    }
  }
  if (globalAlert) alerts.push(globalAlert)

  const today = localDay(now)
  const digests = {
    daily: Boolean(cfg.daily) && prev.daily !== today,
    monthly: Boolean(cfg.monthly) && Boolean(period) && prev.monthly !== period,
  }

  const baseState = {
    version: 1,
    users: baseUsers,
    global: baseGlobal,
    daily: prev.daily,
    monthly: prev.monthly,
  }
  const deliveredState = {
    version: 1,
    users: sentUsers,
    global: sentGlobal,
    daily: digests.daily ? today : prev.daily,
    monthly: digests.monthly ? period : prev.monthly,
  }
  return { alerts, digests, baseState, deliveredState }
}

export function formatBytes(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return '—'
  const units = [['TB', TIB], ['GB', GIB], ['MB', 1024 ** 2], ['KB', 1024], ['B', 1]]
  for (const [label, size] of units) {
    if (n >= size || label === 'B') {
      const scaled = n / size
      const digits = label === 'B' ? 0 : 2
      return `${Number(scaled.toFixed(digits))} ${label}`
    }
  }
  return '0 B'
}

/** Global quota is configured in decimal GB (1T = 1000GB); show it as T. */
export function formatQuotaGb(gb) {
  const n = Number(gb)
  if (!Number.isFinite(n) || n <= 0) return '—'
  return `${Number((n / 1000).toFixed(2))}T`
}

function globalQuotaLabel(global) {
  const gb = Number(global?.budget_gb)
  if (Number.isFinite(gb) && gb > 0) return formatQuotaGb(gb)
  const bytes = Number(global?.budget_bytes)
  return Number.isFinite(bytes) && bytes > 0 ? formatQuotaGb(bytes / 1e9) : '—'
}

export function formatPercent(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return `${Number(n.toFixed(1))}%`
}

function blockedSuffix(user) {
  if (user.blocked_reason === 'quota') return '，已触发配额封禁'
  if (user.blocked_reason === 'global') return '，受全局配额限制'
  if (user.enabled === false) return '，当前已停用'
  return ''
}

function alertLines(plan) {
  const lines = []
  for (const a of plan.alerts) {
    if (a.type === 'user') {
      const icon = a.threshold >= 100 ? '🔴' : '🟠'
      const label = a.threshold >= 100
        ? `${a.name} 已用满配额`
        : `${a.name} 配额达到 ${a.threshold}%`
      lines.push(`${icon} ${label}（当前 ${formatPercent(a.percent)}，`
        + `${formatBytes(a.used_bytes)} / ${formatBytes(a.quota_bytes)}${blockedSuffix(a)}）`)
    } else {
      const icon = a.threshold >= 100 ? '🔴' : '🟠'
      const label = a.threshold >= 100
        ? '全局配额达到 100%'
        : `全局配额达到 ${a.threshold}%`
      const enforce = a.enforce ? '硬限制已开启' : '仅告警'
      lines.push(`${icon} ${label}（当前 ${formatPercent(a.percent)}，`
        + `${formatBytes(a.used_bytes)} / ${globalQuotaLabel(a)}，${enforce}）`)
    }
  }
  return lines
}

function digestLines(summary) {
  const users = Array.isArray(summary?.users) ? summary.users : []
  const online = users.filter((u) => Number(u.online) > 0).length
  const services = Object.entries(summary?.services || {})
    .map(([k, v]) => `${k}=${v}`).join('，')
  const lines = [
    `当月累计 ${formatBytes(summary?.total_bytes)} · 用户 ${users.length}（在线 ${online}）`,
  ]
  if (services) lines.push(`服务：${services}`)
  const g = summary?.global
  if (g) {
    lines.push(`全局配额：${formatPercent(g.percent)}（${formatBytes(g.used_bytes)} / ${globalQuotaLabel(g)}，`
      + `${g.enforce ? '硬限制' : '仅告警'}）`)
  }
  const near = users
    .filter((u) => u.role !== 'owner' && Number(u.quota_bytes) > 0 && Number(u.used_bytes) * 100 >= Number(u.quota_bytes) * 80)
    .sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0))
  if (near.length) {
    lines.push(`接近/超过配额：${near.map((u) => `${u.name} ${formatPercent(u.percent)}`).join('，')}`)
  }
  return lines
}

export function buildNotificationMessage(plan, summary, now = new Date()) {
  const hasAlerts = plan.alerts.length > 0
  const hasDigest = plan.digests.daily || plan.digests.monthly
  if (!hasAlerts && !hasDigest) return ''

  const host = summary?.host ? ` · ${summary.host}` : ''
  const period = summary?.period ? `${summary.period}（UTC）` : '当前周期'
  const sections = []

  if (hasAlerts) {
    sections.push([
      `🚨 VPS 配额提醒${host} · ${period}`,
      ...alertLines(plan),
    ].join('\n'))
  }

  if (hasDigest) {
    let title
    if (plan.digests.daily && plan.digests.monthly) {
      title = `📊 用量简报（每日 ${localDay(now)} 本地；月度 ${period}）`
    } else if (plan.digests.daily) {
      title = `📊 每日用量简报（${localDay(now)} 本地）`
    } else {
      title = `📅 月度用量简报（${period}）`
    }
    sections.push([title, ...digestLines(summary)].join('\n'))
  }

  return sections.join('\n\n')
}

export function buildTestMessage(summary, now = new Date()) {
  const lines = [
    '🧪 VPS 面板测试通知',
    `时间：${formatLocalDateTime(now)}（本地）`,
  ]
  if (summary?.host) {
    lines.push(`目标：${summary.host}`)
    lines.push(`周期：${summary.period || '—'}（UTC）`)
    lines.push(`当月累计：${formatBytes(summary.total_bytes)}`)
    const services = Object.entries(summary.services || {})
      .map(([k, v]) => `${k}=${v}`).join('，')
    if (services) lines.push(`服务：${services}`)
  }
  lines.push('如果你收到这条消息，说明 DSH-IM 推送目标配置可用。')
  return lines.join('\n')
}
