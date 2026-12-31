import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AgentError,
  buildRemoteCommand,
  extractJson,
  parseAgentEnvelope,
  validateUsername,
  normalizeProtocols,
  normalizeQuota,
  GENERAL_MAX_QUOTA_GB,
  normalizeLimit,
  normalizeSummary,
  normalizeEvents,
  normalizeLinks,
  shellQuote,
} from '../src/agent.js'
import { AgentClient, expandHome } from '../src/ssh-agent.js'
import { resolveConfig } from '../src/config.js'

const sampleSummary = {
  ok: true,
  period: '2026-12',
  host: '203.0.113.10',
  services: { xray: 'active', 'hysteria-server': 'active', 'anytls-server': 'active', weird: 42 },
  system: {
    mem_total: 1000, mem_available: 400,
    swap_total: 500, swap_free: 100,
    load: ['0.10', '0.20', '0.30'], uptime_seconds: 90,
  },
  total_bytes: 0,
  global: { budget_bytes: 1000, budget_gb: 1, used_bytes: 850, status: 'warn', enforce: false },
  settings: { default_quota_gb: 100, max_quota_gb: 100, global_budget_gb: 1800, global_enforce: false },
  users: [
    {
      name: 'owner', role: 'owner', enabled: true, blocked_reason: '',
      protocols: { vless: true, hysteria2: true },
      quota_bytes: 0, quota_gb: 0, uplink_bytes: 10, downlink_bytes: 20, used_bytes: 30,
      percent: null, online: 0,
    },
    {
      name: 'alice', role: 'user', enabled: true, blocked_reason: 'quota',
      protocols: { vless: true, hysteria2: false },
      quota_bytes: 1000, quota_gb: 1, uplink_bytes: 400, downlink_bytes: 500, used_bytes: 900,
      percent: 90, online: 2,
      online_vless: 1,
      online_hysteria2: 1,
      online_ips: [
        { protocol: 'vless', ip: '203.0.113.10', last_seen: 123, last_seen_at: '2026-12-31T03:16:31+00:00', secret: 'x' },
        { protocol: 'hysteria2', ip: '203.0.113.11', addr: '203.0.113.11:18509', connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 456, secret: 'x' },
        { protocol: 'anytls', ip: '203.0.113.12' },
      ],
      online_detail: {
        vless: {
          online: 1, available: true, secret: 'x',
          ips: [{ ip: '203.0.113.10', last_seen: 123, last_seen_at: '2026-12-31T03:16:31+00:00', secret: 'x' }],
        },
        hysteria2: {
          online: 1, available: true, complete: true, secret: 'x',
          instances: [{ ip: '203.0.113.11', addr: '203.0.113.11:18509', connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 456, secret: 'x' }],
        },
      },
    },
  ],
}

test('shellQuote and buildRemoteCommand quote every token', () => {
  assert.equal(shellQuote("a'b"), `'a'\\''b'`)
  assert.equal(
    buildRemoteCommand('/usr/local/bin/vpn-agent', 'links', ["a'b"]),
    `'/usr/local/bin/vpn-agent' 'links' 'a'\\''b'`,
  )
  assert.throws(() => buildRemoteCommand('/usr/local/bin/vpn-agent', 'tick', []), AgentError)
  assert.throws(() => buildRemoteCommand('/usr/local/bin/vpn-agent', 'links', ['a\nb']), AgentError)
})

test('extractJson accepts pure JSON and noisy output, rejects other text', () => {
  assert.deepEqual(extractJson('{"ok":true,"n":1}'), { ok: true, n: 1 })
  assert.deepEqual(extractJson('warning\n{"ok":true}\n'), { ok: true })
  assert.throws(() => extractJson(''), (e) => e instanceof AgentError && e.code === 'agent-bad-response')
  assert.throws(() => extractJson('[]'), (e) => e.code === 'agent-bad-response')
  assert.throws(() => extractJson('not json'), (e) => e.code === 'agent-bad-response')
})

test('parseAgentEnvelope turns ok=false into a domain error', () => {
  assert.deepEqual(parseAgentEnvelope('{"ok":true,"x":2}'), { ok: true, x: 2 })
  assert.throws(
    () => parseAgentEnvelope('{"ok":false,"error":"no such user: bob"}'),
    (e) => e instanceof AgentError && e.code === 'agent-error' && e.message === 'no such user: bob',
  )
  assert.throws(() => parseAgentEnvelope('{"x":1}'), (e) => e.code === 'agent-bad-response')
})

