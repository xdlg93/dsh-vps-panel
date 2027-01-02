/**
 * Pure contract layer for vpn-agent.
 *
 * Everything crossing the SSH boundary is parsed and validated here. The UI
 * never receives raw agent output; links are reduced to the three known fields
 * and every mutation is built from a fixed command allowlist plus validation.
 */

export const USERNAME_RE = /^[a-z][a-z0-9_-]{1,31}$/
export const PROTECTED_NAMES = new Set(['owner', 'general'])
export const GIB = 1024 ** 3
export const MAX_QUOTA_GB = 100
export const GENERAL_MAX_QUOTA_GB = 1024

export const AGENT_COMMANDS = new Set([
  'summary',
  'users',
  'events',
  'settings',
  'links',
  'add-user',
  'remove-user',
  'enable-user',
  'disable-user',
  'set-quota',
  'reset-usage',
  'set-settings',
  'enforce',
  'speed',
  'set-speed-limit',
])

export class AgentError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'AgentError'
    this.code = code
    this.exitCode = extra.exitCode
    this.stderr = extra.stderr
  }
}

/** Shell-quote one argument for the remote POSIX shell. */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/**
 * Build the single remote command passed after the ssh destination.
 *
 * `execFile('ssh', [...])` prevents local shell expansion; the remote login
 * shell still parses this string, so every token is quoted separately.
 */
export function buildRemoteCommand(agentPath, command, args = []) {
  if (!AGENT_COMMANDS.has(command)) {
    throw new AgentError('invalid-input', `unsupported vpn-agent command: ${command}`)
  }
  if (typeof agentPath !== 'string' || !agentPath.trim() || /[\r\n]/.test(agentPath)) {
    throw new AgentError('invalid-input', 'invalid agentPath')
  }
  const tokens = [agentPath, command, ...args.map((a) => String(a))]
  for (const token of tokens) {
    if (/[\0\r\n]/.test(token)) throw new AgentError('invalid-input', 'invalid command argument')
  }
  return tokens.map(shellQuote).join(' ')
}

/** Parse one JSON object from agent stdout, tolerating leading/trailing noise. */
export function extractJson(stdout) {
  const text = String(stdout ?? '').trim()
  if (!text) throw new AgentError('agent-bad-response', 'vpn-agent 没有返回内容')
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end + 1))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      } catch { /* fall through */ }
    }
    throw new AgentError('agent-bad-response', 'vpn-agent 返回了无法解析的 JSON')
  }
}

/** Parse an agent envelope and turn `{ok:false,error}` into a domain error. */
export function parseAgentEnvelope(stdout) {
  const data = extractJson(stdout)
  if (data.ok === false) {
    const message = typeof data.error === 'string' && data.error.trim()
      ? data.error.trim()
      : 'vpn-agent 返回错误'
    throw new AgentError('agent-error', message)
  }
  if (data.ok !== true) {
    throw new AgentError('agent-bad-response', 'vpn-agent 响应缺少 ok=true')
  }
  return data
}

export function validateUsername(value, {
  allowProtected = true,
  protectedNames = PROTECTED_NAMES,
} = {}) {
  if (typeof value !== 'string' || !USERNAME_RE.test(value)) {
    throw new AgentError('invalid-input', '用户名需为 2–32 位小写字母、数字、_ 或 -，且以字母开头')
  }
  if (!allowProtected && protectedNames.has(value)) {
    throw new AgentError('invalid-input', `不能新增或删除保留用户 ${value}`)
  }
  return value
}

/**
 * Normalize protocols from an array, comma string, or `{vless,hysteria2}` map.
 * Returns canonical names in fixed order so callers never depend on input order.
 */
export function normalizeProtocols(input) {
  let raw = []
  if (input === undefined || input === null) {
    raw = ['vless', 'hy2']
  } else if (typeof input === 'string') {
    raw = input.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  } else if (Array.isArray(input)) {
    raw = input.map((x) => String(x).trim().toLowerCase()).filter(Boolean)
  } else if (typeof input === 'object') {
    for (const [key, enabled] of Object.entries(input)) {
      if (!enabled) continue
      raw.push(String(key).trim().toLowerCase())
    }
  } else {
    throw new AgentError('invalid-input', '协议参数格式不正确')
  }

  const wanted = new Set()
  for (const name of raw) {
    if (name === 'vless') wanted.add('vless')
    else if (name === 'hy2' || name === 'hysteria2') wanted.add('hy2')
    else throw new AgentError('invalid-input', `不支持的协议：${name}`)
  }
  if (wanted.size === 0) throw new AgentError('invalid-input', '至少选择一个协议')
  return ['vless', 'hy2'].filter((x) => wanted.has(x))
}

