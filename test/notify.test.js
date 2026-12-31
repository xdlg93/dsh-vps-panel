import test from 'node:test'
import assert from 'node:assert/strict'

import {
  planNotifications,
  buildNotificationMessage,
  buildTestMessage,
  normalizeNotifyState,
  hasNotifyTarget,
  formatBytes,
  formatQuotaGb,
  formatPercent,
  localDay,
  emptyNotifyState,
} from '../src/notify.js'

const GIB = 1024 ** 3
const TIB = 1024 ** 4

function cfg(overrides = {}) {
  return {
    enabled: true,
    botId: 'bot-1',
    targetId: 'target-1',
    format: 'plain',
    user80: true,
    user100: true,
    global80: true,
    global100: true,
    daily: false,
    monthly: false,
    ...overrides,
  }
}

function makeUser(name, usedGB, quotaGB, extra = {}) {
  const quotaBytes = quotaGB === 0 ? 0 : Math.round(quotaGB * GIB)
  const usedBytes = Math.round(usedGB * GIB)
  return {
    name,
    role: extra.role || 'user',
    enabled: extra.enabled !== false,
    blocked_reason: extra.blocked_reason || '',
    protocols: { vless: true, hysteria2: true },
    quota_bytes: quotaBytes,
    quota_gb: quotaGB,
    uplink_bytes: Math.round(usedBytes / 2),
    downlink_bytes: usedBytes - Math.round(usedBytes / 2),
    used_bytes: usedBytes,
    percent: quotaBytes > 0 ? Math.round((usedBytes * 1000) / quotaBytes) / 10 : null,
    online: extra.online || 0,
  }
}

function makeSummary({
  period = '2026-12',
  users = [],
  budgetGB = 1800,
  enforce = false,
  services = { xray: 'active', 'hysteria-server': 'active', 'anytls-server': 'active' },
} = {}) {
  const total = users.reduce((sum, u) => sum + u.used_bytes, 0)
  const budgetBytes = Math.round(budgetGB * GIB)
  const pct = budgetBytes > 0 ? Math.round((total * 1000) / budgetBytes) / 10 : null
  const status = pct !== null && pct >= 100 ? 'over' : pct !== null && pct >= 80 ? 'warn' : 'ok'
  return {
    ok: true,
    period,
    host: '203.0.113.10',
    services,
    system: { mem_total: 1000, mem_available: 500, mem_used_pct: 50, load: [0.1, 0.2, 0.3], uptime_seconds: 100, swap_total: 0, swap_free: 0, swap_used_pct: null },
    total_bytes: total,
    global: {
      budget_bytes: budgetBytes,
      budget_gb: budgetGB,
      used_bytes: total,
      status,
      enforce,
      percent: pct,
    },
    settings: { default_quota_gb: 100, max_quota_gb: 100, global_budget_gb: budgetGB, global_enforce: enforce },
    users,
  }
}

const now = new Date(2026, 11, 20, 12, 0, 0)

test('formatBytes and formatPercent use binary units with short labels', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(-1), '—')
  assert.equal(formatBytes(NaN), '—')
  assert.equal(formatBytes(1024), '1 KB')
  assert.equal(formatBytes(12.3 * 1024 ** 2), '12.3 MB')
  assert.equal(formatBytes(GIB), '1 GB')
  assert.equal(formatBytes(1.5 * TIB), '1.5 TB')
  assert.equal(formatPercent(82.44), '82.4%')
  assert.equal(formatPercent(null), '—')
})