test('username validation enforces the contract pattern and reserved names', () => {
  for (const ok of ['alice', 'a1', 'ab', 'a_b-c', 'z'.repeat(32)]) {
    assert.equal(validateUsername(ok), ok)
  }
  for (const bad of ['a', 'AlicE', '1alice', '_alice', 'alice!', 'z'.repeat(33), 'ali ce', 7]) {
    assert.throws(() => validateUsername(bad), (e) => e.code === 'invalid-input')
  }
  assert.throws(() => validateUsername('owner', { allowProtected: false }), /保留用户/)
  assert.throws(() => validateUsername('general', { allowProtected: false }), /保留用户/)
  assert.throws(() => validateUsername('boss', {
    allowProtected: false, protectedNames: new Set(['boss']),
  }), /保留用户/)
  assert.equal(validateUsername('owner'), 'owner')
})

test('protocol normalization accepts all input shapes and rejects empty/unknown', () => {
  assert.deepEqual(normalizeProtocols(undefined), ['vless', 'hy2'])
  assert.deepEqual(normalizeProtocols({ vless: true, hysteria2: true }), ['vless', 'hy2'])
  assert.deepEqual(normalizeProtocols({ vless: false, hysteria2: true }), ['hy2'])
  assert.deepEqual(normalizeProtocols('hysteria2,VLESS'), ['vless', 'hy2'])
  assert.deepEqual(normalizeProtocols(['hy2']), ['hy2'])
  assert.throws(() => normalizeProtocols([]), /至少选择一个协议/)
  assert.throws(() => normalizeProtocols({ vless: false }), /至少选择一个协议/)
  assert.throws(() => normalizeProtocols(['socks']), /不支持的协议/)
})

test('quota validation guards the remote boundary', () => {
  assert.equal(normalizeQuota(10), 10)
  assert.equal(normalizeQuota(12.345), 12.35)
  assert.throws(() => normalizeQuota(0), /必须大于 0/)
  assert.equal(normalizeQuota(0, { allowZero: true }), 0)
  assert.throws(() => normalizeQuota(100.01), /不能超过 100/)
  assert.equal(normalizeQuota(1024, { maxGb: GENERAL_MAX_QUOTA_GB }), 1024)
  assert.throws(() => normalizeQuota(1024.01, { maxGb: GENERAL_MAX_QUOTA_GB }), /不能超过 1024/)
  for (const bad of ['10', '', true, false, null, undefined, [50], { n: 50 }, 'abc', NaN]) {
    assert.throws(() => normalizeQuota(bad), /必须是数字/, String(bad))
  }
  assert.equal(normalizeLimit('10'), 10)
  assert.equal(normalizeLimit('bad'), 100)
  assert.equal(normalizeLimit('999'), 500)
  assert.equal(normalizeLimit('0'), 1)
})

test('summary projection derives percentages and drops unknown data', () => {
  const s = normalizeSummary(sampleSummary)
  assert.equal(s.system.mem_used_pct, 60)
  assert.equal(s.system.swap_used_pct, 80)
  assert.deepEqual(s.system.load, [0.1, 0.2, 0.3])
  assert.equal(s.global.percent, 85)
  assert.equal(s.services.weird, undefined)
  assert.equal(s.users[1].percent, 90)
  assert.equal(s.users[0].percent, null)
  assert.equal(s.users[0].used_bytes, 30)
  assert.deepEqual(s.users[1].protocols, { vless: true, hysteria2: false, anytls: false })
  assert.equal(s.users[1].online, 2)
  assert.equal(s.users[1].online_vless, 1)
  assert.equal(s.users[1].online_hysteria2, 1)
  assert.equal(s.users[1].online_ips.length, 2)
  assert.deepEqual(s.users[1].online_ips[0], {
    protocol: 'vless', ip: '203.0.113.10', last_seen: 123, last_seen_at: '2026-12-31T03:16:31+00:00',
  })
  assert.deepEqual(s.users[1].online_ips[1], {
    protocol: 'hysteria2', ip: '203.0.113.11', addr: '203.0.113.11:18509',
    connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 456,
  })
  assert.deepEqual(s.users[1].online_detail, {
    vless: {
      online: 1,
      available: true,
      ips: [{ ip: '203.0.113.10', last_seen: 123, last_seen_at: '2026-12-31T03:16:31+00:00' }],
    },
    hysteria2: {
      online: 1,
      available: true,
      complete: true,
      instances: [{
        ip: '203.0.113.11', addr: '203.0.113.11:18509',
        connected_at: '2026-12-31T02:00:00+00:00', connected_at_ts: 456,
      }],
    },
  })
  assert.equal(s.users[0].online, 0)
  assert.equal(s.users[0].online_vless, null)
  assert.equal(s.users[0].online_hysteria2, null)
  assert.deepEqual(s.users[0].online_ips, [])
  assert.deepEqual(s.users[0].online_detail, {
    vless: { online: null, available: false, ips: [] },
    hysteria2: { online: null, available: false, complete: false, instances: [] },
  })
  assert.throws(() => normalizeSummary({ ok: true }), /summary 响应格式不正确/)
})

