/**
 * HTTP API and notification orchestration for dsh-vps-panel.
 *
 * Host integration (webServer registration, config schema, timers) lives in
 * index.js. This module owns the route contract, local settings/state, and the
 * notification loop so both can be exercised against a fake agent in tests.
 */

import { readFile, writeFile, mkdir, rename, appendFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  AgentError,
  validateUsername,
  normalizeProtocols,
  normalizeQuota,
  GENERAL_MAX_QUOTA_GB,
  normalizeLimit,
  normalizeEvents,
  normalizeLinks,
  normalizeSpeed,
  normalizeAgentSettings,
  buildSpeedSettingsArgs,
  normalizeUserSpeedLimit,
} from './agent.js'
import { resolveConfig, agentDefaults } from './config.js'
import {
  loadHostRecords,
  saveHostRecords,
  loadLegacyHostRecord,
  legacyHostPath,
  legacyNotifyPath,
  configHostRecord,
  validateHostName,
  uniqueHostName,
  normalizeHostInput,
  publicHost,
  newCredentialKey,
  hostDataDir,
  hostNotifyStatePath,
  DEFAULT_TRAFFIC_QUOTA_GB,
  parsePrivateKey,
  savePrivateKey,
  readPrivateKey,
  deletePrivateKey,
} from './hosts.js'
import {
  planNotifications,
  buildNotificationMessage,
  buildTestMessage,
  hasNotifyTarget,
  normalizeNotifyState,
} from './notify.js'

export const ROUTE_PREFIX = '/api/dsh-vps-panel'

const SPEED_SETTING_KEYS = new Set([
  'speed_limit_enabled',
  'default_download_limit_mbps',
  'general_download_limit_mbps',
  'hysteria2_download_limit_mbps',
])

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

function json(res, status, value, headers = {}) {
  if (res.destroyed || res.writableEnded) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    ...headers,
  })
  res.end(body)
}

function methodNotAllowed(res, allow) {
  json(res, 405, { ok: false, code: 'method-not-allowed', error: `只支持 ${allow.join('/')}` }, { allow: allow.join(', ') })
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'payload-too-large', '请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object')
    }
    return parsed
  } catch {
    throw new HttpError(400, 'invalid-json', '请求体不是有效的 JSON 对象')
  }
}

function statusForAgentError(err) {
  switch (err.code) {
    case 'ssh-timeout': return 504
    case 'ssh-failed': return 502
    case 'agent-unavailable': return 503
    case 'agent-bad-response': return 502
    case 'host-not-configured': return 409
    case 'invalid-input': return 400
    case 'agent-error': {
      if (/no such user/i.test(err.message)) return 404
      if (/user exists/i.test(err.message)) return 409
      return 400
    }
    case 'agent-failed': return 500
    default: return 500
  }
}

function errorResponse(res, error) {
  if (res.destroyed || res.writableEnded) return
  if (error instanceof HttpError) {
    return json(res, error.status, { ok: false, code: error.code, error: error.message })
  }
  if (error instanceof AgentError) {
    return json(res, statusForAgentError(error), {
      ok: false, code: error.code, error: error.message,
    })
  }
  const message = String(error?.message || error || '内部错误').slice(0, 400)
  return json(res, 500, { ok: false, code: 'internal', error: message })
}

async function readJsonFile(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    if (!text.trim()) return fallback
    const parsed = JSON.parse(text)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(tmp, file)
}

function cleanLine(value, max = 400) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max)
}

function normalizeStoredNotify(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const key of ['enabled', 'user80', 'user100', 'global80', 'global100', 'daily', 'monthly']) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key]
  }
  for (const key of ['botId', 'targetId']) {
    if (typeof raw[key] === 'string') out[key] = raw[key].trim().slice(0, 512)
  }
  if (raw.format === 'plain' || raw.format === 'markdown') out.format = raw.format
  return out
}

function validateNotifyPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'invalid-input', 'notify 设置格式不正确')
  }
  const out = {}
  for (const key of ['enabled', 'user80', 'user100', 'global80', 'global100', 'daily', 'monthly']) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') {
      throw new HttpError(400, 'invalid-input', `notify.${key} 必须是布尔值`)
    }
    out[key] = input[key]
  }
  for (const key of ['botId', 'targetId']) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'string') {
      throw new HttpError(400, 'invalid-input', `notify.${key} 必须是字符串`)
    }
    const value = input[key].trim()
    if (/[\0\r\n]/.test(value) || value.length > 512) {
      throw new HttpError(400, 'invalid-input', `notify.${key} 格式不正确`)
    }
    out[key] = value
  }
  if (input.format !== undefined) {
    if (input.format !== 'plain' && input.format !== 'markdown') {
      throw new HttpError(400, 'invalid-input', 'notify.format 只支持 plain 或 markdown')
    }
    out.format = input.format
  }
  if (Object.keys(out).length === 0) {
    throw new HttpError(400, 'invalid-input', '没有可更新的通知设置项')
  }
  return out
}

function publicNotify(cfg) {
  return {
    enabled: cfg.enabled,
    botId: cfg.botId,
    targetId: cfg.targetId,
    format: cfg.format,
    user80: cfg.user80,
    user100: cfg.user100,
    global80: cfg.global80,
    global100: cfg.global100,
    daily: cfg.daily,
    monthly: cfg.monthly,
  }
}