test('global quota is rendered in decimal T in alerts and digests', () => {
  assert.equal(formatQuotaGb(2000), '2T')
  assert.equal(formatQuotaGb(1500), '1.5T')
  assert.equal(formatQuotaGb(0), '—')

  const digestSummary = makeSummary({ period: '2026-12', users: [makeUser('alice', 10, 100)] })
  digestSummary.global.budget_bytes = 2000 * 1e9
  digestSummary.global.budget_gb = 2000
  digestSummary.global.used_bytes = 43.42 * GIB
  digestSummary.global.percent = 2.3
  digestSummary.global.enforce = false
  const digestPlan = planNotifications(
    digestSummary,
    cfg({ user80: false, user100: false, global80: false, global100: false, daily: false, monthly: true }),
    emptyNotifyState(),
    now,
  )
  const digestText = buildNotificationMessage(digestPlan, digestSummary, now)
  assert.match(digestText, /全局配额：2\.3%（43\.42 GB \/ 2T，仅告警）/)
  assert.doesNotMatch(digestText, /1\.82\s*TB/i)

  const alertSummary = makeSummary({ period: '2026-12', users: [makeUser('alice', 10, 100)] })
  alertSummary.global.budget_bytes = 2000 * 1e9
  alertSummary.global.budget_gb = 2000
  alertSummary.global.used_bytes = 1700 * 1e9
  alertSummary.global.percent = 85
  alertSummary.global.enforce = false
  const alertPlan = planNotifications(
    alertSummary,
    cfg({ user80: false, user100: false, global80: true, global100: false, daily: false, monthly: false }),
    emptyNotifyState(),
    now,
  )
  const alertText = buildNotificationMessage(alertPlan, alertSummary, now)
  assert.match(alertText, /全局配额达到 80%/)
  assert.match(alertText, /\/ 2T，仅告警/)
  assert.doesNotMatch(alertText, /1\.82\s*TB/i)
})

test('planNotifications emits 80% and 100% thresholds once per period', () => {
  const summary = makeSummary({
    budgetGB: 100,
    users: [
      makeUser('owner', 500, 0, { role: 'owner' }),
      makeUser('alice', 80, 100),
      makeUser('bob', 100, 100, { blocked_reason: 'quota' }),
      makeUser('general', 50, 100, { role: 'general' }),
    ],
  })
  const first = planNotifications(summary, cfg({ global80: false, global100: false }), emptyNotifyState(), now)
  assert.deepEqual(first.alerts.map((a) => [a.type, a.name, a.threshold]), [
    ['user', 'bob', 100],
    ['user', 'alice', 80],
  ])
  assert.equal(first.digests.daily, false)
  assert.equal(first.digests.monthly, false)
  const delivered = first.deliveredState
  assert.equal(delivered.users.bob.level, 100)
  assert.equal(delivered.users.alice.level, 80)
  assert.equal(delivered.users.owner, undefined)
  assert.equal(delivered.users.general, undefined)
  // Not yet delivered -> base state keeps old levels (none).
  assert.deepEqual(first.baseState.users, {})

  const second = planNotifications(summary, cfg({ global80: false, global100: false }), delivered, now)
  assert.equal(second.alerts.length, 0)
  assert.deepEqual(second.deliveredState.users, delivered.users)

  // alice only escalates to 100, bob is not repeated.
  const escalated = makeSummary({
    budgetGB: 100,
    users: [makeUser('alice', 102.3, 100), makeUser('bob', 100, 100)],
  })
  const third = planNotifications(escalated, cfg({ global80: false, global100: false }), delivered, now)
  assert.deepEqual(third.alerts.map((a) => [a.name, a.threshold]), [['alice', 100]])
  assert.equal(third.alerts[0].percent, 102.3)
  assert.equal(third.baseState.users.alice.level, 80)
  assert.equal(third.deliveredState.users.alice.level, 100)
  assert.equal(third.deliveredState.users.alice.sent_at, now.toISOString())
})

test('disabled thresholds and partial 80/100 configurations are respected', () => {
  const summary = makeSummary({
    budgetGB: 1000,
    users: [makeUser('alice', 85, 100)],
  })
  assert.equal(planNotifications(summary, cfg({ user80: false }), emptyNotifyState(), now).alerts.length, 0)
  const at100 = makeSummary({ budgetGB: 1000, users: [makeUser('alice', 101, 100)] })
  const only100 = planNotifications(at100, cfg({ user80: false, user100: true }), emptyNotifyState(), now)
  assert.deepEqual(only100.alerts.map((a) => a.threshold), [100])
  const only80 = planNotifications(at100, cfg({ user80: true, user100: false }), emptyNotifyState(), now)
  assert.deepEqual(only80.alerts.map((a) => a.threshold), [80])
  const none = planNotifications(at100, cfg({ user80: false, user100: false }), emptyNotifyState(), now)
  assert.equal(none.alerts.length, 0)
})