test('summary projection preserves online detail flags and derives missing totals', () => {
  const s = normalizeSummary({
    ok: true,
    period: '2026-12',
    users: [
      {
        name: 'bob', online: 3, online_vless: 2, online_hysteria2: 1,
        online_detail: {
          vless: { online: 2, available: false, ips: [] },
          hysteria2: { online: 1, available: true, complete: false, instances: [] },
        },
      },
      {
        name: 'carol',
        online_vless: 1, online_hysteria2: 2,
        online_detail: {
          vless: { online: 1, available: true, ips: [{ ip: '203.0.113.20', last_seen: 10 }] },
          hysteria2: { online: 2, available: true, complete: true, instances: [] },
        },
      },
    ],
  })
  assert.equal(s.users[0].online_detail.vless.available, false)
  assert.equal(s.users[0].online_detail.hysteria2.available, true)
  assert.equal(s.users[0].online_detail.hysteria2.complete, false)
  assert.equal(s.users[1].online, 3)
  assert.deepEqual(s.users[1].online_ips, [
    { protocol: 'vless', ip: '203.0.113.20', last_seen: 10, last_seen_at: '' },
  ])
})

test('summary projection extracts vnstat monthly outbound bytes', () => {
  const base = { ok: true, period: '2026-12', users: [] }
  assert.equal(normalizeSummary(base).outbound_month_bytes, null)
  assert.equal(normalizeSummary({ ...base, vnstat: { month_tx_bytes: 12345 } }).outbound_month_bytes, 12345)
  assert.equal(normalizeSummary({ ...base, vnstat: { month: { tx: 6789 } } }).outbound_month_bytes, 6789)
  assert.equal(normalizeSummary({ ...base, outbound_month_bytes: 999 }).outbound_month_bytes, 999)
  assert.equal(normalizeSummary({ ...base, vnstat: { month_tx_bytes: -1 } }).outbound_month_bytes, null)
})

test('summary projection supplies a valid current UTC period when the agent omits it', () => {
  for (const raw of [
    { ok: true, users: [] },
    { ok: true, users: [], period: '' },
    { ok: true, users: [], period: 'not-a-period' },
  ]) {
    const s = normalizeSummary(raw)
    assert.match(s.period, /^\d{4}-(0[1-9]|1[0-2])$/)
    const now = new Date()
    const expected = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
    assert.equal(s.period, expected)
  }
})

test('events and links projection keeps only known fields', () => {
  const events = normalizeEvents({
    ok: true,
    events: [
      { id: 3, ts: 't', kind: 'add', name: 'alice', detail: 'quota=100', secret: 'x' },
      { id: 2, ts: '', kind: '', name: '', detail: '' },
    ],
  }, 10)
  assert.equal(events.events.length, 1)
  assert.deepEqual(events.events[0], { id: 3, ts: 't', kind: 'add', name: 'alice', detail: 'quota=100' })

  const links = normalizeLinks({
    ok: true,
    name: 'alice',
    role: 'user',
    vless: 'vless://x',
    hysteria2: '',
    anytls: 'anytls://x',
    extra: 'drop-me',
  }, 'fallback')
  assert.deepEqual(links, {
    ok: true, name: 'alice', role: 'user', vless: 'vless://x', hysteria2: null, anytls: 'anytls://x',
  })
})

test('expandHome resolves ~ using the current home directory', () => {
  assert.equal(expandHome('~/.ssh/key'), `${process.env.HOME}/.ssh/key`)
  assert.equal(expandHome('/abs/key'), '/abs/key')
  assert.equal(expandHome(''), '')
})

function fakeExec(results) {
  const calls = []
  const fn = async (command, args, options) => {
    calls.push({ command, args, options })
    const next = results.shift()
    if (next instanceof Error) throw next
    return next ?? { stdout: '{"ok":true}', stderr: '' }
  }
  fn.calls = calls
  return fn
}