export function normalizeQuota(value, { allowZero = false, maxGb = MAX_QUOTA_GB } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AgentError('invalid-input', '配额必须是数字')
  }
  const n = value
  if (n < 0 || (!allowZero && n <= 0)) {
    throw new AgentError('invalid-input', allowZero ? '配额不能小于 0' : '配额必须大于 0')
  }
  const limit = Number.isFinite(Number(maxGb)) && Number(maxGb) > 0 ? Number(maxGb) : MAX_QUOTA_GB
  if (n > limit) {
    throw new AgentError('invalid-input', `配额不能超过 ${limit} GB`)
  }
  return Math.round(n * 100) / 100
}

export function normalizeLimit(value, fallback = 100, min = 1, max = 500) {
  if (value === undefined || value === '' || value === null) return fallback
  const n = Number(value)
  if (!Number.isInteger(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const SPEED_SETTINGS_FIELDS = [
  ['speed_limit_enabled', '--speed-limit-enabled'],
  ['default_download_limit_mbps', '--default-download-limit-mbps'],
  ['general_download_limit_mbps', '--general-download-limit-mbps'],
  ['hysteria2_download_limit_mbps', '--hysteria2-download-limit-mbps'],
]

const SPEED_SETTING_RANGES = {
  default_download_limit_mbps: [1, 100],
  general_download_limit_mbps: [1, 100],
  hysteria2_download_limit_mbps: [0, 1000],
}

/**
 * Build the CLI arguments for one `set-settings` speed patch.
 * Accepts only the four speed flags in a fixed order and rejects loose types.
 */
export function buildSpeedSettingsArgs(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new AgentError('invalid-input', '限速设置必须是对象')
  }
  const keys = Object.keys(patch)
  if (keys.length === 0) {
    throw new AgentError('invalid-input', '至少提供一个限速设置项')
  }
  const allowed = new Set(SPEED_SETTINGS_FIELDS.map(([key]) => key))
  const unknown = keys.filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    throw new AgentError('invalid-input', `不支持的限速设置项：${unknown.join(', ')}`)
  }
  const args = []
  for (const [key, flag] of SPEED_SETTINGS_FIELDS) {
    if (!Object.hasOwn(patch, key)) continue
    const value = patch[key]
    if (key === 'speed_limit_enabled') {
      if (typeof value !== 'boolean') {
        throw new AgentError('invalid-input', 'speed_limit_enabled 必须是布尔值（true 或 false）')
      }
      args.push(flag, value ? 'true' : 'false')
      continue
    }
    const [min, max] = SPEED_SETTING_RANGES[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new AgentError('invalid-input', `${key} 必须是 ${min}–${max} 的整数`)
    }
    args.push(flag, String(value))
  }
  return args
}

/**
 * Validate one per-user VLESS download limit override.
 * Accepts 0–100 or `default`; owner may only be 0 or `default`.
 */
export function normalizeUserSpeedLimit(value, { owner = false } = {}) {
  if (value === 'default') return 'default'
  const message = owner
    ? 'owner 的下载限速只能是 0 或 default（范围 0–100 中仅允许 0）'
    : '下载限速必须是 0–100 的整数或 default'
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new AgentError('invalid-input', message)
  }
  if (owner && value !== 0) {
    throw new AgentError('invalid-input', message)
  }
  return value === 0 ? 0 : value
}