test('owner is never notified and recovery or period change allows a new alert', () => {
  const ownerHigh = makeSummary({ users: [makeUser('owner', 500, 0, { role: 'owner' })] })
  assert.equal(planNotifications(ownerHigh, cfg(), emptyNotifyState(), now).alerts.length, 0)

  const high = makeSummary({ budgetGB: 1000, users: [makeUser('alice', 85, 100)] })
  const first = planNotifications(high, cfg(), emptyNotifyState(), now)
  assert.equal(first.alerts.length, 1)

  const low = makeSummary({ budgetGB: 1000, users: [makeUser('alice', 50, 100)] })
  const recovered = planNotifications(low, cfg(), first.deliveredState, now)
  assert.equal(recovered.alerts.length, 0)
  assert.equal(recovered.deliveredState.users.alice, undefined)

  const again = planNotifications(high, cfg(), recovered.deliveredState, now)
  assert.equal(again.alerts.length, 1)

  const nextPeriod = makeSummary({ period: '2027-01', budgetGB: 1000, users: [makeUser('alice', 85, 100)] })
  const rolled = planNotifications(nextPeriod, cfg(), first.deliveredState, now)
  assert.equal(rolled.alerts.length, 1)
  assert.equal(rolled.deliveredState.users.alice.period, '2027-01')
})

test('a valid username such as constructor does not collide with Object.prototype', () => {
  const summary = makeSummary({ budgetGB: 1000, users: [makeUser('constructor', 85, 100)] })
  const first = planNotifications(summary, cfg(), emptyNotifyState(), now)
  assert.equal(first.alerts.length, 1)
  assert.equal(first.alerts[0].name, 'constructor')
  assert.equal(Object.hasOwn(first.deliveredState.users, 'constructor'), true)
  const second = planNotifications(summary, cfg(), first.deliveredState, now)
  assert.equal(second.alerts.length, 0)
})