test('AgentClient builds execFile ssh arguments without a local shell', async () => {
  const exec = fakeExec([{ stdout: '{"ok":true,"period":"2026-12","users":[]}', stderr: '' }])
  const client = new AgentClient({
    host: 'vpn.example', port: 2222, user: 'admin', keyPath: '~/.ssh/k',
    agentPath: '/usr/local/bin/vpn-agent', execImpl: exec,
  })
  const raw = await client.run('events', ['--limit', '5'])
  assert.equal(raw.ok, true)
  const call = exec.calls[0]
  assert.equal(call.command, 'ssh')
  assert.equal(call.args[0], '-i')
  assert.equal(call.args[1], `${process.env.HOME}/.ssh/k`)
  assert.ok(call.args.includes('BatchMode=yes'))
  assert.ok(call.args.includes('ConnectTimeout=8'))
  assert.ok(call.args.includes('StrictHostKeyChecking=accept-new'))
  assert.ok(call.args.includes('admin@vpn.example'))
  assert.equal(call.args[call.args.length - 1], `'/usr/local/bin/vpn-agent' 'events' '--limit' '5'`)
  assert.ok(call.options.timeout >= 1000)
  assert.ok(call.options.maxBuffer >= 1024 * 1024)
})

test('AgentClient reports an unconfigured host and supports switching connections', async () => {
  const exec = fakeExec([{ stdout: '{"ok":true,"period":"2026-12","users":[]}', stderr: '' }])
  const client = new AgentClient({ host: '', keyPath: '', execImpl: exec })
  await assert.rejects(() => client.run('summary'), (e) => e.code === 'host-not-configured')
  assert.equal(exec.calls.length, 0)
  client.updateConnection({ host: 'vpn.example', port: 2200, user: 'admin', keyPath: '~/.ssh/k', agentPath: '/opt/vpn-agent' })
  await client.run('summary')
  assert.equal(exec.calls.length, 1)
  assert.ok(exec.calls[0].args.includes('admin@vpn.example'))
  assert.equal(exec.calls[0].args[exec.calls[0].args.length - 1], `'/opt/vpn-agent' 'summary'`)
})

test('AgentClient materializes pasted key material in a private temp file and removes it', async () => {
  const fs = await import('node:fs')
  const keyText = 'FAKE-PRIVATE-KEY-CONTENT\nSECOND-LINE\n'
  let seenPath = ''
  let seenMode = 0
  let seenContent = ''
  const exec = async (_cmd, args) => {
    const index = args.findIndex((x) => x === '-i')
    assert.ok(index >= 0)
    seenPath = args[index + 1]
    seenMode = fs.statSync(seenPath).mode & 0o777
    seenContent = fs.readFileSync(seenPath, 'utf8')
    return { stdout: '{"ok":true,"period":"2026-12","users":[]}', stderr: '' }
  }
  const client = new AgentClient({ host: 'h', keyPath: '', keyMaterial: keyText, execImpl: exec })
  await client.run('summary')
  assert.ok(seenPath.includes('dsh-vps-panel-key-'))
  assert.equal(seenMode, 0o600)
  assert.equal(seenContent, keyText)
  assert.equal(fs.existsSync(seenPath), false)
  assert.equal(fs.existsSync(seenPath.slice(0, seenPath.lastIndexOf('/'))), false)
})