/**
 * Create the plugin application.
 *
 * @param {object} opts
 * @param {object} opts.config  partial or complete plugin config
 * @param {object} [opts.agent] legacy single transport (used for every host)
 * @param {(connection: object) => object} [opts.createAgent] per-host transport factory
 * @param {string} opts.dataDir local data directory
 * @param {() => object | null} [opts.getDshIm] DSH-IM service accessor
 * @param {() => object | null} [opts.getCredentials] DSH credentials accessor
 * @param {() => Date} [opts.now] clock override for tests
 */
export async function createApp({
  config: rawConfig,
  agent = null,
  createAgent = null,
  dataDir,
  getDshIm = () => null,
  getCredentials = () => null,
  now = () => new Date(),
}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('createApp requires dataDir')
  const cfg = resolveConfig(rawConfig)
  await mkdir(dataDir, { recursive: true })
  const fallbackAgent = agent || null
  if (!fallbackAgent && typeof createAgent !== 'function') {
    throw new Error('createApp requires an agent transport or createAgent factory')
  }

  // Load hosts.json; migrate previous single-host host.json/config on first run.
  let hosts = await loadHostRecords(dataDir)
  if (hosts === null) {
    const legacy = await loadLegacyHostRecord(dataDir)
    const seed = legacy || configHostRecord(cfg)
    if (seed) {
      seed.name = uniqueHostName(seed.name, [])
      hosts = [seed]
      await saveHostRecords(dataDir, hosts)
      try {
        const text = await readFile(legacyNotifyPath(dataDir), 'utf8')
        if (text.trim()) {
          await mkdir(hostDataDir(dataDir, seed.name), { recursive: true })
          const target = hostNotifyStatePath(dataDir, seed.name)
          await writeFile(`${target}.tmp`, text, { encoding: 'utf8', mode: 0o600 })
          await rename(`${target}.tmp`, target)
          await rm(legacyNotifyPath(dataDir), { force: true })
        }
      } catch {
        // No legacy notify state; migration errors do not block startup.
      }
      if (legacy) await rm(legacyHostPath(dataDir), { force: true }).catch(() => {})
    } else {
      hosts = []
    }
  }

  const settingsPath = join(dataDir, 'settings.json')
  const auditPath = join(dataDir, 'audit.log')
  const storedSettings = await readJsonFile(settingsPath, {})
  let localSettings = {
    notify: normalizeStoredNotify(storedSettings?.notify),
  }

  const probeAgent = fallbackAgent || createAgent({
    host: '',
    port: 22,
    user: 'root',
    keyPath: '',
    agentPath: cfg.agentPath || '/usr/local/bin/vpn-agent',
  })
  if (!probeAgent || typeof probeAgent.getSummary !== 'function' || typeof probeAgent.run !== 'function') {
    throw new Error('createApp requires an agent transport')
  }

  function makeRuntime(record) {
    const transport = fallbackAgent || createAgent({
      host: record.host,
      port: record.port,
      user: record.user,
      keyPath: record.authType === 'keyPath' ? record.keyPath : '',
      agentPath: record.agentPath,
    })
    return {
      record,
      agent: transport,
      hostError: '',
      lastError: '',
      notifyStatePath: hostNotifyStatePath(dataDir, record.name),
      notifyState: normalizeNotifyState(null),
      notifyStateVersion: 0,
      stateQueue: Promise.resolve(),
      notifyInFlight: null,
    }
  }

  const runtimes = new Map()
  for (const record of hosts) runtimes.set(record.name, makeRuntime(record))
  for (const rt of runtimes.values()) {
    rt.notifyState = normalizeNotifyState(await readJsonFile(rt.notifyStatePath, null))
  }

  let settingsQueue = Promise.resolve()
  function updateLocalSettings(mutator) {
    const run = settingsQueue.then(async () => {
      const next = mutator(localSettings)
      await writeJsonAtomic(settingsPath, next)
      localSettings = next
      return next
    })
    settingsQueue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Commit a precomputed notify state if no local mutation or clear raced it.
   * Returns false when the expected version no longer matches.
   */
  function persistNotifyState(rt, next, expectedVersion = null) {
    const run = rt.stateQueue.then(async () => {
      if (expectedVersion !== null && rt.notifyStateVersion !== expectedVersion) return false
      await writeJsonAtomic(rt.notifyStatePath, next)
      rt.notifyState = next
      rt.notifyStateVersion += 1
      return true
    })
    rt.stateQueue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Drop one user's delivered-alert level after a local mutation that makes it
   * stale (reset, delete, re-create). Later threshold crossings must notify again.
   */
  function clearUserNotifyState(rt, name) {
    const run = rt.stateQueue.then(async () => {
      rt.notifyStateVersion += 1
      if (!Object.hasOwn(rt.notifyState.users, name)) return false
      const users = { ...rt.notifyState.users }
      delete users[name]
      const next = { ...rt.notifyState, users }
      await writeJsonAtomic(rt.notifyStatePath, next)
      rt.notifyState = next
      return true
    })
    rt.stateQueue = run.then(() => undefined, () => undefined)
    return run
  }

  let auditQueue = Promise.resolve()
  function audit(action, detail = '') {
    const line = `${now().toISOString()}\t${cleanLine(action, 40)}\t${cleanLine(detail, 200)}\n`
    const run = auditQueue.then(() => appendFile(auditPath, line, { encoding: 'utf8', mode: 0o600 }))
    auditQueue = run.then(() => undefined, () => undefined)
    return run.catch(() => undefined)
  }

  function credentialService() {
    try {
      return getCredentials() || null
    } catch {
      return null
    }
  }

  function resetNotifyState(rt) {
    const run = rt.stateQueue.then(async () => {
      rt.notifyStateVersion += 1
      const next = normalizeNotifyState(null)
      await writeJsonAtomic(rt.notifyStatePath, next)
      rt.notifyState = next
      return true
    })
    rt.stateQueue = run.then(() => undefined, () => undefined)
    return run
  }

  /** Push one host's connection (and resolved key material) into its transport. */
  async function applyHostToRuntime(rt) {
    let keyMaterial = ''
    if (rt.record.authType === 'credential') {
      try {
        keyMaterial = await readPrivateKey(credentialService(), rt.record.credentialKey)
      } catch (e) {
        rt.hostError = `无法读取已保存的 SSH 私钥：${cleanLine(e?.message || e)}。请在“编辑主机”中重新粘贴私钥。`
        if (typeof rt.agent.updateConnection === 'function') rt.agent.updateConnection({ host: '' })
        return
      }
    }
    rt.hostError = ''
    rt.lastError = ''
    if (typeof rt.agent.updateConnection === 'function') {
      rt.agent.updateConnection({
        host: rt.record.host,
        port: rt.record.port,
        user: rt.record.user,
        keyPath: rt.record.authType === 'keyPath' ? rt.record.keyPath : '',
        keyMaterial,
        agentPath: rt.record.agentPath,
      })
    }
  }

  for (const rt of runtimes.values()) await applyHostToRuntime(rt)

  function runtimeOf(name = '') {
    if (name) return runtimes.get(name) || null
    const first = runtimes.keys().next()
    return first.done ? null : runtimes.get(first.value)
  }

  function resolveRuntime(url, { required = true, ready = true } = {}) {
    const wanted = url.searchParams.get('host') || ''
    let rt = null
    if (wanted) {
      rt = runtimes.get(wanted) || null
      if (!rt) throw new HttpError(404, 'host-not-found', `主机不存在：${wanted}`)
    } else {
      rt = runtimeOf('')
    }
    if (!rt) {
      if (required) throw new HttpError(409, 'host-not-configured', '尚未配置 VPS 主机，请先添加主机')
      return null
    }
    if (ready && rt.hostError) throw new HttpError(409, 'host-not-ready', rt.hostError)
    return rt
  }

  function hostSummaryList() {
    return hosts.map((record) => {
      const rt = runtimes.get(record.name)
      const error = rt?.hostError || rt?.lastError || ''
      return {
        ...publicHost(record),
        status: error ? 'down' : 'ok',
        error,
      }
    })
  }

  /** Validate one host form payload and prepare optional key material. */
  async function resolveCandidate(body, existing = null) {
    let candidate
    try {
      candidate = normalizeHostInput(body, { current: existing })
    } catch (e) {
      throw new HttpError(400, 'invalid-input', e?.message || String(e))
    }
    let keyMaterial = ''
    let keyMeta = null
    let hasNewKey = false
    if (candidate.authType === 'credential') {
      const rawKey = typeof body?.privateKey === 'string' ? body.privateKey.trim() : ''
      if (rawKey) {
        try {
          const parsed = await parsePrivateKey(rawKey)
          keyMaterial = parsed.privateKey
          keyMeta = parsed.keyMeta
          hasNewKey = true
        } catch (e) {
          throw new HttpError(400, 'invalid-input', e?.message || String(e))
        }
      } else if (existing && existing.authType === 'credential' && existing.credentialKey) {
        try {
          keyMaterial = await readPrivateKey(credentialService(), existing.credentialKey)
          keyMeta = existing.keyMeta || null
        } catch {
          throw new HttpError(400, 'invalid-input', '请粘贴 SSH 私钥')
        }
      } else {
        throw new HttpError(400, 'invalid-input', '请粘贴 SSH 私钥')
      }
    }
    return { candidate, keyMaterial, keyMeta, hasNewKey }
  }

  async function testCandidate(candidate, keyMaterial) {
    if (typeof probeAgent.testConnection !== 'function') {
      throw new HttpError(501, 'not-supported', '当前传输不支持连接测试')
    }
    return probeAgent.testConnection({ ...candidate, keyMaterial })
  }

  function resolvedNotifyConfig() {
    const local = localSettings.notify || {}
    const base = cfg.notify
    return {
      enabled: typeof local.enabled === 'boolean' ? local.enabled : base.enabled,
      botId: typeof local.botId === 'string' ? local.botId.trim() : base.botId,
      targetId: typeof local.targetId === 'string' ? local.targetId.trim() : base.targetId,
      format: local.format === 'markdown' || local.format === 'plain' ? local.format : base.format,
      user80: typeof local.user80 === 'boolean' ? local.user80 : base.user80,
      user100: typeof local.user100 === 'boolean' ? local.user100 : base.user100,
      global80: typeof local.global80 === 'boolean' ? local.global80 : base.global80,
      global100: typeof local.global100 === 'boolean' ? local.global100 : base.global100,
      daily: typeof local.daily === 'boolean' ? local.daily : base.daily,
      monthly: typeof local.monthly === 'boolean' ? local.monthly : base.monthly,
    }
  }

  function reservedNames() {
    return new Set([cfg.ownerName, cfg.generalName].filter(Boolean))
  }

  function isOwnerName(name) {
    return name === cfg.ownerName
  }

  function dshImService() {
    try {
      return getDshIm() || null
    } catch {
      return null
    }
  }

  async function sendIm(text, notifyCfg) {
    const botId = notifyCfg.botId
    const targetId = notifyCfg.targetId
    if (!botId || !targetId) {
      return { status: 'skipped', reason: '未配置 DSH-IM 推送目标（botId/targetId）' }
    }
    const dshIm = dshImService()
    if (!dshIm || typeof dshIm.send !== 'function') {
      return { status: 'skipped', reason: 'DSH-IM 插件未安装或未启用' }
    }
    try {
      const result = await dshIm.send(botId, targetId, text, {
        format: notifyCfg.format === 'markdown' ? 'markdown' : 'plain',
      })
      if (result?.sent === true) return { status: 'sent' }
      if (result?.queued === true) {
        return { status: 'queued', reason: cleanLine(result.reason || '目标会话未激活，消息已入队') }
      }
      return { status: 'failed', reason: cleanLine(result?.reason || '投递未返回成功') }
    } catch (e) {
      return { status: 'failed', reason: cleanLine(e?.code || e?.message || e) }
    }
  }

  /** Global quota is a per-host vnstat all-outbound quota, not a VPS-agent setting. */
  function withHostQuota(rt, summary) {
    const quotaGb = Number(rt.record.trafficQuotaGB) || 0
    const outbound = typeof summary.outbound_month_bytes === 'number'
      && Number.isFinite(summary.outbound_month_bytes) ? summary.outbound_month_bytes : null
    if (quotaGb > 0 && outbound !== null) {
      const budgetBytes = Math.round(quotaGb * 1e9)
      const pct = budgetBytes > 0 ? Math.round((outbound * 1000) / budgetBytes) / 10 : null
      return {
        ...summary,
        global: {
          ...summary.global,
          budget_gb: quotaGb,
          budget_bytes: budgetBytes,
          used_bytes: outbound,
          status: pct !== null && pct >= 100 ? 'over' : pct !== null && pct >= 80 ? 'warn' : 'ok',
          enforce: false,
          percent: pct,
        },
      }
    }
    return {
      ...summary,
      global: {
        ...summary.global,
        budget_gb: quotaGb,
        budget_bytes: 0,
        used_bytes: outbound ?? 0,
        status: 'ok',
        enforce: false,
        percent: null,
      },
    }
  }

  async function runNotifyCheck(rt) {
    const notifyCfg = resolvedNotifyConfig()
    if (!hasNotifyTarget(notifyCfg)) {
      return { ok: true, status: 'skipped', reason: 'notify-disabled-or-unconfigured' }
    }
    if (!rt || rt.hostError) {
      return { ok: true, status: 'skipped', reason: rt ? 'host-not-ready' : 'host-not-configured' }
    }
    let s
    try {
      const result = await rt.agent.getSummary({ fresh: false })
      s = result.summary
      rt.lastError = ''
    } catch (e) {
      rt.lastError = cleanLine(e?.message || e)
      return {
        ok: false, status: 'failed', code: e?.code || 'agent-error',
        error: cleanLine(e?.message || e),
      }
    }

    const at = now()
    const versionAtPlan = rt.notifyStateVersion
    const effective = withHostQuota(rt, s)
    const plan = planNotifications(effective, notifyCfg, rt.notifyState, at)
    const text = buildNotificationMessage(plan, effective, at)
    if (!text) {
      if (JSON.stringify(plan.baseState) !== JSON.stringify(rt.notifyState)) {
        await persistNotifyState(rt, plan.baseState, versionAtPlan)
      }
      return { ok: true, status: 'noop', alerts: 0, digests: false }
    }
    const delivery = await sendIm(text, notifyCfg)
    const delivered = delivery.status === 'sent' || delivery.status === 'queued'
    const targetState = delivered ? plan.deliveredState : plan.baseState
    if (JSON.stringify(targetState) !== JSON.stringify(rt.notifyState)) {
      await persistNotifyState(rt, targetState, versionAtPlan)
    }
    if (delivered) {
      return {
        ok: true, status: delivery.status, alerts: plan.alerts.length,
        digests: plan.digests, reason: delivery.reason,
      }
    }
    return {
      ok: false, status: delivery.status, alerts: plan.alerts.length,
      digests: plan.digests, reason: delivery.reason,
    }
  }

  function checkRuntimeNotifications(rt) {
    if (rt.notifyInFlight) return rt.notifyInFlight
    rt.notifyInFlight = (async () => {
      try {
        return await runNotifyCheck(rt)
      } catch (e) {
        return {
          ok: false, status: 'failed', code: e?.code || 'internal',
          error: cleanLine(e?.message || e),
        }
      } finally {
        rt.notifyInFlight = null
      }
    })()
    return rt.notifyInFlight
  }

  async function checkNotifications() {
    const list = [...runtimes.values()]
    if (list.length === 0) {
      return { ok: true, status: 'skipped', reason: 'host-not-configured' }
    }
    const results = await Promise.all(list.map((rt) => checkRuntimeNotifications(rt)))
    if (results.length === 1) return { ...results[0], host: list[0].record.name }
    return {
      ok: results.every((r) => r.ok),
      results: results.map((r, i) => ({ host: list[i].record.name, ...r })),
    }
  }

  /** Local plugin settings only; VPS agent settings arrive through /summary. */
  function settingsPayload(rt = null) {
    const notifyCfg = resolvedNotifyConfig()
    const dshIm = dshImService()
    return {
      ok: true,
      defaults: agentDefaults(cfg),
      notify: publicNotify(notifyCfg),
      notify_ready: hasNotifyTarget(notifyCfg),
      target_configured: Boolean(notifyCfg.botId && notifyCfg.targetId),
      refresh_seconds: cfg.refreshSeconds,
      owner_name: cfg.ownerName,
      general_name: cfg.generalName,
      host: rt?.record.host || '',
      host_name: rt?.record.name || '',
      host_label: rt?.record.label || '',
      host_configured: Boolean(rt),
      host_error: rt?.hostError || '',
      dsh_im_available: Boolean(dshIm),
      updated_at: now().toISOString(),
    }
  }

  async function listTargetsPayload() {
    const notifyCfg = resolvedNotifyConfig()
    const current = { botId: notifyCfg.botId, targetId: notifyCfg.targetId }
    const dshIm = dshImService()
    if (!dshIm || typeof dshIm.listBots !== 'function') {
      return { ok: true, available: false, targets: [], current }
    }
    try {
      const botsRaw = await dshIm.listBots()
      const bots = Array.isArray(botsRaw) ? botsRaw : (Array.isArray(botsRaw?.bots) ? botsRaw.bots : [])
      const targets = []
      const errors = []
      for (const b of bots) {
        try {
          if (typeof dshIm.listTargets !== 'function') continue
          const listed = await dshIm.listTargets(b.botId)
          const arr = Array.isArray(listed) ? listed : (listed?.targets || [])
          for (const t of arr) {
            if (!t || typeof t.targetId !== 'string') continue
            targets.push({
              botId: b.botId,
              channel: b.channel || '',
              targetId: t.targetId,
              name: t.name ?? null,
              kind: t.kind ?? null,
            })
          }
        } catch (e) {
          errors.push(`listTargets(${b.botId}) 失败: ${cleanLine(e?.message || e)}`)
        }
      }
      return {
        ok: true, available: true, targets, current,
        error: errors.length ? errors.join('；') : '',
      }
    } catch (e) {
      return {
        ok: true, available: true, targets: [], current,
        error: cleanLine(e?.message || e),
      }
    }
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://dsh.invalid')
      const pathname = url.pathname
      let rel = null
      if (pathname === ROUTE_PREFIX) rel = '/'
      else if (pathname.startsWith(`${ROUTE_PREFIX}/`)) rel = pathname.slice(ROUTE_PREFIX.length)
      if (rel === null) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })

      let segments
      try {
        segments = rel.split('/').filter((x) => x !== '').map((x) => decodeURIComponent(x))
      } catch {
        throw new HttpError(400, 'invalid-path', '路径编码不正确')
      }
      const method = req.method || 'GET'
      const only = segments.length === 1 ? segments[0] : ''

      if (only === 'hosts') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        return json(res, 200, {
          ok: true,
          hosts: hostSummaryList(),
          credentials_available: Boolean(credentialService()),
          defaults: {
            port: 22,
            user: 'root',
            agentPath: cfg.agentPath || '/usr/local/bin/vpn-agent',
            trafficQuotaGB: Number.isFinite(Number(cfg.globalBudgetGB)) && Number(cfg.globalBudgetGB) > 0
              ? Number(cfg.globalBudgetGB) : DEFAULT_TRAFFIC_QUOTA_GB,
          },
        })
      }

      if (segments[0] === 'hosts' && segments[1] === 'test') {
        if (segments.length !== 2) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJsonBody(req)
        const existing = typeof body?.name === 'string' && body.name
          ? (hosts.find((h) => h.name === body.name) || null)
          : null
        const { candidate, keyMaterial, keyMeta } = await resolveCandidate(body, existing)
        const test = await testCandidate(candidate, keyMaterial)
        return json(res, 200, {
          ok: true,
          detail: test?.detail || null,
          key_meta: keyMeta,
        })
      }

      if (segments[0] === 'hosts' && segments[1] === 'add') {
        if (segments.length !== 2) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJsonBody(req)
        let name
        try {
          name = validateHostName(body?.name, hosts.map((h) => h.name))
        } catch (e) {
          throw new HttpError(400, 'invalid-input', e?.message || String(e))
        }
        const { candidate, keyMaterial, keyMeta, hasNewKey } = await resolveCandidate(body, null)
        const test = await testCandidate(candidate, keyMaterial)
        let credentialKey = ''
        let savedKeyMeta = keyMeta
        if (candidate.authType === 'credential') {
          if (!hasNewKey) throw new HttpError(400, 'invalid-input', '请粘贴 SSH 私钥')
          const creds = credentialService()
          if (!creds?.modifyRecord) {
            throw new HttpError(503, 'credentials-unavailable', 'DSH 凭据服务不可用，无法保存私钥；请改用私钥路径')
          }
          credentialKey = newCredentialKey()
          await savePrivateKey(creds, credentialKey, keyMaterial)
          if (!savedKeyMeta) {
            try {
              savedKeyMeta = (await parsePrivateKey(keyMaterial)).keyMeta
            } catch (e) {
              throw new HttpError(400, 'invalid-input', e?.message || String(e))
            }
          }
        }
        const nowIso = now().toISOString()
        const record = {
          name,
          ...candidate,
          ...(candidate.authType === 'credential' ? { credentialKey, keyMeta: savedKeyMeta } : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
        }
        hosts.push(record)
        try {
          await saveHostRecords(dataDir, hosts)
        } catch (e) {
          hosts = hosts.filter((h) => h.name !== name)
          if (credentialKey) await deletePrivateKey(credentialService(), credentialKey)
          throw e
        }
        const rt = makeRuntime(record)
        runtimes.set(name, rt)
        await applyHostToRuntime(rt)
        await audit('host-add', `${name} ${record.host}`)
        return json(res, 200, {
          ok: true,
          added: name,
          host: hostSummaryList().find((h) => h.name === name) || null,
          detail: test?.detail || null,
          hosts: hostSummaryList(),
        })
      }

      if (segments[0] === 'hosts' && segments[1] === 'update') {
        if (segments.length !== 2) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJsonBody(req)
        const name = String(body?.name || '')
        const existing = hosts.find((h) => h.name === name)
        if (!existing) throw new HttpError(404, 'host-not-found', `主机不存在：${name}`)
        const { candidate, keyMaterial, keyMeta, hasNewKey } = await resolveCandidate(body, existing)
        const test = await testCandidate(candidate, keyMaterial)
        let updated
        if (candidate.authType === 'credential') {
          if (hasNewKey && !credentialService()?.modifyRecord) {
            throw new HttpError(503, 'credentials-unavailable', 'DSH 凭据服务不可用，无法保存私钥；请改用私钥路径')
          }
          const credentialKey = existing.credentialKey || newCredentialKey()
          let savedKeyMeta = existing.keyMeta || keyMeta
          if (hasNewKey) {
            await savePrivateKey(credentialService(), credentialKey, keyMaterial)
            savedKeyMeta = keyMeta
          }
          if (!savedKeyMeta) {
            try {
              savedKeyMeta = (await parsePrivateKey(keyMaterial)).keyMeta
            } catch (e) {
              throw new HttpError(400, 'invalid-input', e?.message || String(e))
            }
          }
          updated = {
            ...existing,
            ...candidate,
            credentialKey,
            keyMeta: savedKeyMeta,
            updatedAt: now().toISOString(),
          }
        } else {
          if (existing.credentialKey) await deletePrivateKey(credentialService(), existing.credentialKey)
          updated = {
            ...existing,
            ...candidate,
            updatedAt: now().toISOString(),
          }
          delete updated.credentialKey
          delete updated.keyMeta
        }
        hosts = hosts.map((h) => (h.name === name ? updated : h))
        await saveHostRecords(dataDir, hosts)
        const rt = runtimes.get(name)
        rt.record = updated
        await applyHostToRuntime(rt)
        await resetNotifyState(rt)
        await audit('host-update', `${name} ${updated.host}`)
        return json(res, 200, {
          ok: true,
          name,
          host: hostSummaryList().find((h) => h.name === name) || null,
          hosts: hostSummaryList(),
          detail: test?.detail || null,
        })
      }

      if (segments[0] === 'hosts' && segments[1] === 'remove') {
        if (segments.length !== 2) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJsonBody(req)
        const name = String(body?.name || '')
        const existing = hosts.find((h) => h.name === name)
        if (!existing) throw new HttpError(404, 'host-not-found', `主机不存在：${name}`)
        if (existing.credentialKey) await deletePrivateKey(credentialService(), existing.credentialKey)
        await rm(hostDataDir(dataDir, name), { recursive: true, force: true }).catch(() => {})
        hosts = hosts.filter((h) => h.name !== name)
        await saveHostRecords(dataDir, hosts)
        runtimes.delete(name)
        await audit('host-remove', `${name} ${existing.host}`)
        return json(res, 200, { ok: true, removed: name, hosts: hostSummaryList() })
      }

      if (only === 'summary') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        const rt = resolveRuntime(url)
        const fresh = url.searchParams.get('fresh') === '1'
        let result
        try {
          result = await rt.agent.getSummary({ fresh })
          rt.lastError = ''
        } catch (e) {
          rt.lastError = cleanLine(e?.message || e)
          throw e
        }
        return json(res, 200, {
          ...withHostQuota(rt, result.summary),
          fetched_at: result.fetched_at,
          cached: result.cached,
          refresh_seconds: cfg.refreshSeconds,
          owner_name: cfg.ownerName,
          general_name: cfg.generalName,
          host_name: rt.record.name,
          host_label: rt.record.label,
          host_configured: true,
          hosts: hostSummaryList(),
        })
      }

      if (only === 'speed') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        const rt = resolveRuntime(url)
        // Always ask the agent directly; live speed must never reuse summary data.
        const raw = await rt.agent.run('speed', [])
        return json(res, 200, {
          ...normalizeSpeed(raw),
          host_name: rt.record.name,
          fetched_at: now().toISOString(),
        })
      }

      if (only === 'users') {
        const rt = resolveRuntime(url)
        if (method === 'GET') {
          const result = await rt.agent.getSummary({ fresh: false })
          return json(res, 200, {
            ok: true,
            period: result.summary.period,
            host: result.summary.host,
            host_name: rt.record.name,
            users: result.summary.users,
            total_bytes: result.summary.total_bytes,
            fetched_at: result.fetched_at,
            cached: result.cached,
          })
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const name = validateUsername(body.name, {
            allowProtected: false, protectedNames: reservedNames(),
          })
          const protocols = normalizeProtocols(body.protocols)
          let quota
          if (body.quota_gb !== undefined && body.quota_gb !== null) {
            quota = normalizeQuota(body.quota_gb)
          }
          const args = [name]
          if (quota !== undefined) args.push('--quota-gb', String(quota))
          args.push('--protocols', protocols.join(','))
          const data = await rt.agent.serialize(async () => {
            try {
              return await rt.agent.run('add-user', args)
            } finally {
              if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
            }
          })
          await clearUserNotifyState(rt, name)
          await audit('add-user', `${rt.record.name} ${name} protocols=${protocols.join(',')}`)
          const links = normalizeLinks(data?.links, name)
          const userRole = typeof data?.user?.role === 'string' ? data.user.role : 'user'
          const userQuota = Number.isFinite(Number(data?.user?.quota_gb))
            ? Number(data.user.quota_gb)
            : (quota ?? cfg.defaultQuotaGB)
          return json(res, 200, {
            ok: true,
            user: { name, role: userRole, quota_gb: userQuota },
            links,
            protocols,
            hysteria_restart: protocols.includes('hy2'),
          })
        }
        return methodNotAllowed(res, ['GET', 'POST'])
      }

      if (only === 'events') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        const rt = resolveRuntime(url)
        const limit = normalizeLimit(url.searchParams.get('limit'), 100, 1, 500)
        const probeLimit = Math.min(500, limit + 1)
        const raw = await rt.agent.run('events', ['--limit', String(probeLimit)])
        const data = normalizeEvents(raw, probeLimit)
        const hasMore = data.events.length > limit
        return json(res, 200, {
          ...data,
          events: data.events.slice(0, limit),
          has_more: hasMore,
          host_name: rt.record.name,
          fetched_at: now().toISOString(),
        })
      }

      if (only === 'settings') {
        if (method === 'GET') {
          const rt = resolveRuntime(url, { required: false, ready: false })
          return json(res, 200, settingsPayload(rt))
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const hasAgent = body.agent !== undefined
          const hasNotify = body.notify !== undefined
          if (hasAgent && hasNotify) {
            throw new HttpError(400, 'invalid-input', '一次只能保存一类设置（notify 或 agent）')
          }
          if (!hasAgent && !hasNotify) {
            throw new HttpError(400, 'invalid-input', '需要 notify 或 agent 设置')
          }
          if (hasAgent) {
            const agentPatch = body.agent
            if (!agentPatch || typeof agentPatch !== 'object' || Array.isArray(agentPatch)) {
              throw new HttpError(400, 'invalid-input', 'agent 限速设置格式不正确')
            }
            const keys = Object.keys(agentPatch)
            if (keys.length === 0) {
              throw new HttpError(400, 'invalid-input', '没有可更新的限速设置项')
            }
            const rejected = keys.filter((key) => !SPEED_SETTING_KEYS.has(key))
            if (rejected.length > 0) {
              throw new HttpError(
                400, 'invalid-input',
                `不支持的设置项 ${rejected.join(', ')}：配额/全局设置请在主机上配置，插件只支持修改限速设置`,
              )
            }
            const args = buildSpeedSettingsArgs(agentPatch)
            const rt = resolveRuntime(url)
            const data = await rt.agent.serialize(async () => {
              try {
                return await rt.agent.run('set-settings', args)
              } finally {
                if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
              }
            })
            await audit('update-settings', `${rt.record.name} agent=${keys.join(',')}`)
            return json(res, 200, {
              ...settingsPayload(rt),
              settings: normalizeAgentSettings(data?.settings),
              saved: { agent: true, notify: false },
              hysteria_restart: false,
            })
          }
          const notifyPatch = validateNotifyPatch(body.notify)
          const rt = resolveRuntime(url, { required: false, ready: false })
          await updateLocalSettings((cur) => ({
            ...cur,
            notify: { ...(cur.notify || {}), ...notifyPatch },
          }))
          await audit('update-settings', `${rt?.record.name ? `${rt.record.name} ` : ''}notify=${Object.keys(notifyPatch).join(',')}`)
          return json(res, 200, {
            ...settingsPayload(rt),
            settings: null,
            saved: { agent: false, notify: true },
            hysteria_restart: false,
          })
        }
        return methodNotAllowed(res, ['GET', 'POST'])
      }

      if (only === 'targets') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        return json(res, 200, await listTargetsPayload())
      }

      if (only === 'enforce') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const rt = resolveRuntime(url)
        const data = await rt.agent.serialize(async () => {
          try {
            return await rt.agent.run('enforce', [])
          } finally {
            if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
          }
        })
        await audit('enforce', rt.record.name)
        return json(res, 200, { ok: true, changes: Array.isArray(data?.changes) ? data.changes : [] })
      }

      if (segments[0] === 'notify' && segments[1] === 'test') {
        if (segments.length !== 2) return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const notifyCfg = resolvedNotifyConfig()
        if (!notifyCfg.botId || !notifyCfg.targetId) {
          throw new HttpError(400, 'target-missing', '请先选择并保存 DSH-IM 推送目标')
        }
        const rt = resolveRuntime(url, { required: false, ready: false })
        // Use only an already cached summary: testing DSH-IM must not block on SSH.
        const cached = rt && typeof rt.agent.peekSummary === 'function' ? rt.agent.peekSummary() : null
        const text = buildTestMessage(cached?.summary || null, now())
        const delivery = await sendIm(text, notifyCfg)
        await audit('notify-test', delivery.status)
        const ok = delivery.status === 'sent' || delivery.status === 'queued'
        return json(res, 200, { ok, delivery })
      }

      // /users/:name and /users/:name/{links,reset}
      if (segments[0] === 'users' && segments.length >= 2) {
        const rt = resolveRuntime(url)
        const name = validateUsername(segments[1])

        if (segments.length === 2) {
          if (method === 'PATCH') {
            const body = await readJsonBody(req)
            const hasQuota = body.quota_gb !== undefined
            const hasEnabled = body.enabled !== undefined
            const hasSpeedLimit = body.download_limit_mbps !== undefined
            const fieldCount = [hasQuota, hasEnabled, hasSpeedLimit].filter(Boolean).length
            if (fieldCount === 0) {
              throw new HttpError(400, 'invalid-input', '需要 quota_gb、enabled 或 download_limit_mbps')
            }
            if (fieldCount > 1) {
              // Separate agent commands cannot be atomic. Require one change per request.
              throw new HttpError(400, 'invalid-input', '一次只能修改配额、启停或下载限速之一')
            }
            const owner = isOwnerName(name)
            if (hasSpeedLimit) {
              const override = normalizeUserSpeedLimit(body.download_limit_mbps, { owner })
              const result = await rt.agent.serialize(async () => {
                try {
                  return await rt.agent.run(
                    'set-speed-limit',
                    [name, override === 'default' ? 'default' : String(override)],
                  )
                } finally {
                  if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
                }
              })
              await audit('update-user', `${rt.record.name} ${name} download_limit_mbps`)
              return json(res, 200, {
                ok: true, name, changed: { download_limit_mbps: override },
                hysteria_restart: false, result,
              })
            }
            if (hasEnabled && typeof body.enabled !== 'boolean') {
              throw new HttpError(400, 'invalid-input', 'enabled 必须是布尔值')
            }
            if (hasEnabled && !body.enabled && owner) {
              throw new HttpError(400, 'invalid-input', `不能停用保留用户 ${name}`)
            }
            const isGeneral = name === cfg.generalName
            const quota = hasQuota
              ? normalizeQuota(body.quota_gb, {
                allowZero: owner,
                maxGb: isGeneral ? GENERAL_MAX_QUOTA_GB : undefined,
              })
              : undefined
            if (hasQuota && owner && quota !== 0) {
              throw new HttpError(400, 'invalid-input', `${name} 的配额只能为 0（不限额）`)
            }
            const result = await rt.agent.serialize(async () => {
              try {
                if (hasQuota) return await rt.agent.run('set-quota', [name, String(quota)])
                return await rt.agent.run(body.enabled ? 'enable-user' : 'disable-user', [name])
              } finally {
                if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
              }
            })
            const changed = hasQuota ? { quota_gb: quota } : { enabled: body.enabled }
            await audit('update-user', `${rt.record.name} ${name} ${Object.keys(changed).join(',')}`)
            return json(res, 200, {
              ok: true, name, changed, hysteria_restart: true,
              result,
            })
          }
          if (method === 'DELETE') {
            if (reservedNames().has(name)) {
              throw new HttpError(400, 'invalid-input', `不能删除保留用户 ${name}`)
            }
            const data = await rt.agent.serialize(async () => {
              try {
                return await rt.agent.run('remove-user', [name])
              } finally {
                if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
              }
            })
            await clearUserNotifyState(rt, name)
            await audit('remove-user', `${rt.record.name} ${name}`)
            return json(res, 200, { ok: true, name, hysteria_restart: true, agent: { ok: data?.ok === true } })
          }
          return methodNotAllowed(res, ['PATCH', 'DELETE'])
        }

        if (segments.length === 3 && segments[2] === 'links') {
          if (method !== 'GET') return methodNotAllowed(res, ['GET'])
          const raw = await rt.agent.run('links', [name])
          const links = normalizeLinks(raw, name)
          await audit('links', `${rt.record.name} ${name}`)
          return json(res, 200, links)
        }

        if (segments.length === 3 && segments[2] === 'reset') {
          if (method !== 'POST') return methodNotAllowed(res, ['POST'])
          const data = await rt.agent.serialize(async () => {
            try {
              return await rt.agent.run('reset-usage', [name])
            } finally {
              if (typeof rt.agent.invalidateSummary === 'function') rt.agent.invalidateSummary()
            }
          })
          await clearUserNotifyState(rt, name)
          await audit('reset-usage', `${rt.record.name} ${name}`)
          return json(res, 200, {
            ok: true, name, period: typeof data?.period === 'string' ? data.period : '',
            hysteria_restart: true,
          })
        }
      }

      return json(res, 404, { ok: false, code: 'not-found', error: 'not found' })
    } catch (error) {
      return errorResponse(res, error)
    }
  }

  return {
    config: cfg,
    handle,
    checkNotifications,
    resolvedNotifyConfig,
    audit,
  }
}

