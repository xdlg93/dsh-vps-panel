import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp, ROUTE_PREFIX } from '../src/app.js'
import { AgentError, normalizeSummary } from '../src/agent.js'

const GIB = 1024 ** 3

function makeUser(name, usedGB, quotaGB, extra = {}) {
  const quotaBytes = quotaGB === 0 ? 0 : Math.round(quotaGB * GIB)
  const usedBytes = Math.round(usedGB * GIB)
  return {
    name,
    role: extra.role || 'user',
    enabled: extra.enabled !== false,
    blocked_reason: extra.blocked_reason || '',
    protocols: extra.protocols || { vless: true, hysteria2: true },
    quota_bytes: quotaBytes,
    quota_gb: quotaGB,
    download_limit_mbps: extra.download_limit_mbps ?? 0,
    download_limit_override: extra.download_limit_override ?? null,
    uplink_bytes: Math.round(usedBytes / 2),
    downlink_bytes: usedBytes - Math.round(usedBytes / 2),
    used_bytes: usedBytes,
    percent: quotaBytes > 0 ? Math.round((usedBytes * 1000) / quotaBytes) / 10 : null,
    online: extra.online || 0,
  }
}

function defaultSpeed() {
  return {
    ok: true,
    available: true,
    stale: false,
    ts: '2027-01-02T14:20:00+00:00',
    ts_epoch: 1798870800,
    interval_seconds: 2.02,
    sample_seconds: 2,
    users: {
      owner: {
        down_bps: 0, up_bps: 0, vless_down_bps: 0, vless_up_bps: 0,
        hysteria2_down_bps: 0, hysteria2_up_bps: 0,
      },
      general: {
        down_bps: 300000, up_bps: 10000, vless_down_bps: 0, vless_up_bps: 0,
        hysteria2_down_bps: 300000, hysteria2_up_bps: 10000,
      },
    },
    protocols: {
      vless: { down_bps: 0, up_bps: 0, available: true },
      hysteria2: { down_bps: 300000, up_bps: 10000, available: true },
      anytls: { down_bps: null, up_bps: null, available: false },
    },
    total: { down_bps: 300000, up_bps: 10000 },
  }
}

function baseSummary() {
  return {
    ok: true,
    period: '2026-12',
    host: 'vps.test',
    services: { xray: 'active', 'hysteria-server': 'active', 'anytls-server': 'active' },
    system: {
      mem_total: 1000, mem_available: 400, swap_total: 500, swap_free: 100,
      load: ['0.10', '0.20', '0.30'], uptime_seconds: 100,
    },
    total_bytes: 0,
    vnstat: { interface: 'eth0', month_tx_bytes: 12 * GIB },
    global: { budget_bytes: 2000 * GIB, budget_gb: 2000, used_bytes: 0, status: 'ok', enforce: false },
    settings: {
      default_quota_gb: 100,
      max_quota_gb: 100,
      global_budget_gb: 2000,
      global_enforce: false,
      speed_limit_enabled: true,
      default_download_limit_mbps: 20,
      general_download_limit_mbps: 50,
      hysteria2_download_limit_mbps: 100,
    },
    speed_limit: {
      enabled: true,
      owner_download_limit_mbps: 0,
      default_download_limit_mbps: 20,
      general_download_limit_mbps: 50,
      hysteria2_download_limit_mbps: 100,
      service: 'active',
    },
    speed: defaultSpeed(),
    users: [
      makeUser('owner', 0, 0, { role: 'owner', protocols: { vless: true, hysteria2: true, anytls: true } }),
      makeUser('general', 10, 100, { role: 'general', protocols: { vless: true, hysteria2: true, anytls: true } }),
      makeUser('alice', 85, 100),
    ],
  }
}

class FakeAgent {
  constructor(summary = baseSummary()) {
    this.summary = structuredClone(summary)
    this.calls = []
    this.events = [
      { id: 9, ts: '2026-12-31T03:16:31+00:00', kind: 'add', name: 'alice', detail: 'quota=100', secret: 'SHOULD-DROP' },
      { id: 8, ts: '2026-12-31T02:00:00+00:00', kind: 'quota', name: 'alice', detail: '80GB' },
    ]
    this.enforceChanges = []
    this.connection = null
    this.connectionHistory = []
    this.testError = null
    this.speed = structuredClone(this.summary.speed || defaultSpeed())
    this._tail = Promise.resolve()
    this._recompute()
  }

  updateConnection(conn) {
    this.connection = { ...conn }
    this.connectionHistory.push({ ...conn })
  }

  async testConnection(conn) {
    this.calls.push({
      command: 'test-connection',
      connection: {
        host: conn.host,
        port: conn.port,
        user: conn.user,
        keyPath: conn.keyPath,
        agentPath: conn.agentPath,
        hasKeyMaterial: Boolean(conn.keyMaterial),
      },
    })
    if (this.testError) throw this.testError
    return {
      ok: true,
      detail: {
        period: this.summary.period,
        users: this.summary.users.length,
        services: structuredClone(this.summary.services),
        services_active: 3,
      },
    }
  }

  _recompute() {
    let total = 0
    const settings = this.summary.settings
    for (const u of this.summary.users) {
      u.quota_bytes = u.quota_gb === 0 ? 0 : Math.round(u.quota_gb * GIB)
      u.used_bytes = u.uplink_bytes + u.downlink_bytes
      u.percent = u.quota_bytes > 0 ? Math.round((u.used_bytes * 1000) / u.quota_bytes) / 10 : null
      if (u.download_limit_override === undefined) u.download_limit_override = null
      if (u.role === 'owner') u.download_limit_mbps = 0
      else if (u.download_limit_override !== null) u.download_limit_mbps = u.download_limit_override
      else if (u.role === 'general') u.download_limit_mbps = settings.general_download_limit_mbps
      else u.download_limit_mbps = settings.default_download_limit_mbps
      total += u.used_bytes
    }
    const g = this.summary.global
    g.budget_gb = this.summary.settings.global_budget_gb
    g.budget_bytes = Math.round(g.budget_gb * GIB)
    g.enforce = this.summary.settings.global_enforce
    g.used_bytes = total
    g.percent = g.budget_bytes > 0 ? Math.round((total * 1000) / g.budget_bytes) / 10 : null
    g.status = g.percent !== null && g.percent >= 100 ? 'over' : g.percent !== null && g.percent >= 80 ? 'warn' : 'ok'
    this.summary.total_bytes = total
    this.summary.speed_limit = {
      enabled: settings.speed_limit_enabled !== false,
      owner_download_limit_mbps: 0,
      default_download_limit_mbps: settings.default_download_limit_mbps,
      general_download_limit_mbps: settings.general_download_limit_mbps,
      hysteria2_download_limit_mbps: settings.hysteria2_download_limit_mbps,
      service: 'active',
    }
  }

  async getSummary({ fresh = false } = {}) {
    this.calls.push({ command: 'summary', fresh })
    return {
      summary: normalizeSummary(structuredClone(this.summary)),
      cached: !fresh,
      fetched_at: new Date().toISOString(),
      age_ms: fresh ? 0 : 100,
    }
  }

  peekSummary() {
    return {
      summary: normalizeSummary(structuredClone(this.summary)),
      cached: true,
      fetched_at: new Date().toISOString(),
      age_ms: 0,
    }
  }

  invalidateSummary() {
    this.calls.push({ command: 'invalidate-summary' })
  }

  serialize(fn) {
    const next = this._tail.then(fn, fn)
    this._tail = next.then(() => undefined, () => undefined)
    return next
  }