function finite(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function bool(v) {
  return v === true
}

function optionalFinite(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function intInRange(v, min, max, fallback) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback
}

function nonNeg(v, fallback = 0) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function optionalNonNeg(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function numberOrNull(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function bps(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || v === '') return 0
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function nullableBps(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return n > 0 ? n : 0
}

function normalizeVlessIp(raw) {
  if (!raw || typeof raw !== 'object') return null
  const ip = typeof raw.ip === 'string' ? raw.ip : ''
  if (!ip) return null
  return {
    ip,
    last_seen: finite(raw.last_seen),
    last_seen_at: typeof raw.last_seen_at === 'string' ? raw.last_seen_at : '',
  }
}

function normalizeHysteriaInstance(raw) {
  if (!raw || typeof raw !== 'object') return null
  const ip = typeof raw.ip === 'string' ? raw.ip : ''
  const addr = typeof raw.addr === 'string' ? raw.addr : ''
  if (!ip && !addr) return null
  return {
    ip,
    addr,
    connected_at: typeof raw.connected_at === 'string' ? raw.connected_at : '',
    connected_at_ts: finite(raw.connected_at_ts),
  }
}

function normalizeOnlineDetail(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const v = d.vless && typeof d.vless === 'object' ? d.vless : {}
  const h = d.hysteria2 && typeof d.hysteria2 === 'object' ? d.hysteria2 : {}
  return {
    vless: {
      online: optionalFinite(v.online),
      available: bool(v.available),
      ips: Array.isArray(v.ips) ? v.ips.map(normalizeVlessIp).filter(Boolean) : [],
    },
    hysteria2: {
      online: optionalFinite(h.online),
      available: bool(h.available),
      complete: bool(h.complete),
      instances: Array.isArray(h.instances) ? h.instances.map(normalizeHysteriaInstance).filter(Boolean) : [],
    },
  }
}

function normalizeOnlineIps(rawIps, detail) {
  if (Array.isArray(rawIps)) {
    return rawIps.map((raw) => {
      if (!raw || typeof raw !== 'object') return null
      if (raw.protocol === 'vless') {
        const entry = normalizeVlessIp(raw)
        return entry ? { protocol: 'vless', ...entry } : null
      }
      if (raw.protocol === 'hysteria2') {
        const entry = normalizeHysteriaInstance(raw)
        return entry ? { protocol: 'hysteria2', ...entry } : null
      }
      return null
    }).filter(Boolean)
  }
  return [
    ...detail.vless.ips.map((entry) => ({ protocol: 'vless', ...entry })),
    ...detail.hysteria2.instances.map((entry) => ({ protocol: 'hysteria2', ...entry })),
  ]
}

function round1(v) {
  return Math.round(v * 10) / 10
}

function percentOf(used, total) {
  if (!(total > 0)) return null
  return round1((used * 100) / total)
}

function findNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const value = obj[key]
    if (value === undefined || value === null || value === '') continue
    const n = Number(value)
    if (Number.isFinite(n) && n >= 0) return n
  }
  return null
}

/** Total outbound bytes for the current month, from vpn-agent vnstat data. */
export function outboundMonthBytes(raw) {
  if (!raw || typeof raw !== 'object') return null
  const direct = findNumber(raw, ['outbound_month_bytes', 'outbound_tx_bytes', 'month_tx_bytes', 'vnstat_month_tx_bytes'])
  if (direct !== null) return direct
  const v = raw.vnstat && typeof raw.vnstat === 'object' ? raw.vnstat : null
  const fromVnstat = findNumber(v, ['month_tx_bytes', 'month_tx', 'tx_bytes', 'outbound_month_bytes'])
  if (fromVnstat !== null) return fromVnstat
  const month = v && v.month && typeof v.month === 'object' ? v.month : null
  return findNumber(month, ['tx', 'tx_bytes', 'outbound'])
}

/** Project `summary.settings` into the known fields with agent defaults. */
export function normalizeAgentSettings(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    default_quota_gb: finite(s.default_quota_gb),
    max_quota_gb: finite(s.max_quota_gb),
    global_budget_gb: finite(s.global_budget_gb),
    global_enforce: bool(s.global_enforce),
    speed_limit_enabled: typeof s.speed_limit_enabled === 'boolean' ? s.speed_limit_enabled : true,
    default_download_limit_mbps: intInRange(s.default_download_limit_mbps, 1, 100, 20),
    general_download_limit_mbps: intInRange(s.general_download_limit_mbps, 1, 100, 50),
    hysteria2_download_limit_mbps: intInRange(s.hysteria2_download_limit_mbps, 0, 1000, 100),
  }
}