test('AgentClient maps transport failures into actionable error codes', async () => {
  const make = (err) => new AgentClient({
    host: 'h', keyPath: '', execImpl: async () => { throw err },
  })
  await assert.rejects(() => make(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGKILL' })).run('summary'),
    (e) => e.code === 'ssh-timeout')
  await assert.rejects(() => make(Object.assign(new Error('ssh'), { code: 255, stderr: 'Permission denied (publickey).' })).run('summary'),
    (e) => e.code === 'ssh-failed' && /Permission denied/.test(e.message))
  await assert.rejects(() => make(Object.assign(new Error('missing'), { code: 'ENOENT' })).run('summary'),
    (e) => e.code === 'ssh-failed' && /ssh 命令/.test(e.message))
  await assert.rejects(() => make(Object.assign(new Error('exit 127'), { code: 127, stderr: 'vpn-agent: not found' })).run('summary'),
    (e) => e.code === 'agent-unavailable')
  await assert.rejects(
    () => make(Object.assign(new Error('exit 1'), { code: 1, stdout: '{"ok":false,"error":"no such user: bob"}', stderr: '' })).run('links', ['bob']),
    (e) => e.code === 'agent-error' && e.message === 'no such user: bob',
  )
  await assert.rejects(
    () => make(Object.assign(new Error('exit 1'), { code: 1, stdout: 'traceback?', stderr: 'boom' })).run('summary'),
    (e) => e.code === 'agent-failed' && /boom/.test(e.message),
  )
})

test('write commands use at least 30 seconds and summary cache dedupes calls', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  const timeouts = []
  const exec = async (_cmd, _args, options) => {
    calls += 1
    timeouts.push(options.timeout)
    await gate
    return { stdout: JSON.stringify({ ok: true, period: '2026-12', users: [] }), stderr: '' }
  }
  const client = new AgentClient({ host: 'h', keyPath: '', execImpl: exec, summaryTtlMs: 60000 })
  const p1 = client.getSummary()
  const p2 = client.getSummary()
  // Add a successful write to verify its own timeout stays >= 30s.
  const writePromise = client.run('set-settings', ['--global-budget-gb', '1000'])
  assert.equal(calls, 2)
  assert.ok(timeouts[0] < 30000, 'summary is a read command')
  assert.ok(timeouts[1] >= 30000, 'write commands need at least 30 seconds')
  release()
  const [a, b] = await Promise.all([p1, p2, writePromise])
  assert.equal(a.summary.period, '2026-12')
  assert.equal(b.cached, false)
  assert.equal(calls, 2)

  const peek = client.peekSummary()
  assert.equal(peek.summary.period, '2026-12')
  // Cached summary does not execute ssh again.
  const cached = await client.getSummary()
  assert.equal(cached.cached, true)
  assert.equal(calls, 2)

  client.invalidateSummary()
  assert.equal(client.peekSummary(), null)

  const summaryStdout = JSON.stringify({ ok: true, period: '2026-12', users: [] })
  const execFast = fakeExec([
    { stdout: summaryStdout, stderr: '' },
    { stdout: summaryStdout, stderr: '' },
  ])
  const c2 = new AgentClient({ host: 'h', keyPath: '', execImpl: execFast, summaryTtlMs: 60000 })
  await c2.getSummary()
  await c2.getSummary({ fresh: true })
  assert.equal(execFast.calls.length, 2)
})

test('AgentClient serialize orders writes and continues after a failure', async () => {
  const client = new AgentClient({ host: 'h', keyPath: '', execImpl: fakeExec([]) })
  const order = []
  const p1 = client.serialize(async () => {
    order.push('a-start')
    await new Promise((r) => setTimeout(r, 20))
    order.push('a-end')
  })
  const p2 = client.serialize(async () => {
    order.push('b-start')
    throw new Error('boom')
  })
  const p3 = client.serialize(async () => {
    order.push('c-start')
  })
  await p1
  await assert.rejects(p2, /boom/)
  await p3
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'c-start'])
})

test('summary cache returns cloned data', async () => {
  const exec = fakeExec([{ stdout: JSON.stringify(sampleSummary), stderr: '' }])
  const client = new AgentClient({ host: 'h', keyPath: '', execImpl: exec, summaryTtlMs: 60000 })
  const first = await client.getSummary()
  first.summary.users[0].name = 'mutated'
  const second = await client.getSummary()
  assert.equal(second.cached, true)
  assert.equal(second.summary.users[0].name, 'owner')
})

test('an invalidated in-flight summary cannot refill the cache with pre-write data', async () => {
  let calls = 0
  const releases = []
  const exec = async () => {
    const index = calls
    calls += 1
    await new Promise((resolve) => releases.push(resolve))
    return {
      stdout: JSON.stringify({ ok: true, period: index === 0 ? '2026-11' : '2026-12', users: [] }),
      stderr: '',
    }
  }
  const client = new AgentClient({ host: 'h', keyPath: '', execImpl: exec, summaryTtlMs: 60000 })
  const first = client.getSummary()
  assert.equal(calls, 1)
  client.invalidateSummary()
  const second = client.getSummary()
  assert.equal(calls, 2, 'a new request after invalidation must not join the old summary call')
  releases[0]()
  const oldResult = await first
  assert.equal(oldResult.summary.period, '2026-11')
  assert.equal(client.peekSummary(), null, 'the stale summary must not repopulate the cache')
  releases[1]()
  const newResult = await second
  assert.equal(newResult.summary.period, '2026-12')
  assert.equal(client.peekSummary().summary.period, '2026-12')
})

test('default global quota is 2T (2000 GB) and default user quota is 20 GB', () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.globalBudgetGB, 2000)
  assert.equal(cfg.defaultQuotaGB, 20)
  assert.equal(cfg.maxQuotaGB, 100)
})