  async run(command, args = []) {
    this.calls.push({ command, args: [...args] })
    const s = this.summary
    const find = (name) => s.users.find((u) => u.name === name)

    if (command === 'speed') {
      return { ...structuredClone(this.speed), ok: true }
    }
    if (command === 'events') {
      const limitIdx = args.indexOf('--limit')
      const requested = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 100
      const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 100
      return { ok: true, events: this.events.slice(0, limit) }
    }
    if (command === 'links') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      return {
        ok: true,
        name: u.name,
        role: u.role,
        vless: `vless://SECRET-UUID-${u.name}@vps.test:443#tag`,
        hysteria2: `hysteria2://${u.name}:SECRET-PASSWORD-${u.name}@vps.test:443/?x=1`,
        anytls: (u.role === 'owner' || u.role === 'general') ? `anytls://SECRET-ANYTLS-${u.name}@vps.test:8443/?insecure=1&sni=www.apple.com#Edge-AnyTLS` : null,
        extra: 'SHOULD-DROP',
      }
    }
    if (command === 'add-user') {
      const name = args[0]
      if (find(name)) throw new AgentError('agent-error', `user exists: ${name}`)
      const qIdx = args.indexOf('--quota-gb')
      const quota = qIdx >= 0 ? Number(args[qIdx + 1]) : s.settings.default_quota_gb
      const pIdx = args.indexOf('--protocols')
      const protocols = pIdx >= 0 ? args[pIdx + 1].split(',') : ['vless', 'hy2']
      const user = makeUser(name, 0, quota, {
        protocols: { vless: protocols.includes('vless'), hysteria2: protocols.includes('hy2') },
      })
      s.users.push(user)
      this._recompute()
      return {
        ok: true,
        user: { name, role: 'user', quota_gb: quota },
        links: {
          name, role: 'user',
          vless: protocols.includes('vless') ? `vless://SECRET-UUID-${name}@vps.test:443#tag` : null,
          hysteria2: protocols.includes('hy2') ? `hysteria2://${name}:SECRET-PASSWORD-${name}@vps.test:443/?x=1` : null,
          anytls: null,
        },
      }
    }
    if (command === 'set-quota') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      const gb = Number(args[1])
      if (u.role === 'owner' && gb !== 0) throw new AgentError('agent-error', 'owner quota must be 0 (unlimited)')
      if (u.role !== 'owner' && !(gb > 0)) throw new AgentError('agent-error', 'quota must be > 0')
      u.quota_gb = gb
      this._recompute()
      return { ok: true, name: u.name, quota_gb: gb }
    }
    if (command === 'set-speed-limit') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      const raw = args[1]
      let override
      if (raw === 'default') {
        override = null
      } else {
        const n = Number(raw)
        if (!Number.isInteger(n) || n < 0 || n > 100) {
          throw new AgentError('agent-error', `invalid speed limit: ${raw}`)
        }
        if (u.role === 'owner' && n !== 0) {
          throw new AgentError('agent-error', 'owner speed limit must be 0 or default')
        }
        override = n
      }
      u.download_limit_override = override
      this._recompute()
      return {
        ok: true,
        name: u.name,
        download_limit_mbps: u.download_limit_mbps,
        download_limit_override: u.download_limit_override,
      }
    }
    if (command === 'enable-user' || command === 'disable-user') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      const enabled = command === 'enable-user'
      if (u.role === 'owner' && !enabled) throw new AgentError('agent-error', 'cannot disable owner')
      u.enabled = enabled
      return { ok: true, name: u.name, enabled }
    }
    if (command === 'remove-user') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      if (u.role === 'owner' || u.role === 'general') {
        throw new AgentError('agent-error', `cannot remove protected user: ${args[0]}`)
      }
      s.users = s.users.filter((x) => x.name !== u.name)
      this._recompute()
      return { ok: true, name: u.name }
    }
    if (command === 'reset-usage') {
      const u = find(args[0])
      if (!u) throw new AgentError('agent-error', `no such user: ${args[0]}`)
      u.uplink_bytes = 0
      u.downlink_bytes = 0
      if (u.blocked_reason === 'quota') u.blocked_reason = ''
      this._recompute()
      return { ok: true, name: u.name, period: s.period }
    }
    if (command === 'set-settings') {
      const next = { ...s.settings }
      for (let i = 0; i < args.length; i += 2) {
        const flag = args[i]
        const value = args[i + 1]
        if (flag === '--default-quota-gb') next.default_quota_gb = Number(value)
        else if (flag === '--max-quota-gb') next.max_quota_gb = Number(value)
        else if (flag === '--global-budget-gb') next.global_budget_gb = Number(value)
        else if (flag === '--global-enforce') next.global_enforce = value === 'true'
        else if (flag === '--speed-limit-enabled') next.speed_limit_enabled = value === 'true'
        else if (flag === '--default-download-limit-mbps') next.default_download_limit_mbps = Number(value)
        else if (flag === '--general-download-limit-mbps') next.general_download_limit_mbps = Number(value)
        else if (flag === '--hysteria2-download-limit-mbps') next.hysteria2_download_limit_mbps = Number(value)
      }
      if (next.default_quota_gb > next.max_quota_gb) {
        throw new AgentError('agent-error', 'default_quota_gb cannot exceed max_quota_gb')
      }
      s.settings = next
      this._recompute()
      return { ok: true, settings: structuredClone(next) }
    }
    if (command === 'enforce') {
      return { ok: true, changes: structuredClone(this.enforceChanges) }
    }
    throw new Error(`FakeAgent: unsupported command ${command}`)
  }
}

class FakeDshIm {
  constructor() {
    this.calls = []
    this.result = { sent: true }
    this.bots = [
      { botId: 'bot-1', channel: 'qq' },
      { botId: 'bot-2', channel: 'wechat' },
    ]
    this.failBot = null
  }

  async send(botId, targetId, text, options) {
    this.calls.push({ botId, targetId, text, options })
    if (this.result instanceof Error) throw this.result
    return this.result
  }

  async listBots() {
    return this.bots
  }

  async listTargets(botId) {
    if (botId === this.failBot) throw new Error('bot offline')
    return botId === 'bot-1'
      ? [{ targetId: 'target-1', name: 'Owner', kind: 'user' }, { targetId: 'target-2', name: 'Group', kind: 'group' }]
      : [{ targetId: 'target-3', name: 'WeChat', kind: 'user' }]
  }
}

function fakeCredentials() {
  const records = new Map()
  return {
    records,
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, fn) {
      const next = await fn(records.get(key))
      if (next !== undefined) records.set(key, next)
      return next
    },
    async deleteRecord(key) { records.delete(key) },
  }
}

async function makeTestPrivateKey() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-keygen-'))
  try {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'id')], { stdio: 'ignore' })
    return await readFile(join(dir, 'id'), 'utf8')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function api(base, path, { method = 'GET', body, raw } = {}) {
  const init = { method, headers: {} }
  if (raw !== undefined) {
    init.body = raw
    init.headers['content-type'] = 'application/json'
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers['content-type'] = 'application/json'
  }
  const res = await fetch(base + path, init)
  let data = null
  try { data = await res.json() } catch { /* not json */ }
  return { status: res.status, data, headers: res.headers }
}

function hostNotifyStatePath(dataDir, hostName = 'vps.test') {
  return join(dataDir, 'hosts', hostName, 'notify-state.json')
}