/** Project one live speed sample; malformed input yields an unavailable shape. */
export function normalizeSpeed(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const usersSrc = src.users && typeof src.users === 'object' && !Array.isArray(src.users) ? src.users : {}
  const userEntries = []
  for (const [name, entry] of Object.entries(usersSrc)) {
    if (!name || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    userEntries.push([name, {
      down_bps: bps(entry.down_bps),
      up_bps: bps(entry.up_bps),
      vless_down_bps: bps(entry.vless_down_bps),
      vless_up_bps: bps(entry.vless_up_bps),
      hysteria2_down_bps: bps(entry.hysteria2_down_bps),
      hysteria2_up_bps: bps(entry.hysteria2_up_bps),
    }])
  }
  const users = Object.fromEntries(userEntries)
  const protocolsSrc = src.protocols && typeof src.protocols === 'object' && !Array.isArray(src.protocols)
    ? src.protocols
    : {}
  const protocolOf = (key) => {
    const value = protocolsSrc[key]
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  }
  const vless = protocolOf('vless')
  const hysteria2 = protocolOf('hysteria2')
  const anytls = protocolOf('anytls')
  const totalSrc = src.total && typeof src.total === 'object' && !Array.isArray(src.total) ? src.total : {}
  return {
    ok: true,
    available: src.available === true,
    stale: src.stale === true,
    ts: typeof src.ts === 'string' ? src.ts : '',
    ts_epoch: numberOrNull(src.ts_epoch),
    interval_seconds: nonNeg(src.interval_seconds, 0),
    sample_seconds: nonNeg(src.sample_seconds, 0),
    users,
    protocols: {
      vless: {
        down_bps: bps(vless.down_bps),
        up_bps: bps(vless.up_bps),
        available: vless.available === true,
      },
      hysteria2: {
        down_bps: bps(hysteria2.down_bps),
        up_bps: bps(hysteria2.up_bps),
        available: hysteria2.available === true,
      },
      anytls: {
        down_bps: nullableBps(anytls.down_bps),
        up_bps: nullableBps(anytls.up_bps),
        available: anytls.available === true,
      },
    },
    total: { down_bps: bps(totalSrc.down_bps), up_bps: bps(totalSrc.up_bps) },
  }
}

/** Validate and project a summary into the exact shape the UI consumes. */
export function normalizeSummary(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.users)) {
    throw new AgentError('agent-bad-response', 'vpn-agent summary 响应格式不正确')
  }
  const now = new Date()
  const fallbackPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const period = typeof raw.period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw.period)
    ? raw.period
    : fallbackPeriod
  const sys = raw.system && typeof raw.system === 'object' ? raw.system : {}
  const memTotal = finite(sys.mem_total)
  const memAvail = finite(sys.mem_available)
  const swapTotal = finite(sys.swap_total)
  const swapFree = finite(sys.swap_free)
  const load = Array.isArray(sys.load) ? sys.load.slice(0, 3).map((x) => {
    const n = Number(x)
    return Number.isFinite(n) ? n : null
  }) : []
  while (load.length < 3) load.push(null)

  const users = raw.users.map((u) => {
    const name = typeof u?.name === 'string' ? u.name : ''
    const quotaBytes = finite(u?.quota_bytes)
    const usedBytes = finite(u?.used_bytes)
    const percent = typeof u?.percent === 'number' && Number.isFinite(u.percent)
      ? round1(u.percent)
      : percentOf(usedBytes, quotaBytes)
    const onlineDetail = normalizeOnlineDetail(u?.online_detail)
    const onlineVless = optionalFinite(u?.online_vless) ?? onlineDetail.vless.online
    const onlineHysteria2 = optionalFinite(u?.online_hysteria2) ?? onlineDetail.hysteria2.online
    const reportedOnline = optionalFinite(u?.online)
    const online = reportedOnline !== null
      ? reportedOnline
      : (onlineVless ?? 0) + (onlineHysteria2 ?? 0)
    return {
      name,
      role: typeof u?.role === 'string' ? u.role : 'user',
      enabled: bool(u?.enabled),
      blocked_reason: typeof u?.blocked_reason === 'string' ? u.blocked_reason : '',
      protocols: {
        vless: bool(u?.protocols?.vless),
        hysteria2: bool(u?.protocols?.hysteria2),
        anytls: bool(u?.protocols?.anytls),
      },
      quota_bytes: quotaBytes,
      quota_gb: finite(u?.quota_gb, quotaBytes / GIB),
      download_limit_mbps: nonNeg(u?.download_limit_mbps, 0),
      download_limit_override: optionalNonNeg(u?.download_limit_override),
      uplink_bytes: finite(u?.uplink_bytes),
      downlink_bytes: finite(u?.downlink_bytes),
      used_bytes: usedBytes,
      percent,
      online,
      online_vless: onlineVless,
      online_hysteria2: onlineHysteria2,
      online_ips: normalizeOnlineIps(u?.online_ips, onlineDetail),
      online_detail: onlineDetail,
    }
  })

  const g = raw.global && typeof raw.global === 'object' ? raw.global : {}
  const budgetBytes = finite(g.budget_bytes)
  const totalBytes = finite(raw.total_bytes)
  const settings = normalizeAgentSettings(raw.settings)
  const speedLimitRaw = raw.speed_limit && typeof raw.speed_limit === 'object' && !Array.isArray(raw.speed_limit)
    ? raw.speed_limit
    : {}
  const speedLimit = {
    enabled: typeof speedLimitRaw.enabled === 'boolean'
      ? speedLimitRaw.enabled
      : settings.speed_limit_enabled,
    owner_download_limit_mbps: intInRange(speedLimitRaw.owner_download_limit_mbps, 0, 100, 0),
    default_download_limit_mbps: intInRange(
      speedLimitRaw.default_download_limit_mbps, 1, 100, settings.default_download_limit_mbps,
    ),
    general_download_limit_mbps: intInRange(
      speedLimitRaw.general_download_limit_mbps, 1, 100, settings.general_download_limit_mbps,
    ),
    hysteria2_download_limit_mbps: intInRange(
      speedLimitRaw.hysteria2_download_limit_mbps, 0, 1000, settings.hysteria2_download_limit_mbps,
    ),
    service: typeof speedLimitRaw.service === 'string' ? speedLimitRaw.service : '',
  }
  const services = {}
  if (raw.services && typeof raw.services === 'object') {
    for (const [k, v] of Object.entries(raw.services)) {
      if (typeof v === 'string') services[k] = v
    }
  }
  return {
    ok: true,
    period,
    host: typeof raw.host === 'string' ? raw.host : '',
    services,
    system: {
      mem_total: memTotal,
      mem_available: memAvail,
      swap_total: swapTotal,
      swap_free: swapFree,
      load,
      uptime_seconds: sys.uptime_seconds === null || sys.uptime_seconds === undefined
        ? null
        : finite(sys.uptime_seconds),
      mem_used_pct: percentOf(Math.max(0, memTotal - memAvail), memTotal),
      swap_used_pct: percentOf(Math.max(0, swapTotal - swapFree), swapTotal),
    },
    total_bytes: totalBytes,
    outbound_month_bytes: outboundMonthBytes(raw),
    global: {
      budget_bytes: budgetBytes,
      budget_gb: finite(g.budget_gb, budgetBytes / GIB),
      used_bytes: finite(g.used_bytes, totalBytes),
      status: typeof g.status === 'string' ? g.status : 'ok',
      enforce: bool(g.enforce),
      percent: percentOf(finite(g.used_bytes, totalBytes), budgetBytes),
    },
    settings,
    speed_limit: speedLimit,
    speed: normalizeSpeed(raw.speed),
    users,
  }
}

export function normalizeEvents(raw, limit = 100) {
  const source = Array.isArray(raw?.events) ? raw.events : []
  const events = source.slice(0, limit).map((e) => ({
    id: finite(e?.id),
    ts: typeof e?.ts === 'string' ? e.ts : '',
    kind: typeof e?.kind === 'string' ? e.kind : '',
    name: typeof e?.name === 'string' ? e.name : '',
    detail: typeof e?.detail === 'string' ? e.detail : '',
  })).filter((e) => e.ts || e.kind)
  return { ok: true, events }
}

/** Reduce links to the known fields. Callers must never log this object. */
export function normalizeLinks(raw, fallbackName = '') {
  return {
    ok: true,
    name: typeof raw?.name === 'string' ? raw.name : fallbackName,
    role: typeof raw?.role === 'string' ? raw.role : '',
    vless: typeof raw?.vless === 'string' && raw.vless ? raw.vless : null,
    hysteria2: typeof raw?.hysteria2 === 'string' && raw.hysteria2 ? raw.hysteria2 : null,
    anytls: typeof raw?.anytls === 'string' && raw.anytls ? raw.anytls : null,
  }
}