test('global quota thresholds trigger at 80 and 100, and enforce text is rendered', () => {
  const at80 = makeSummary({ budgetGB: 100, users: [makeUser('a', 30, 100), makeUser('b', 30, 100), makeUser('c', 20, 100)] })
  const first = planNotifications(at80, cfg({ user80: false, user100: false }), emptyNotifyState(), now)
  assert.equal(first.alerts.length, 1)
  assert.equal(first.alerts[0].type, 'global')
  assert.equal(first.alerts[0].threshold, 80)
  assert.equal(first.alerts[0].percent, 80)
  assert.equal(first.deliveredState.global.level, 80)
  const second = planNotifications(at80, cfg({ user80: false, user100: false }), first.deliveredState, now)
  assert.equal(second.alerts.length, 0)

  const at100 = makeSummary({
    budgetGB: 100,
    enforce: true,
    users: [makeUser('a', 60, 100), makeUser('b', 41, 100)],
  })
  const over = planNotifications(at100, cfg({ user80: false, user100: false }), first.deliveredState, now)
  assert.equal(over.alerts.length, 1)
  assert.equal(over.alerts[0].threshold, 100)
  assert.equal(over.alerts[0].enforce, true)
  const text = buildNotificationMessage(over, at100, now)
  assert.match(text, /全局配额达到 100%/)
  assert.match(text, /硬限制已开启/)
  assert.match(text, /101%/)
  assert.doesNotMatch(text, /https?:\/\//)
})

test('global state clears when usage or budget drops below 80%', () => {
  const at80 = makeSummary({ budgetGB: 100, users: [makeUser('a', 80, 100)] })
  const first = planNotifications(at80, cfg({ user80: false, user100: false }), emptyNotifyState(), now)
  const low = makeSummary({ budgetGB: 100, users: [makeUser('a', 50, 100)] })
  const recovered = planNotifications(low, cfg({ user80: false, user100: false }), first.deliveredState, now)
  assert.equal(recovered.deliveredState.global, null)
  assert.equal(recovered.alerts.length, 0)
  const again = planNotifications(at80, cfg({ user80: false, user100: false }), recovered.deliveredState, now)
  assert.equal(again.alerts.length, 1)
})

test('digests fire once per local day and once per UTC month; failed delivery keeps markers', () => {
  const summary = makeSummary({ period: '2026-12', budgetGB: 1000, users: [makeUser('alice', 10, 100)] })
  const c = cfg({ user80: false, user100: false, global80: false, global100: false, daily: true, monthly: true })
  const first = planNotifications(summary, c, emptyNotifyState(), now)
  assert.deepEqual(first.digests, { daily: true, monthly: true })
  assert.equal(first.deliveredState.daily, localDay(now))
  assert.equal(first.deliveredState.monthly, '2026-12')
  assert.equal(first.baseState.daily, null)
  assert.equal(first.baseState.monthly, null)

  const again = planNotifications(summary, c, first.deliveredState, new Date(now.getTime() + 3600000))
  assert.deepEqual(again.digests, { daily: false, monthly: false })
  assert.equal(again.deliveredState.daily, localDay(now))
  assert.equal(again.deliveredState.monthly, '2026-12')

  const nextDay = new Date(2026, 11, 21, 0, 0, 1)
  const day2 = planNotifications(summary, c, first.deliveredState, nextDay)
  assert.deepEqual(day2.digests, { daily: true, monthly: false })
  assert.equal(day2.deliveredState.daily, localDay(nextDay))
  assert.equal(day2.deliveredState.monthly, '2026-12')
  // If delivery fails, the failed plan still exposes the old markers.
  assert.equal(day2.baseState.daily, localDay(now))

  const nextMonth = new Date(2027, 0, 1, 12, 0, 0)
  const monthSummary = makeSummary({ period: '2027-01', budgetGB: 1000, users: [makeUser('alice', 1, 100)] })
  const month2 = planNotifications(monthSummary, c, first.deliveredState, nextMonth)
  assert.deepEqual(month2.digests, { daily: true, monthly: true })
  assert.equal(month2.deliveredState.monthly, '2027-01')
})

test('digest-only and combined messages include the right sections without credentials', () => {
  const summary = makeSummary({
    budgetGB: 100,
    users: [makeUser('alice', 85, 100, { blocked_reason: 'quota' })],
  })
  const alertsOnly = planNotifications(summary, cfg({ global80: false, global100: false }), emptyNotifyState(), now)
  const alertText = buildNotificationMessage(alertsOnly, summary, now)
  assert.match(alertText, /🚨 VPS 配额提醒 · 203\.0\.113\.10 · 2026-12（UTC）/)
  assert.match(alertText, /alice 配额达到 80%/)
  assert.match(alertText, /已触发配额封禁/)

  const c = cfg({ user80: false, user100: false, global80: false, global100: false, daily: true })
  const digestOnly = planNotifications(summary, c, emptyNotifyState(), now)
  assert.equal(digestOnly.alerts.length, 0)
  const digestText = buildNotificationMessage(digestOnly, summary, now)
  assert.match(digestText, /每日用量简报/)
  assert.match(digestText, /当月累计/)
  assert.match(digestText, /服务：xray=active/)
  assert.match(digestText, /接近\/超过配额：alice 85%/)

  const combined = planNotifications(summary, cfg({ daily: true }), emptyNotifyState(), now)
  const bothText = buildNotificationMessage(combined, summary, now)
  assert.match(bothText, /配额提醒/)
  assert.match(bothText, /每日用量简报/)
  assert.doesNotMatch(bothText, /vless:\/\/|hysteria2:\/\/|password|uuid/i)
})

test('test message and notify target checks', () => {
  const summary = makeSummary({ budgetGB: 1000, users: [makeUser('alice', 10, 100)] })
  const text = buildTestMessage(summary, now)
  assert.match(text, /VPS 面板测试通知/)
  assert.match(text, /目标：203\.0\.113\.10/)
  assert.match(text, /当月累计：10 GB/)
  assert.doesNotMatch(text, /vless:\/\/|hysteria2:\/\//)
  assert.equal(hasNotifyTarget(cfg()), true)
  assert.equal(hasNotifyTarget(cfg({ enabled: false })), false)
  assert.equal(hasNotifyTarget(cfg({ botId: '' })), false)
  assert.equal(hasNotifyTarget(cfg({ targetId: '' })), false)
  assert.equal(hasNotifyTarget(cfg({ user80: false, user100: false, global80: false, global100: false, daily: false, monthly: false })), false)
})

test('normalizeNotifyState drops malformed entries and keeps valid ones', () => {
  const state = normalizeNotifyState({
    users: {
      alice: { period: '2026-12', level: 80, sent_at: 't' },
      badLevel: { period: '2026-12', level: 90, sent_at: 't' },
      badPeriod: { period: '', level: 100, sent_at: 't' },
      badObject: 'x',
    },
    global: { period: '2026-12', level: 100, sent_at: 't' },
    daily: '2026-12-20',
    monthly: '2026-12',
  })
  assert.deepEqual(Object.keys(state.users), ['alice'])
  assert.equal(state.global.level, 100)
  assert.equal(state.daily, '2026-12-20')
  assert.equal(state.monthly, '2026-12')
  assert.deepEqual(normalizeNotifyState(null), emptyNotifyState())
})