async function setup(t, {
  summary, config = {}, dshIm = undefined, agent = undefined, credentials = null, createAgent = undefined,
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-'))
  const fakeAgent = agent || new FakeAgent(summary || baseSummary())
  const im = dshIm === null ? null : (dshIm || new FakeDshIm())
  const app = await createApp({
    config: { host: 'vps.test', refreshSeconds: 60, ...config },
    ...(createAgent ? { createAgent } : { agent: fakeAgent }),
    dataDir,
    getDshIm: () => im,
    getCredentials: () => credentials,
  })
  const server = createServer((req, res) => { app.handle(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${ROUTE_PREFIX}`
  t.after(async () => {
    await new Promise((resolve) => server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  })
  return { app, agent: fakeAgent, dshIm: im, dataDir, base, server }
}

test('read routes project summary, users, events, settings, targets, and links', async (t) => {
  const { agent, dshIm, dataDir, base } = await setup(t)
  assert.equal(agent.calls.length, 0, 'createApp must not call the agent eagerly')
  const aliceRaw = agent.summary.users.find((u) => u.name === 'alice')
  aliceRaw.online = 2
  aliceRaw.online_vless = 1
  aliceRaw.online_hysteria2 = 1
  aliceRaw.online_ips = [
    { protocol: 'vless', ip: '203.0.113.10', last_seen: 100, last_seen_at: '2026-12-31T03:16:31+00:00' },
    { protocol: 'hysteria2', ip: '203.0.113.11', addr: '203.0.113.11:18509', connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 90 },
  ]
  aliceRaw.online_detail = {
    vless: { online: 1, available: true, ips: [{ ip: '203.0.113.10', last_seen: 100, last_seen_at: '2026-12-31T03:16:31+00:00' }] },
    hysteria2: { online: 1, available: true, complete: true, instances: [{ ip: '203.0.113.11', addr: '203.0.113.11:18509', connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 90 }] },
  }

  const sum = await api(base, '/summary')
  assert.equal(sum.status, 200)
  assert.equal(sum.data.ok, true)
  assert.equal(sum.data.period, '2026-12')
  assert.equal(sum.data.outbound_month_bytes, 12 * GIB)
  assert.equal(sum.data.global.budget_gb, 2000)
  assert.equal(sum.data.global.budget_bytes, 2000 * 1e9)
  assert.equal(sum.data.global.used_bytes, 12 * GIB)
  assert.equal(sum.data.global.percent, 0.6)
  assert.equal(sum.data.global.enforce, false)
  assert.equal(sum.data.refresh_seconds, 60)
  assert.equal(typeof sum.data.fetched_at, 'string')
  const sumAlice = sum.data.users.find((u) => u.name === 'alice')
  assert.equal(sumAlice.used_bytes, 85 * GIB)
  assert.equal(sumAlice.online, 2)
  assert.equal(sumAlice.online_vless, 1)
  assert.equal(sumAlice.online_hysteria2, 1)
  assert.equal(sumAlice.online_ips.length, 2)
  assert.equal(sumAlice.online_detail.vless.available, true)
  assert.equal(sumAlice.online_detail.hysteria2.complete, true)
  assert.equal(sum.data.system.mem_used_pct, 60)
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, 1)

  const fresh = await api(base, '/summary?fresh=1')
  assert.equal(fresh.status, 200)
  assert.equal(agent.calls.filter((c) => c.command === 'summary').at(-1).fresh, true)

  const users = await api(base, '/users')
  assert.equal(users.status, 200)
  assert.equal(users.data.users.length, 3)
  assert.equal(users.data.period, '2026-12')
  const usersAlice = users.data.users.find((u) => u.name === 'alice')
  assert.equal(usersAlice.online_vless, 1)
  assert.equal(usersAlice.online_hysteria2, 1)
  assert.equal(usersAlice.online_ips[1].addr, '203.0.113.11:18509')
  assert.equal(usersAlice.online_detail.hysteria2.available, true)

  const events = await api(base, '/events?limit=2')
  assert.equal(events.status, 200)
  assert.equal(events.data.events.length, 2)
  assert.equal(events.data.has_more, false)
  assert.equal(events.data.events[0].secret, undefined)
  assert.equal(agent.calls.find((c) => c.command === 'events').args[0], '--limit')
  assert.equal(agent.calls.find((c) => c.command === 'events').args[1], '3')

  const summaryCallsBeforeSettings = agent.calls.filter((c) => c.command === 'summary').length
  const settings = await api(base, '/settings')
  assert.equal(settings.status, 200)
  assert.equal(settings.data.ok, true)
  assert.equal(settings.data.notify.botId, '')
  assert.equal(settings.data.dsh_im_available, true)
  assert.equal(settings.data.defaults.max_quota_gb, 100)
  assert.equal(settings.data.host, 'vps.test')
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, summaryCallsBeforeSettings, 'GET /settings is local-only')

  const targets = await api(base, '/targets')
  assert.equal(targets.status, 200)
  assert.equal(targets.data.available, true)
  assert.equal(targets.data.targets.length, 3)
  assert.equal(targets.data.current.botId, '')
  assert.equal(dshIm.calls.length, 0)

  const links = await api(base, '/users/alice/links')
  assert.equal(links.status, 200)
  assert.equal(links.data.ok, true)
  assert.match(links.data.vless, /^vless:\/\//)
  assert.match(links.data.hysteria2, /^hysteria2:\/\//)
  assert.equal(links.data.extra, undefined)
  assert.equal(links.data.secret, undefined)
  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\tlinks\tvps.test alice\n/)
  assert.doesNotMatch(audit, /SECRET-UUID|SECRET-PASSWORD/)

  const missing = await api(base, '/users/nobody/links')
  assert.equal(missing.status, 404)
  assert.equal(missing.data.code, 'agent-error')

  assert.equal((await api(base, '/missing')).status, 404)
  const wrongMethod = await api(base, '/summary', { method: 'POST' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'GET')
  const badPathMethod = await api(base, '/users/alice/links', { method: 'DELETE' })
  assert.equal(badPathMethod.status, 405)
  const badJson = await api(base, '/users', { method: 'POST', raw: '{' })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.data.code, 'invalid-json')
})

test('GET /speed asks the agent directly without touching the summary cache', async (t) => {
  const { agent, base } = await setup(t)
  agent.calls.length = 0

  const sum = await api(base, '/summary')
  assert.equal(sum.status, 200)
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, 1)

  const speed = await api(base, '/speed')
  assert.equal(speed.status, 200)
  assert.equal(speed.data.ok, true)
  assert.equal(speed.data.host_name, 'vps.test')
  assert.equal(typeof speed.data.fetched_at, 'string')
  assert.equal(speed.data.available, true)
  assert.equal(speed.data.stale, false)
  assert.equal(speed.data.ts, '2027-01-02T14:20:00+00:00')
  assert.equal(speed.data.ts_epoch, 1798870800)
  assert.equal(speed.data.interval_seconds, 2.02)
  assert.equal(speed.data.sample_seconds, 2)
  assert.deepEqual(speed.data.users.general, {
    down_bps: 300000, up_bps: 10000, vless_down_bps: 0, vless_up_bps: 0,
    hysteria2_down_bps: 300000, hysteria2_up_bps: 10000,
  })
  assert.deepEqual(speed.data.protocols.vless, { down_bps: 0, up_bps: 0, available: true })
  assert.deepEqual(speed.data.protocols.hysteria2, { down_bps: 300000, up_bps: 10000, available: true })
  assert.deepEqual(speed.data.protocols.anytls, { down_bps: null, up_bps: null, available: false })
  assert.deepEqual(speed.data.total, { down_bps: 300000, up_bps: 10000 })
  const speedCalls = agent.calls.filter((c) => c.command === 'speed')
  assert.equal(speedCalls.length, 1)
  assert.deepEqual(speedCalls[0].args, [])
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, 1, 'GET /speed must not call summary')

  // Live flags are preserved even when the sample is unavailable or stale.
  agent.speed.stale = true
  agent.speed.available = false
  const stale = await api(base, '/speed')
  assert.equal(stale.status, 200)
  assert.equal(stale.data.available, false)
  assert.equal(stale.data.stale, true)
  assert.equal(stale.data.protocols.anytls.down_bps, null)
  assert.equal(stale.data.protocols.anytls.available, false)
  assert.equal(agent.calls.filter((c) => c.command === 'speed').length, 2, 'each poll reaches the agent')
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, 1)

  // Malformed samples are projected to safe values, keeping AnyTLS null.
  agent.speed = {
    ok: true,
    available: true,
    stale: false,
    users: { owner: { down_bps: -5, up_bps: NaN, vless_down_bps: 'oops' } },
    protocols: { vless: { down_bps: 1, up_bps: 2, available: true } },
  }
  const malformed = await api(base, '/speed')
  assert.equal(malformed.status, 200)
  assert.equal(malformed.data.users.owner.down_bps, 0)
  assert.equal(malformed.data.users.owner.up_bps, 0)
  assert.equal(malformed.data.users.owner.hysteria2_down_bps, 0)
  assert.equal(malformed.data.protocols.vless.available, true)
  assert.equal(malformed.data.protocols.hysteria2.available, false)
  assert.equal(malformed.data.protocols.anytls.down_bps, null)

  const wrong = await api(base, '/speed', { method: 'POST' })
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'GET')
})

test('user write routes validate inputs, serialize agent commands, and audit without links', async (t) => {
  const { agent, dataDir, base } = await setup(t)

  const add = await api(base, '/users', {
    method: 'POST',
    body: { name: 'carol', quota_gb: 50, protocols: ['vless', 'hy2'] },
  })
  assert.equal(add.status, 200)
  assert.deepEqual(add.data.user, { name: 'carol', role: 'user', quota_gb: 50 })
  assert.match(add.data.links.vless, /^vless:\/\//)
  assert.equal(add.data.hysteria_restart, true)
  const addCall = agent.calls.find((c) => c.command === 'add-user')
  assert.deepEqual(addCall.args, ['carol', '--quota-gb', '50', '--protocols', 'vless,hy2'])
  assert.equal(add.data.links.secret, undefined)

  const addDefault = await api(base, '/users', {
    method: 'POST',
    body: { name: 'dave', protocols: 'vless' },
  })
  assert.equal(addDefault.status, 200)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'add-user').at(-1).args, ['dave', '--protocols', 'vless'])
  assert.equal(addDefault.data.user.quota_gb, 100)
  assert.equal(addDefault.data.links.vless.includes('SECRET-UUID-dave'), true)
  assert.equal(addDefault.data.links.hysteria2, null)
  assert.equal(addDefault.data.hysteria_restart, false)

  for (const body of [
    { name: 'owner', quota_gb: 10 },
    { name: 'Bad Name', quota_gb: 10 },
    { name: 'eve', protocols: [] },
    { name: 'eve', protocols: ['socks'] },
    { name: 'eve', quota_gb: 101 },
    { name: 'eve', quota_gb: 0 },
    { name: 'eve', quota_gb: '50' },
    { name: 'eve', quota_gb: true },
    { name: 'eve', quota_gb: [50] },
  ]) {
    const r = await api(base, '/users', { method: 'POST', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  assert.equal(agent.calls.filter((c) => c.command === 'add-user').length, 2)
  const duplicate = await api(base, '/users', { method: 'POST', body: { name: 'carol', quota_gb: 10 } })
  assert.equal(duplicate.status, 409)
  assert.match(duplicate.data.error, /user exists/)

  const patchQuota = await api(base, '/users/carol', { method: 'PATCH', body: { quota_gb: 60 } })
  assert.equal(patchQuota.status, 200)
  assert.deepEqual(patchQuota.data.changed, { quota_gb: 60 })
  assert.equal(patchQuota.data.hysteria_restart, true)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-quota').at(-1).args, ['carol', '60'])

  const patchDisabled = await api(base, '/users/carol', { method: 'PATCH', body: { enabled: false } })
  assert.equal(patchDisabled.status, 200)
  assert.deepEqual(patchDisabled.data.changed, { enabled: false })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'disable-user').at(-1).args, ['carol'])

  // A two-field PATCH is rejected before any agent command, so a later
  // failure cannot leave the first change applied.
  const setQuotaCallsBefore = agent.calls.filter((c) => c.command === 'set-quota').length
  const disableCallsBefore = agent.calls.filter((c) => c.command === 'disable-user').length
  const combinedPatch = await api(base, '/users/carol', {
    method: 'PATCH', body: { quota_gb: 70, enabled: true },
  })
  assert.equal(combinedPatch.status, 400)
  assert.equal(agent.calls.filter((c) => c.command === 'set-quota').length, setQuotaCallsBefore)
  assert.equal(agent.calls.filter((c) => c.command === 'disable-user').length, disableCallsBefore)

  const reEnable = await api(base, '/users/carol', { method: 'PATCH', body: { enabled: true } })
  assert.equal(reEnable.status, 200)
  assert.deepEqual(reEnable.data.changed, { enabled: true })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'enable-user').at(-1).args, ['carol'])

  for (const [path, body] of [
    ['/users/carol', {}],
    ['/users/carol', { enabled: 'no' }],
    ['/users/carol', { quota_gb: 0 }],
    ['/users/carol', { quota_gb: '60' }],
    ['/users/carol', { quota_gb: true }],
    ['/users/general', { quota_gb: 0 }],
    ['/users/owner', { quota_gb: 10 }],
    ['/users/owner', { enabled: false }],
  ]) {
    const r = await api(base, path, { method: 'PATCH', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  const ownerPatch = await api(base, '/users/owner', { method: 'PATCH', body: { quota_gb: 0 } })
  assert.equal(ownerPatch.status, 200)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-quota').at(-1).args, ['owner', '0'])

  const reset = await api(base, '/users/carol/reset', { method: 'POST' })
  assert.equal(reset.status, 200)
  assert.equal(reset.data.name, 'carol')
  assert.equal(reset.data.period, '2026-12')
  assert.equal(reset.data.hysteria_restart, true)

  const del = await api(base, '/users/carol', { method: 'DELETE' })
  assert.equal(del.status, 200)
  assert.equal(del.data.hysteria_restart, true)
  const removeCallsBefore = agent.calls.filter((c) => c.command === 'remove-user').length
  const protectedDelete = await api(base, '/users/owner', { method: 'DELETE' })
  assert.equal(protectedDelete.status, 400)
  assert.match(protectedDelete.data.error, /保留用户/)
  const generalDelete = await api(base, '/users/general', { method: 'DELETE' })
  assert.equal(generalDelete.status, 400)
  assert.equal(agent.calls.filter((c) => c.command === 'remove-user').length, removeCallsBefore)

  agent.enforceChanges = [{ name: 'alice', action: 'blocked' }]
  const enforce = await api(base, '/enforce', { method: 'POST' })
  assert.equal(enforce.status, 200)
  assert.equal(enforce.data.changes.length, 1)
  assert.equal(agent.calls.filter((c) => c.command === 'enforce').length, 1)

  const huge = await api(base, '/users', {
    method: 'POST',
    raw: JSON.stringify({ name: 'eve', pad: 'x'.repeat(70 * 1024) }),
  })
  assert.equal(huge.status, 413)
  assert.equal(huge.data.code, 'payload-too-large')

  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.doesNotMatch(audit, /SECRET-UUID|SECRET-PASSWORD|vless:\/\/|hysteria2:\/\//)
  assert.match(audit, /\tadd-user\tvps.test carol/)
  assert.match(audit, /\tupdate-user\tvps.test carol/)
  assert.match(audit, /\treset-usage\tvps.test carol/)
  assert.match(audit, /\tremove-user\tvps.test carol/)
  assert.match(audit, /\tenforce\tvps.test/)
})

test('PATCH user download_limit_mbps sends set-speed-limit and reports no restart', async (t) => {
  const { agent, dataDir, base } = await setup(t)

  const invalidatesBefore = agent.calls.filter((c) => c.command === 'invalidate-summary').length
  const alice10 = await api(base, '/users/alice', { method: 'PATCH', body: { download_limit_mbps: 10 } })
  assert.equal(alice10.status, 200)
  assert.equal(alice10.data.ok, true)
  assert.equal(alice10.data.name, 'alice')
  assert.deepEqual(alice10.data.changed, { download_limit_mbps: 10 })
  assert.equal(alice10.data.hysteria_restart, false)
  assert.equal(alice10.data.result.ok, true)
  assert.equal(alice10.data.result.name, 'alice')
  assert.equal(alice10.data.result.download_limit_mbps, 10)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['alice', '10'])
  assert.equal(
    agent.calls.filter((c) => c.command === 'invalidate-summary').length,
    invalidatesBefore + 1,
    'speed-limit writes invalidate the summary cache',
  )
  const sum10 = await api(base, '/summary')
  const alice10Row = sum10.data.users.find((u) => u.name === 'alice')
  assert.equal(alice10Row.download_limit_mbps, 10)
  assert.equal(alice10Row.download_limit_override, 10)

  const alice50 = await api(base, '/users/alice', { method: 'PATCH', body: { download_limit_mbps: 50 } })
  assert.equal(alice50.status, 200)
  assert.deepEqual(alice50.data.changed, { download_limit_mbps: 50 })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['alice', '50'])

  const aliceDefault = await api(base, '/users/alice', { method: 'PATCH', body: { download_limit_mbps: 'default' } })
  assert.equal(aliceDefault.status, 200)
  assert.deepEqual(aliceDefault.data.changed, { download_limit_mbps: 'default' })
  assert.equal(aliceDefault.data.hysteria_restart, false)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['alice', 'default'])
  const sumDefault = await api(base, '/summary')
  const aliceDefaultRow = sumDefault.data.users.find((u) => u.name === 'alice')
  assert.equal(aliceDefaultRow.download_limit_override, null)
  assert.equal(aliceDefaultRow.download_limit_mbps, 20, 'inherits the agent default')

  const aliceZero = await api(base, '/users/alice', { method: 'PATCH', body: { download_limit_mbps: 0 } })
  assert.equal(aliceZero.status, 200)
  assert.deepEqual(aliceZero.data.changed, { download_limit_mbps: 0 })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['alice', '0'])
  const sumZero = await api(base, '/summary')
  const aliceZeroRow = sumZero.data.users.find((u) => u.name === 'alice')
  assert.equal(aliceZeroRow.download_limit_override, 0)
  assert.equal(aliceZeroRow.download_limit_mbps, 0)

  const general50 = await api(base, '/users/general', { method: 'PATCH', body: { download_limit_mbps: 50 } })
  assert.equal(general50.status, 200)
  assert.deepEqual(general50.data.changed, { download_limit_mbps: 50 })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['general', '50'])

  const ownerZero = await api(base, '/users/owner', { method: 'PATCH', body: { download_limit_mbps: 0 } })
  assert.equal(ownerZero.status, 200)
  assert.deepEqual(ownerZero.data.changed, { download_limit_mbps: 0 })
  assert.equal(ownerZero.data.hysteria_restart, false)
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['owner', '0'])
  assert.equal(ownerZero.data.result.download_limit_mbps, 0)

  const ownerDefault = await api(base, '/users/owner', { method: 'PATCH', body: { download_limit_mbps: 'default' } })
  assert.equal(ownerDefault.status, 200)
  assert.deepEqual(ownerDefault.data.changed, { download_limit_mbps: 'default' })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-speed-limit').at(-1).args, ['owner', 'default'])

  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\tupdate-user\tvps.test alice download_limit_mbps\n/)
  assert.match(audit, /\tupdate-user\tvps.test owner download_limit_mbps\n/)

  // Validation happens before any agent command for both single and combined fields.
  const callsBeforeInvalid = agent.calls.length
  for (const body of [
    { download_limit_mbps: -1 },
    { download_limit_mbps: 101 },
    { download_limit_mbps: 10.5 },
    { download_limit_mbps: '10' },
    { download_limit_mbps: '0' },
    { download_limit_mbps: true },
    { download_limit_mbps: null },
  ]) {
    const r = await api(base, '/users/alice', { method: 'PATCH', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  for (const body of [
    { quota_gb: 60, download_limit_mbps: 10 },
    { enabled: true, download_limit_mbps: 10 },
    { quota_gb: 60, enabled: true, download_limit_mbps: 10 },
  ]) {
    const r = await api(base, '/users/alice', { method: 'PATCH', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  const ownerRejected = await api(base, '/users/owner', { method: 'PATCH', body: { download_limit_mbps: 10 } })
  assert.equal(ownerRejected.status, 400)
  assert.match(ownerRejected.data.error, /owner/)
  const generalRejected = await api(base, '/users/general', { method: 'PATCH', body: { download_limit_mbps: 101 } })
  assert.equal(generalRejected.status, 400)
  assert.equal(agent.calls.length, callsBeforeInvalid, 'invalid PATCH bodies must not reach the agent')
})

test('general quota can be raised to 1TiB while regular users stay capped at 100GB', async (t) => {
  const { agent, base } = await setup(t)
  const general = await api(base, '/users/general', { method: 'PATCH', body: { quota_gb: 1024 } })
  assert.equal(general.status, 200)
  assert.deepEqual(general.data.changed, { quota_gb: 1024 })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-quota').at(-1).args, ['general', '1024'])
  const generalTooLarge = await api(base, '/users/general', { method: 'PATCH', body: { quota_gb: 1025 } })
  assert.equal(generalTooLarge.status, 400)
  assert.match(generalTooLarge.data.error, /1024/)

  const alice = await api(base, '/users/alice', { method: 'PATCH', body: { quota_gb: 100 } })
  assert.equal(alice.status, 200)
  const aliceTooLarge = await api(base, '/users/alice', { method: 'PATCH', body: { quota_gb: 100.5 } })
  assert.equal(aliceTooLarge.status, 400)
  assert.match(aliceTooLarge.data.error, /100/)
  const createTooLarge = await api(base, '/users', {
    method: 'POST',
    body: { name: 'newbie', quota_gb: 101, protocols: ['vless'] },
  })
  assert.equal(createTooLarge.status, 400)
})

test('configured owner and general names are reserved by local validation', async (t) => {
  const { agent, base } = await setup(t, {
    config: { ownerName: 'boss', generalName: 'shared' },
  })
  for (const name of ['boss', 'shared']) {
    const add = await api(base, '/users', { method: 'POST', body: { name, quota_gb: 10 } })
    assert.equal(add.status, 400, name)
    const del = await api(base, '/users/' + name, { method: 'DELETE' })
    assert.equal(del.status, 400, name)
    const quota = await api(base, '/users/' + name, { method: 'PATCH', body: { quota_gb: 10 } })
    if (name === 'boss') assert.equal(quota.status, 400, 'owner quota other than 0 must fail locally')
    const boot = await api(base, '/users/' + name, { method: 'PATCH', body: { enabled: false } })
    if (name === 'boss') assert.equal(boot.status, 400, 'owner cannot be disabled locally')
  }
  assert.equal(agent.calls.filter((c) => c.command === 'add-user').length, 0)
  assert.equal(agent.calls.filter((c) => c.command === 'remove-user').length, 0)
})

test('settings routes persist local notify config and reject agent quota edits', async (t) => {
  const { agent, dataDir, base } = await setup(t)

  const saveNotify = await api(base, '/settings', {
    method: 'POST',
    body: {
      notify: {
        enabled: true,
        botId: 'bot-1',
        targetId: 'target-1',
        format: 'markdown',
        user80: true,
        user100: false,
        global80: true,
        global100: false,
        daily: true,
        monthly: true,
      },
    },
  })
  assert.equal(saveNotify.status, 200)
  assert.equal(saveNotify.data.saved.notify, true)
  assert.equal(saveNotify.data.saved.agent, false)
  assert.equal(saveNotify.data.hysteria_restart, false)
  assert.equal(saveNotify.data.settings, null)
  assert.equal(saveNotify.data.notify.format, 'markdown')
  assert.equal(saveNotify.data.target_configured, true)
  assert.equal(saveNotify.data.notify_ready, true)
  assert.equal(agent.calls.length, 0, 'notify-only save must not call SSH')

  const stored = JSON.parse(await readFile(join(dataDir, 'settings.json'), 'utf8'))
  assert.equal(stored.notify.botId, 'bot-1')
  assert.equal(stored.notify.format, 'markdown')
  assert.equal(stored.notify.user100, false)
  assert.equal((await stat(join(dataDir, 'settings.json'))).mode & 0o777, 0o600)

  const reread = await api(base, '/settings')
  assert.equal(reread.data.notify.botId, 'bot-1')
  assert.equal(reread.data.notify.targetId, 'target-1')
  assert.equal(reread.data.notify.format, 'markdown')

  const targets = await api(base, '/targets')
  assert.deepEqual(targets.data.current, { botId: 'bot-1', targetId: 'target-1' })

  const beforeAgentEdit = agent.calls.length
  const agentEdit = await api(base, '/settings', { method: 'POST', body: { agent: { default_quota_gb: 50, max_quota_gb: 80 } } })
  assert.equal(agentEdit.status, 400)
  assert.match(agentEdit.data.error, /主机上配置/)
  assert.equal(agent.calls.length, beforeAgentEdit, 'agent settings must not call SSH')

  const both = await api(base, '/settings', {
    method: 'POST',
    body: { notify: { enabled: false } },
  })
  assert.equal(both.status, 200)
  assert.equal(both.data.saved.agent, false)
  assert.equal(both.data.saved.notify, true)
  assert.equal(both.data.notify.enabled, false)

  for (const body of [
    {},
    { notify: null },
    { notify: { enabled: 'yes' } },
    { notify: { botId: 7 } },
    { notify: { format: 'html' } },
    { notify: { unknown: true } },
    { notify: { botId: 'x\ny' } },
    { agent: { default_quota_gb: 0 } },
    { agent: { global_enforce: 'true' } },
    { agent: { global_budget_gb: [900] } },
    { agent: { default_quota_gb: '50' } },
  ]) {
    const r = await api(base, '/settings', { method: 'POST', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  assert.equal(agent.calls.filter((c) => c.command === 'set-settings').length, 0)
})

test('POST /settings agent branch updates speed settings and rejects quota or unknown keys', async (t) => {
  const { agent, dataDir, base } = await setup(t)
  agent.calls.length = 0

  const invalidatesBefore = agent.calls.filter((c) => c.command === 'invalidate-summary').length
  const saved = await api(base, '/settings', {
    method: 'POST',
    body: {
      agent: {
        hysteria2_download_limit_mbps: 0,
        speed_limit_enabled: false,
        general_download_limit_mbps: 70,
        default_download_limit_mbps: 30,
      },
    },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.ok, true)
  assert.equal(saved.data.saved.agent, true)
  assert.equal(saved.data.saved.notify, false)
  assert.equal(saved.data.hysteria_restart, false)
  assert.equal(saved.data.host_name, 'vps.test')
  assert.deepEqual(saved.data.settings, {
    default_quota_gb: 100,
    max_quota_gb: 100,
    global_budget_gb: 2000,
    global_enforce: false,
    speed_limit_enabled: false,
    default_download_limit_mbps: 30,
    general_download_limit_mbps: 70,
    hysteria2_download_limit_mbps: 0,
  })
  assert.deepEqual(agent.calls.filter((c) => c.command === 'set-settings').at(-1).args, [
    '--speed-limit-enabled', 'false',
    '--default-download-limit-mbps', '30',
    '--general-download-limit-mbps', '70',
    '--hysteria2-download-limit-mbps', '0',
  ])
  assert.equal(
    agent.calls.filter((c) => c.command === 'invalidate-summary').length,
    invalidatesBefore + 1,
    'agent settings writes invalidate the summary cache',
  )
  const sum = await api(base, '/summary')
  assert.equal(sum.status, 200)
  assert.equal(sum.data.settings.speed_limit_enabled, false)
  assert.equal(sum.data.settings.default_download_limit_mbps, 30)
  assert.equal(sum.data.settings.general_download_limit_mbps, 70)
  assert.equal(sum.data.settings.hysteria2_download_limit_mbps, 0)
  assert.equal(sum.data.speed_limit.enabled, false)
  assert.equal(sum.data.speed_limit.default_download_limit_mbps, 30)
  assert.equal(sum.data.speed_limit.hysteria2_download_limit_mbps, 0)
  assert.equal(sum.data.users.find((u) => u.name === 'alice').download_limit_mbps, 30)

  const partial = await api(base, '/settings', {
    method: 'POST',
    body: { agent: { hysteria2_download_limit_mbps: 250 } },
  })
  assert.equal(partial.status, 200)
  assert.deepEqual(
    agent.calls.filter((c) => c.command === 'set-settings').at(-1).args,
    ['--hysteria2-download-limit-mbps', '250'],
  )
  assert.equal(partial.data.settings.hysteria2_download_limit_mbps, 250)

  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\tupdate-settings\tvps.test agent=/)

  const callsBeforeInvalid = agent.calls.length
  for (const body of [
    { agent: {} },
    { agent: [] },
    { agent: null },
    { agent: 'x' },
    { agent: { default_quota_gb: 20 } },
    { agent: { max_quota_gb: 80 } },
    { agent: { global_budget_gb: 900 } },
    { agent: { global_enforce: true } },
    { agent: { unknown_key: 1 } },
    { agent: { default_download_limit_mbps: '20' } },
    { agent: { default_download_limit_mbps: 20.5 } },
    { agent: { default_download_limit_mbps: true } },
    { agent: { default_download_limit_mbps: 0 } },
    { agent: { default_download_limit_mbps: 101 } },
    { agent: { general_download_limit_mbps: 0 } },
    { agent: { general_download_limit_mbps: 101 } },
    { agent: { hysteria2_download_limit_mbps: -1 } },
    { agent: { hysteria2_download_limit_mbps: 1001 } },
    { agent: { hysteria2_download_limit_mbps: '100' } },
    { agent: { speed_limit_enabled: 'true' } },
    { agent: { speed_limit_enabled: 1 } },
    { agent: { default_download_limit_mbps: 20, extra: 1 } },
  ]) {
    const r = await api(base, '/settings', { method: 'POST', body })
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  assert.equal(agent.calls.length, callsBeforeInvalid, 'invalid agent settings must not call SSH')

  for (const body of [
    { agent: { default_quota_gb: 50, max_quota_gb: 80 } },
    { agent: { global_budget_gb: 900 } },
    { agent: { default_quota_gb: 20, default_download_limit_mbps: 20 } },
    { agent: { unknown_key: 1 } },
  ]) {
    const r = await api(base, '/settings', { method: 'POST', body })
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.match(r.data.error, /主机上配置/)
  }
  assert.equal(agent.calls.length, callsBeforeInvalid)

  const bothSave = await api(base, '/settings', {
    method: 'POST',
    body: { notify: { enabled: true }, agent: { speed_limit_enabled: true } },
  })
  assert.equal(bothSave.status, 400)
  assert.equal(agent.calls.length, callsBeforeInvalid, 'a mixed notify+agent save must not call SSH')
  const neitherSave = await api(base, '/settings', { method: 'POST', body: {} })
  assert.equal(neitherSave.status, 400)
  assert.equal(agent.calls.length, callsBeforeInvalid)
})

test('POST /settings agent branch requires a configured host', async (t) => {
  const { agent, base } = await setup(t, { config: { host: '' } })
  const res = await api(base, '/settings', {
    method: 'POST',
    body: { agent: { default_download_limit_mbps: 20 } },
  })
  assert.equal(res.status, 409)
  assert.equal(res.data.code, 'host-not-configured')
  assert.equal(agent.calls.length, 0)
})

test('summary global quota follows the host decimal traffic quota', async (t) => {
  const { agent, base } = await setup(t)
  agent.summary.vnstat = { interface: 'eth0', month_tx_bytes: 500 * 1e9 }
  agent.summary.global = { budget_bytes: 1800 * GIB, budget_gb: 1800, used_bytes: 0, status: 'ok', enforce: true }
  agent.summary.settings.global_budget_gb = 1800

  const before = await api(base, '/summary')
  assert.equal(before.status, 200)
  assert.equal(before.data.global.budget_gb, 2000)
  assert.equal(before.data.global.budget_bytes, 2000 * 1e9)
  assert.equal(before.data.global.used_bytes, 500 * 1e9)
  assert.equal(before.data.global.percent, 25)
  assert.equal(before.data.global.enforce, false)

  const list = await api(base, '/hosts')
  const host = list.data.hosts[0]
  const updated = await api(base, '/hosts/update', {
    method: 'POST',
    body: {
      name: host.name, label: host.label, host: host.host, port: host.port, user: host.user,
      authType: host.authType, keyPath: host.keyPath, agentPath: host.agentPath,
      trafficQuotaGB: 1000,
    },
  })
  assert.equal(updated.status, 200)
  const after = await api(base, '/summary')
  assert.equal(after.status, 200)
  assert.equal(after.data.global.budget_gb, 1000)
  assert.equal(after.data.global.budget_bytes, 1000 * 1e9)
  assert.equal(after.data.global.used_bytes, 500 * 1e9)
  assert.equal(after.data.global.percent, 50)
})

test('events route reports overflow and returns only the requested number of events', async (t) => {
  const { agent, base } = await setup(t)
  agent.events = Array.from({ length: 101 }, (_, i) => ({
    id: 101 - i,
    ts: '2026-12-31T03:16:31+00:00',
    kind: 'quota',
    name: 'alice',
    detail: `detail-${i}`,
  }))
  const more = await api(base, '/events?limit=100')
  assert.equal(more.status, 200)
  assert.equal(more.data.events.length, 100)
  assert.equal(more.data.has_more, true)
  assert.equal(agent.calls.at(-1).args[1], '101')

  agent.events = agent.events.slice(0, 100)
  const exact = await api(base, '/events?limit=100')
  assert.equal(exact.status, 200)
  assert.equal(exact.data.events.length, 100)
  assert.equal(exact.data.has_more, false)
})

test('notify test uses current target, reports sent/queued/failed/skipped, and never blocks on SSH', async (t) => {
  const failingAgent = new FakeAgent()
  failingAgent.getSummary = async () => { throw new AgentError('ssh-timeout', 'SSH 超时') }
  failingAgent.peekSummary = () => null
  const { dshIm, base, dataDir } = await setup(t, { agent: failingAgent })

  const noTarget = await api(base, '/notify/test', { method: 'POST' })
  assert.equal(noTarget.status, 400)
  assert.equal(noTarget.data.code, 'target-missing')

  const save = await api(base, '/settings', {
    method: 'POST',
    body: { notify: { botId: 'bot-1', targetId: 'target-1', format: 'markdown' } },
  })
  assert.equal(save.status, 200)

  const sent = await api(base, '/notify/test', { method: 'POST' })
  assert.equal(sent.status, 200)
  assert.equal(sent.data.ok, true)
  assert.equal(sent.data.delivery.status, 'sent')
  assert.equal(dshIm.calls.length, 1)
  assert.equal(dshIm.calls[0].botId, 'bot-1')
  assert.equal(dshIm.calls[0].targetId, 'target-1')
  assert.equal(dshIm.calls[0].options.format, 'markdown')
  assert.match(dshIm.calls[0].text, /VPS 面板测试通知/)
  assert.doesNotMatch(dshIm.calls[0].text, /vless:\/\/|hysteria2:\/\/|SECRET/)
  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\tnotify-test\tsent\n/)

  dshIm.result = { queued: true, reason: '会话已过期，等待重新打开' }
  const queued = await api(base, '/notify/test', { method: 'POST' })
  assert.equal(queued.status, 200)
  assert.equal(queued.data.ok, true)
  assert.equal(queued.data.delivery.status, 'queued')
  assert.equal(queued.data.delivery.reason, '会话已过期，等待重新打开')

  dshIm.result = { sent: false, reason: 'network down' }
  const failed = await api(base, '/notify/test', { method: 'POST' })
  assert.equal(failed.status, 200)
  assert.equal(failed.data.ok, false)
  assert.equal(failed.data.delivery.status, 'failed')
  assert.equal(failed.data.delivery.reason, 'network down')

  dshIm.result = new Error('boom')
  const thrown = await api(base, '/notify/test', { method: 'POST' })
  assert.equal(thrown.data.ok, false)
  assert.equal(thrown.data.delivery.status, 'failed')
})

test('targets route handles DSH-IM unavailable and partial list failures', async (t) => {
  const { dshIm, base } = await setup(t)
  dshIm.failBot = 'bot-2'
  const partial = await api(base, '/targets')
  assert.equal(partial.status, 200)
  assert.equal(partial.data.available, true)
  assert.equal(partial.data.targets.length, 2)
  assert.match(partial.data.error, /bot-2/)

  const none = await setup(t, { dshIm: null })
  const unavailable = await api(none.base, '/targets')
  assert.equal(unavailable.data.available, false)
  assert.deepEqual(unavailable.data.targets, [])
  const save = await api(none.base, '/settings', {
    method: 'POST',
    body: { notify: { botId: 'bot-1', targetId: 'target-1' } },
  })
  assert.equal(save.status, 200)
  const test = await api(none.base, '/notify/test', { method: 'POST' })
  assert.equal(test.status, 200)
  assert.equal(test.data.ok, false)
  assert.equal(test.data.delivery.status, 'skipped')
  assert.match(test.data.delivery.reason, /DSH-IM/)
})

test('notification loop sends thresholds once, retries failures, and persists state', async (t) => {
  const { agent, dshIm, dataDir, app } = await setup(t, {
    config: { notify: { botId: 'bot-1', targetId: 'target-1' } },
  })

  const r1 = await app.checkNotifications()
  assert.equal(r1.ok, true)
  assert.equal(r1.status, 'sent')
  assert.equal(r1.alerts, 1)
  assert.equal(dshIm.calls.length, 1)
  assert.match(dshIm.calls[0].text, /alice 配额达到 80%/)
  assert.doesNotMatch(dshIm.calls[0].text, /SECRET|vless:\/\/|hysteria2:\/\//)
  const state1 = JSON.parse(await readFile(hostNotifyStatePath(dataDir), 'utf8'))
  assert.equal(state1.users.alice.level, 80)
  assert.equal(state1.users.alice.period, '2026-12')
  assert.equal((await stat(hostNotifyStatePath(dataDir))).mode & 0o777, 0o600)

  const r2 = await app.checkNotifications()
  assert.equal(r2.status, 'noop')
  assert.equal(dshIm.calls.length, 1)

  // alice reaches 100%; only the escalated threshold is sent.
  const alice = agent.summary.users.find((u) => u.name === 'alice')
  alice.uplink_bytes = 50.2 * GIB
  alice.downlink_bytes = 50.3 * GIB
  agent._recompute()
  const r3 = await app.checkNotifications()
  assert.equal(r3.status, 'sent')
  assert.equal(r3.alerts, 1)
  assert.equal(dshIm.calls.length, 2)
  assert.match(dshIm.calls[1].text, /alice 已用满配额/)
  const state3 = JSON.parse(await readFile(hostNotifyStatePath(dataDir), 'utf8'))
  assert.equal(state3.users.alice.level, 100)

  // A failed send must not mark the new bob alert as delivered.
  agent.summary.users.push(makeUser('bob', 85, 100))
  agent._recompute()
  dshIm.result = { sent: false, reason: 'IM offline' }
  const failed = await app.checkNotifications()
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.alerts, 1)
  let state4 = JSON.parse(await readFile(hostNotifyStatePath(dataDir), 'utf8'))
  assert.equal(state4.users.bob, undefined)
  assert.equal(state4.users.alice.level, 100)

  dshIm.result = { sent: true }
  const retried = await app.checkNotifications()
  assert.equal(retried.status, 'sent')
  assert.equal(retried.alerts, 1)
  state4 = JSON.parse(await readFile(hostNotifyStatePath(dataDir), 'utf8'))
  assert.equal(state4.users.bob.level, 80)

  // A new app instance reads the persisted state and does not repeat bob.
  const callsBefore = dshIm.calls.length
  const app2 = await createApp({
    config: { host: 'vps.test', refreshSeconds: 60, notify: { botId: 'bot-1', targetId: 'target-1' } },
    agent,
    dataDir,
    getDshIm: () => dshIm,
  })
  const again = await app2.checkNotifications()
  assert.equal(again.status, 'noop')
  assert.equal(dshIm.calls.length, callsBefore)
})

test('reset, delete, and re-create clear per-user notification state', async (t) => {
  const { agent, dshIm, dataDir, app, base } = await setup(t, {
    config: { notify: { botId: 'bot-1', targetId: 'target-1' } },
  })
  const statePath = hostNotifyStatePath(dataDir)

  const first = await app.checkNotifications()
  assert.equal(first.status, 'sent')
  assert.equal(first.alerts, 1)
  let state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice.level, 80)

  // Reset clears the stored level for alice, so crossing 80% again notifies in
  // the same period even before a background check sees the 0% usage.
  const reset = await api(base, '/users/alice/reset', { method: 'POST', body: {} })
  assert.equal(reset.status, 200)
  state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice, undefined)
  const alice = agent.summary.users.find((u) => u.name === 'alice')
  alice.uplink_bytes = 42.5 * GIB
  alice.downlink_bytes = 42.5 * GIB
  agent._recompute()
  const afterReset = await app.checkNotifications()
  assert.equal(afterReset.status, 'sent')
  assert.equal(afterReset.alerts, 1)
  assert.match(dshIm.calls.at(-1).text, /alice 配额达到 80%/)

  // Deleting and re-creating the same username also drops stale state.
  const del = await api(base, '/users/alice', { method: 'DELETE' })
  assert.equal(del.status, 200)
  state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice, undefined)
  const add = await api(base, '/users', {
    method: 'POST',
    body: { name: 'alice', quota_gb: 100, protocols: ['vless', 'hy2'] },
  })
  assert.equal(add.status, 200)
  state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice, undefined)
  const alice2 = agent.summary.users.find((u) => u.name === 'alice')
  alice2.uplink_bytes = 42.5 * GIB
  alice2.downlink_bytes = 42.5 * GIB
  agent._recompute()
  const afterRecreate = await app.checkNotifications()
  assert.equal(afterRecreate.status, 'sent')
  assert.equal(afterRecreate.alerts, 1)
  state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice.level, 80)
})

test('a reset during an in-flight notification send is not overwritten by the stale check', async (t) => {
  const { app, dshIm, agent, dataDir, base } = await setup(t, {
    config: { notify: { botId: 'bot-1', targetId: 'target-1' } },
  })
  const statePath = hostNotifyStatePath(dataDir)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  dshIm.send = async (botId, targetId, text, options) => {
    dshIm.calls.push({ botId, targetId, text, options })
    await gate
    return { sent: true }
  }

  const pending = app.checkNotifications()
  while (dshIm.calls.length === 0) await new Promise((r) => setTimeout(r, 1))
  const reset = await api(base, '/users/alice/reset', { method: 'POST', body: {} })
  assert.equal(reset.status, 200)
  release()
  const result = await pending
  assert.equal(result.status, 'sent')

  let state = { users: {} }
  try { state = JSON.parse(await readFile(statePath, 'utf8')) } catch { /* no state file is also valid */ }
  assert.equal(state.users.alice, undefined, 'the stale check must not restore cleared state')

  // alice crosses 80% again without an intervening check; the next check alerts.
  const alice = agent.summary.users.find((u) => u.name === 'alice')
  alice.uplink_bytes = 42.5 * GIB
  alice.downlink_bytes = 42.5 * GIB
  agent._recompute()
  const next = await app.checkNotifications()
  assert.equal(next.status, 'sent')
  assert.equal(next.alerts, 1)
  state = JSON.parse(await readFile(statePath, 'utf8'))
  assert.equal(state.users.alice.level, 80)
})

test('notification loop skips SSH when notifications are disabled or unconfigured', async (t) => {
  const { agent, app } = await setup(t)
  const before = agent.calls.length
  const r = await app.checkNotifications()
  assert.equal(r.status, 'skipped')
  assert.equal(agent.calls.length, before, 'must not touch SSH without a target')
})

test('hosts API starts empty, tests and saves a host, updates and removes it', async (t) => {
  const { agent, dataDir, base } = await setup(t, { config: { host: '' } })
  const before = await api(base, '/hosts')
  assert.equal(before.status, 200)
  assert.deepEqual(before.data.hosts, [])
  assert.equal(before.data.credentials_available, false)
  assert.equal(before.data.defaults.agentPath, '/usr/local/bin/vpn-agent')

  const sum = await api(base, '/summary')
  assert.equal(sum.status, 409)
  assert.equal(sum.data.code, 'host-not-configured')
  const settings = await api(base, '/settings')
  assert.equal(settings.data.host, '')
  assert.equal(settings.data.host_configured, false)

  const testOnly = await api(base, '/hosts/test', {
    method: 'POST',
    body: { host: 'vps.example', port: 2222, user: 'admin', authType: 'keyPath', keyPath: '~/.ssh/k', agentPath: '/opt/vpn-agent' },
  })
  assert.equal(testOnly.status, 200)
  assert.equal(testOnly.data.ok, true)
  assert.equal(testOnly.data.detail.period, '2026-12')
  assert.equal(testOnly.data.detail.services_active, 3)
  assert.equal(agent.calls.filter((c) => c.command === 'test-connection').length, 1)
  assert.equal(agent.calls.filter((c) => c.command === 'summary').length, 0)
  assert.equal(existsSync(join(dataDir, 'hosts.json')), false)

  const saved = await api(base, '/hosts/add', {
    method: 'POST',
    body: { name: 'vps-one', label: 'My VPS', host: 'vps.example', port: 2222, user: 'admin', authType: 'keyPath', keyPath: '~/.ssh/k', agentPath: '/opt/vpn-agent' },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.added, 'vps-one')
  assert.equal(saved.data.host.label, 'My VPS')
  assert.equal(saved.data.host.status, 'ok')
  assert.equal(saved.data.host.keyPath, '~/.ssh/k')
  assert.equal(saved.data.hosts.length, 1)
  assert.equal(agent.connection.host, 'vps.example')
  assert.equal(agent.connection.port, 2222)
  assert.equal(agent.connection.user, 'admin')
  assert.equal(agent.connection.keyPath, '~/.ssh/k')
  assert.equal(agent.connection.agentPath, '/opt/vpn-agent')

  const raw = JSON.parse(await readFile(join(dataDir, 'hosts.json'), 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.hosts.length, 1)
  assert.equal(raw.hosts[0].name, 'vps-one')
  assert.equal(raw.hosts[0].host, 'vps.example')
  assert.equal((await stat(join(dataDir, 'hosts.json'))).mode & 0o777, 0o600)
  const after = await api(base, '/hosts')
  assert.equal(after.data.hosts.length, 1)
  assert.equal(after.data.hosts[0].host, 'vps.example')
  const sum2 = await api(base, '/summary?host=vps-one')
  assert.equal(sum2.status, 200)
  assert.equal(sum2.data.host_name, 'vps-one')
  assert.equal(sum2.data.hosts.length, 1)

  const updated = await api(base, '/hosts/update', {
    method: 'POST',
    body: { name: 'vps-one', label: 'Renamed', host: 'vps2.example', port: 22, user: 'root', authType: 'keyPath', keyPath: '~/.ssh/k2', agentPath: '/opt/vpn-agent' },
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.host.label, 'Renamed')
  assert.equal(updated.data.host.host, 'vps2.example')
  assert.equal(agent.connection.host, 'vps2.example')
  assert.equal(agent.connection.keyPath, '~/.ssh/k2')

  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\thost-add\tvps-one vps.example\n/)
  assert.match(audit, /\thost-update\tvps-one vps2.example\n/)

  const removed = await api(base, '/hosts/remove', { method: 'POST', body: { name: 'vps-one' } })
  assert.equal(removed.status, 200)
  assert.equal(removed.data.removed, 'vps-one')
  assert.deepEqual(removed.data.hosts, [])
  const raw2 = JSON.parse(await readFile(join(dataDir, 'hosts.json'), 'utf8'))
  assert.deepEqual(raw2.hosts, [])
  const afterRemove = await api(base, '/summary?host=vps-one')
  assert.equal(afterRemove.status, 404)
  assert.equal(afterRemove.data.code, 'host-not-found')
  assert.match(audit + await readFile(join(dataDir, 'audit.log'), 'utf8'), /\thost-remove\tvps-one vps2.example\n/)
})

test('host form validates input and does not save when the connection test fails', async (t) => {
  const { agent, dataDir, base } = await setup(t, { config: { host: '' } })
  const bad = await api(base, '/hosts/test', {
    method: 'POST',
    body: { host: '', port: 22, user: 'root', authType: 'keyPath' },
  })
  assert.equal(bad.status, 400)
  const badPort = await api(base, '/hosts/add', {
    method: 'POST',
    body: { name: 'bad-port', host: 'vps.example', port: 0, user: 'root', authType: 'keyPath' },
  })
  assert.equal(badPort.status, 400)
  const badName = await api(base, '/hosts/add', {
    method: 'POST',
    body: { name: 'bad/name', host: 'vps.example', port: 22, user: 'root', authType: 'keyPath' },
  })
  assert.equal(badName.status, 400)

  agent.testError = new AgentError('ssh-failed', 'SSH 连接 VPS 失败：Permission denied (publickey).')
  const failed = await api(base, '/hosts/add', {
    method: 'POST',
    body: { name: 'vps-fail', host: 'vps.example', port: 22, user: 'root', authType: 'keyPath', agentPath: '/usr/local/bin/vpn-agent' },
  })
  assert.equal(failed.status, 502)
  assert.match(failed.data.error, /Permission denied/)
  assert.equal(existsSync(join(dataDir, 'hosts.json')), false)
  const hostGet = await api(base, '/hosts')
  assert.deepEqual(hostGet.data.hosts, [])
})

test('pasted private key is stored only in DSH credentials and switching auth deletes it', async (t) => {
  let key
  try {
    key = await makeTestPrivateKey()
  } catch (e) {
    t.skip(`ssh-keygen unavailable: ${e.message}`)
    return
  }
  const credentials = fakeCredentials()
  const { agent, dataDir, base } = await setup(t, { config: { host: '' }, credentials })
  const body = {
    name: 'keyed',
    host: 'vps.example',
    port: 2222,
    user: 'root',
    authType: 'credential',
    privateKey: key,
    agentPath: '/usr/local/bin/vpn-agent',
  }

  const tested = await api(base, '/hosts/test', { method: 'POST', body })
  assert.equal(tested.status, 200)
  assert.match(tested.data.key_meta.fingerprint, /^SHA256:/)
  assert.equal(credentials.records.size, 0, 'test must not persist the key')
  assert.equal(agent.calls.filter((c) => c.command === 'test-connection').at(-1).connection.hasKeyMaterial, true)

  const saved = await api(base, '/hosts/add', { method: 'POST', body })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.host.authType, 'credential')
  assert.equal(saved.data.host.privateKey, undefined)
  assert.equal(saved.data.host.credentialKey, undefined)
  assert.equal(saved.data.host.keyMeta.fingerprint, tested.data.key_meta.fingerprint)
  assert.equal(credentials.records.size, 1)
  const credentialKey = [...credentials.records.keys()][0]
  assert.match(credentialKey, /^dsh-vps-panel\/h-[a-z0-9]+$/)
  assert.equal(credentials.records.get(credentialKey).payload.privateKey, key.trim())
  const hostsText = await readFile(join(dataDir, 'hosts.json'), 'utf8')
  assert.equal(hostsText.includes('PRIVATE KEY'), false)
  const rawHosts = JSON.parse(hostsText)
  assert.equal(rawHosts.hosts[0].credentialKey, credentialKey)
  assert.equal(rawHosts.hosts[0].keyMeta.fingerprint, tested.data.key_meta.fingerprint)
  const hostsResponse = await api(base, '/hosts')
  assert.equal(JSON.stringify(hostsResponse.data).includes('PRIVATE KEY'), false)
  assert.equal(JSON.stringify(hostsResponse.data).includes(credentialKey), false)
  assert.equal(agent.connection.keyPath, '')
  assert.equal(agent.connection.keyMaterial, key.trim())

  const edited = await api(base, '/hosts/update', {
    method: 'POST',
    body: { name: 'keyed', label: 'Moved', host: 'vps2.example', port: 2222, user: 'root', authType: 'credential', agentPath: '/usr/local/bin/vpn-agent' },
  })
  assert.equal(edited.status, 200)
  assert.equal(edited.data.host.host, 'vps2.example')
  assert.equal(agent.connection.host, 'vps2.example')
  assert.equal(agent.calls.filter((c) => c.command === 'test-connection').at(-1).connection.hasKeyMaterial, true)
  assert.equal(credentials.records.size, 1)

  const switched = await api(base, '/hosts/update', {
    method: 'POST',
    body: { name: 'keyed', host: 'vps2.example', port: 2222, user: 'root', authType: 'keyPath', keyPath: '~/.ssh/k', agentPath: '/usr/local/bin/vpn-agent' },
  })
  assert.equal(switched.status, 200)
  assert.equal(credentials.records.size, 0)
  assert.equal(agent.connection.keyMaterial, '')
  assert.equal(agent.connection.keyPath, '~/.ssh/k')
  const rawAfter = JSON.parse(await readFile(join(dataDir, 'hosts.json'), 'utf8'))
  assert.equal(rawAfter.hosts[0].credentialKey, undefined)
  assert.equal(rawAfter.hosts[0].keyMeta, undefined)
})

test('paste-key save fails clearly when DSH credentials are unavailable', async (t) => {
  let key
  try {
    key = await makeTestPrivateKey()
  } catch (e) {
    t.skip(`ssh-keygen unavailable: ${e.message}`)
    return
  }
  const { dataDir, base } = await setup(t, { config: { host: '' }, credentials: null })
  const res = await api(base, '/hosts/add', {
    method: 'POST',
    body: { name: 'keyed', host: 'vps.example', port: 22, user: 'root', authType: 'credential', privateKey: key },
  })
  assert.equal(res.status, 503)
  assert.equal(res.data.code, 'credentials-unavailable')
  assert.equal(existsSync(join(dataDir, 'hosts.json')), false)
})

test('multiple hosts keep independent summaries, settings, notifications and removal', async (t) => {
  const summaryFor = (prefix, usedGB) => {
    const s = baseSummary()
    s.users = [
      makeUser('owner', 0, 0, { role: 'owner', protocols: { vless: true, hysteria2: true, anytls: true } }),
      makeUser(`${prefix}-only`, usedGB, 100),
    ]
    return s
  }
  const agentsByAddress = new Map()
  const createdAgents = []
  const createAgent = (conn) => {
    const addr = conn.host || ''
    const summary = addr === 'alpha.test' ? summaryFor('alpha', 85)
      : addr === 'beta.test' ? summaryFor('beta', 85)
        : baseSummary()
    const a = new FakeAgent(summary)
    if (addr) agentsByAddress.set(addr, a)
    createdAgents.push(a)
    return a
  }
  const { app, dshIm, dataDir, base } = await setup(t, { config: { host: '' }, createAgent })
  const addBody = (name, label, host) => ({
    name, label, host, port: 22, user: 'root', authType: 'keyPath', keyPath: '', agentPath: '/usr/local/bin/vpn-agent',
  })
  const addA = await api(base, '/hosts/add', { method: 'POST', body: addBody('alpha', 'Alpha VPS', 'alpha.test') })
  assert.equal(addA.status, 200)
  const addB = await api(base, '/hosts/add', { method: 'POST', body: addBody('beta', 'Beta VPS', 'beta.test') })
  assert.equal(addB.status, 200)
  const list = await api(base, '/hosts')
  assert.deepEqual(list.data.hosts.map((h) => h.name), ['alpha', 'beta'])
  assert.equal(list.data.hosts[0].status, 'ok')

  const alphaSummary = await api(base, '/summary?host=alpha')
  assert.equal(alphaSummary.status, 200)
  assert.deepEqual(alphaSummary.data.users.map((u) => u.name), ['owner', 'alpha-only'])
  assert.equal(alphaSummary.data.host_name, 'alpha')
  assert.equal(alphaSummary.data.hosts.length, 2)
  const betaSummary = await api(base, '/summary?host=beta')
  assert.equal(betaSummary.status, 200)
  assert.deepEqual(betaSummary.data.users.map((u) => u.name), ['owner', 'beta-only'])
  assert.equal(betaSummary.data.host_name, 'beta')
  const missing = await api(base, '/summary?host=missing')
  assert.equal(missing.status, 404)
  assert.equal(missing.data.code, 'host-not-found')

  const alphaAgent = agentsByAddress.get('alpha.test')
  const betaAgent = agentsByAddress.get('beta.test')
  const agentEdit = await api(base, '/settings?host=alpha', {
    method: 'POST',
    body: { agent: { default_quota_gb: 50, max_quota_gb: 80 } },
  })
  assert.equal(agentEdit.status, 400)
  assert.match(agentEdit.data.error, /主机上配置/)
  assert.equal(alphaAgent.calls.filter((c) => c.command === 'set-settings').length, 0)
  assert.equal(betaAgent.calls.filter((c) => c.command === 'set-settings').length, 0)
  const alphaAfter = await api(base, '/summary?host=alpha')
  assert.equal(alphaAfter.data.settings.default_quota_gb, 100)
  const betaAfter = await api(base, '/summary?host=beta')
  assert.equal(betaAfter.data.settings.default_quota_gb, 100)

  const notifySave = await api(base, '/settings?host=beta', {
    method: 'POST',
    body: { notify: { enabled: true, botId: 'bot-1', targetId: 'target-1', user80: true, user100: true } },
  })
  assert.equal(notifySave.status, 200)
  const checked = await app.checkNotifications()
  assert.equal(checked.ok, true)
  assert.equal(Array.isArray(checked.results), true)
  assert.equal(checked.results.length, 2)
  assert.deepEqual(checked.results.map((r) => r.host).sort(), ['alpha', 'beta'])
  assert.equal(dshIm.calls.length, 2)
  const alphaState = JSON.parse(await readFile(hostNotifyStatePath(dataDir, 'alpha'), 'utf8'))
  const betaState = JSON.parse(await readFile(hostNotifyStatePath(dataDir, 'beta'), 'utf8'))
  assert.equal(alphaState.users['alpha-only'].level, 80)
  assert.equal(betaState.users['beta-only'].level, 80)

  const betaRemoved = await api(base, '/hosts/remove', { method: 'POST', body: { name: 'beta' } })
  assert.equal(betaRemoved.status, 200)
  assert.deepEqual(betaRemoved.data.hosts.map((h) => h.name), ['alpha'])
  assert.equal(existsSync(join(dataDir, 'hosts', 'beta')), false)
  assert.equal((await api(base, '/summary?host=beta')).status, 404)

  const alphaEdited = await api(base, '/hosts/update', {
    method: 'POST',
    body: { name: 'alpha', label: 'Alpha Renamed', host: 'alpha2.test', port: 2222, user: 'admin', authType: 'keyPath', keyPath: '~/.ssh/k', agentPath: '/opt/vpn-agent' },
  })
  assert.equal(alphaEdited.status, 200)
  assert.equal(alphaEdited.data.host.host, 'alpha2.test')
  assert.equal(alphaAgent.connection.host, 'alpha2.test')
  assert.equal(alphaAgent.connection.port, 2222)
  const audit = await readFile(join(dataDir, 'audit.log'), 'utf8')
  assert.match(audit, /\thost-add\talpha alpha.test\n/)
  assert.match(audit, /\thost-remove\tbeta beta.test\n/)
})

test('legacy host.json and notify-state.json migrate to hosts.json and per-host directory', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-migrate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'host.json'), JSON.stringify({
    version: 1,
    host: {
      label: 'Example 203.0.113.10',
      host: '203.0.113.10',
      port: 22,
      user: 'root',
      authType: 'keyPath',
      keyPath: '~/.ssh/k',
      agentPath: '/usr/local/bin/vpn-agent',
    },
  }))
  await writeFile(join(dir, 'notify-state.json'), JSON.stringify({
    version: 1,
    users: { alice: { period: '2026-12', level: 80, sent_at: '2026-12-31T00:00:00.000Z' } },
    global: null,
    daily: null,
    monthly: null,
  }))
  const agent = new FakeAgent()
  const app = await createApp({
    config: { host: '', refreshSeconds: 60 },
    agent,
    dataDir: dir,
    getDshIm: () => null,
  })
  const hostName = 'example-203.0.113.10'
  const hostsRaw = JSON.parse(await readFile(join(dir, 'hosts.json'), 'utf8'))
  assert.equal(hostsRaw.hosts.length, 1)
  assert.equal(hostsRaw.hosts[0].name, hostName)
  assert.equal(hostsRaw.hosts[0].label, 'Example 203.0.113.10')
  assert.equal(existsSync(join(dir, 'host.json')), false)
  assert.equal(existsSync(join(dir, 'notify-state.json')), false)
  const state = JSON.parse(await readFile(hostNotifyStatePath(dir, hostName), 'utf8'))
  assert.equal(state.users.alice.level, 80)

  const server = createServer((req, res) => { app.handle(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(() => resolve())))
  const base = `http://127.0.0.1:${server.address().port}${ROUTE_PREFIX}`
  const list = await api(base, '/hosts')
  assert.equal(list.status, 200)
  assert.equal(list.data.hosts.length, 1)
  assert.equal(list.data.hosts[0].name, hostName)
  const summary = await api(base, `/summary?host=${encodeURIComponent(hostName)}`)
  assert.equal(summary.status, 200)
  assert.equal(summary.data.host_name, hostName)
})

test('owner and general links include AnyTLS while regular user links omit it', async (t) => {
  const { base } = await setup(t)
  const owner = await api(base, '/users/owner/links')
  assert.equal(owner.status, 200)
  assert.match(owner.data.anytls, /^anytls:\/\//)
  assert.equal(owner.data.vless.startsWith('vless://'), true)
  assert.equal(owner.data.hysteria2.startsWith('hysteria2://'), true)
  const general = await api(base, '/users/general/links')
  assert.equal(general.status, 200)
  assert.match(general.data.anytls, /^anytls:\/\//)
  const alice = await api(base, '/users/alice/links')
  assert.equal(alice.status, 200)
  assert.equal(alice.data.anytls, null)
  const sum = await api(base, '/summary')
  assert.equal(sum.data.users.find((u) => u.name === 'owner').protocols.anytls, true)
  assert.equal(sum.data.users.find((u) => u.name === 'general').protocols.anytls, true)
  assert.equal(sum.data.users.find((u) => u.name === 'alice').protocols.anytls, false)
})

test('agent errors map to HTTP status codes without leaking raw output', async (t) => {
  const timeoutAgent = {
    async getSummary() { throw new AgentError('ssh-timeout', 'SSH 执行 vpn-agent summary 超时（20 秒）') },
    async run() { throw new AgentError('agent-bad-response', 'vpn-agent 返回了无法解析的 JSON') },
    async serialize(fn) { return fn() },
    invalidateSummary() {},
  }
  const { base } = await setup(t, { agent: timeoutAgent })
  const timeout = await api(base, '/summary')
  assert.equal(timeout.status, 504)
  assert.equal(timeout.data.code, 'ssh-timeout')
  const bad = await api(base, '/events')
  assert.equal(bad.status, 502)
  assert.equal(bad.data.code, 'agent-bad-response')
})
