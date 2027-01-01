/**
 * dsh-vps-panel Host half.
 *
 * Registers an authenticated /api/dsh-vps-panel prefix route and a background
 * quota-notification loop. All VPS access goes through vpn-agent over SSH.
 */

import { join } from 'node:path'
import { homedir } from 'node:os'
import z from '@deepseek-ai/schemastery'

import { DEFAULTS, DEFAULT_NOTIFY, resolveConfig } from './src/config.js'
import { AgentClient } from './src/ssh-agent.js'
import { createApp, ROUTE_PREFIX } from './src/app.js'

export const name = 'dsh-vps-panel'

export const inject = ['webServer']

export const Config = z.object({
  dataDir: z.string().default(''),
  host: z.string().default(DEFAULTS.host),
  port: z.number().default(DEFAULTS.port),
  user: z.string().default(DEFAULTS.user),
  keyPath: z.string().default(DEFAULTS.keyPath),
  agentPath: z.string().default(DEFAULTS.agentPath),
  refreshSeconds: z.number().default(DEFAULTS.refreshSeconds),
  defaultQuotaGB: z.number().default(DEFAULTS.defaultQuotaGB),
  maxQuotaGB: z.number().default(DEFAULTS.maxQuotaGB),
  globalBudgetGB: z.number().default(DEFAULTS.globalBudgetGB),
  globalEnforce: z.boolean().default(DEFAULTS.globalEnforce),
  ownerName: z.string().default(DEFAULTS.ownerName),
  generalName: z.string().default(DEFAULTS.generalName),
  notify: z.object({
    enabled: z.boolean().default(DEFAULT_NOTIFY.enabled),
    botId: z.string().default(DEFAULT_NOTIFY.botId),
    targetId: z.string().default(DEFAULT_NOTIFY.targetId),
    format: z.string().default(DEFAULT_NOTIFY.format),
    user80: z.boolean().default(DEFAULT_NOTIFY.user80),
    user100: z.boolean().default(DEFAULT_NOTIFY.user100),
    global80: z.boolean().default(DEFAULT_NOTIFY.global80),
    global100: z.boolean().default(DEFAULT_NOTIFY.global100),
    daily: z.boolean().default(DEFAULT_NOTIFY.daily),
    monthly: z.boolean().default(DEFAULT_NOTIFY.monthly),
  }),
})

/** Read a schemastery field that may be exposed as a live accessor. */
function readField(obj, key, fallback) {
  const value = obj?.[key]
  const raw = value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return raw === undefined || raw === null ? fallback : raw
}

function plainConfig(config) {
  const notifySrc = readField(config, 'notify', {}) || {}
  return {
    dataDir: readField(config, 'dataDir', ''),
    host: readField(config, 'host', DEFAULTS.host),
    port: readField(config, 'port', DEFAULTS.port),
    user: readField(config, 'user', DEFAULTS.user),
    keyPath: readField(config, 'keyPath', DEFAULTS.keyPath),
    agentPath: readField(config, 'agentPath', DEFAULTS.agentPath),
    refreshSeconds: readField(config, 'refreshSeconds', DEFAULTS.refreshSeconds),
    defaultQuotaGB: readField(config, 'defaultQuotaGB', DEFAULTS.defaultQuotaGB),
    maxQuotaGB: readField(config, 'maxQuotaGB', DEFAULTS.maxQuotaGB),
    globalBudgetGB: readField(config, 'globalBudgetGB', DEFAULTS.globalBudgetGB),
    globalEnforce: readField(config, 'globalEnforce', DEFAULTS.globalEnforce),
    ownerName: readField(config, 'ownerName', DEFAULTS.ownerName),
    generalName: readField(config, 'generalName', DEFAULTS.generalName),
    notify: {
      enabled: readField(notifySrc, 'enabled', DEFAULT_NOTIFY.enabled),
      botId: readField(notifySrc, 'botId', DEFAULT_NOTIFY.botId),
      targetId: readField(notifySrc, 'targetId', DEFAULT_NOTIFY.targetId),
      format: readField(notifySrc, 'format', DEFAULT_NOTIFY.format),
      user80: readField(notifySrc, 'user80', DEFAULT_NOTIFY.user80),
      user100: readField(notifySrc, 'user100', DEFAULT_NOTIFY.user100),
      global80: readField(notifySrc, 'global80', DEFAULT_NOTIFY.global80),
      global100: readField(notifySrc, 'global100', DEFAULT_NOTIFY.global100),
      daily: readField(notifySrc, 'daily', DEFAULT_NOTIFY.daily),
      monthly: readField(notifySrc, 'monthly', DEFAULT_NOTIFY.monthly),
    },
  }
}

export async function apply(ctx, config) {
  const input = plainConfig(config || {})
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dataDir = input.dataDir || join(dshHome, 'dsh-vps-panel')
  const effective = resolveConfig(input)

  // Cache shorter than the refresh loop so a background check sees fresh data.
  const summaryTtlMs = Math.min(15000, Math.max(3000, effective.refreshSeconds * 1000 - 1000))
  const createAgent = (connection) => new AgentClient({
    host: connection.host || '',
    port: connection.port || 22,
    user: connection.user || 'root',
    keyPath: connection.keyPath || '',
    keyMaterial: '',
    agentPath: connection.agentPath || effective.agentPath,
    readTimeoutMs: 20000,
    writeTimeoutMs: 45000,
    summaryTtlMs,
  })

  const app = await createApp({
    config: effective,
    createAgent,
    dataDir,
    getDshIm: () => {
      try {
        return ctx.get('dshIm') ?? null
      } catch {
        return null
      }
    },
    getCredentials: () => {
      try {
        return ctx.get('credentials') ?? null
      } catch {
        return null
      }
    },
  })

  function hasNativeRouteAuth() {
    try {
      return Boolean(ctx.get('connection:authentication'))
    } catch {
      return false
    }
  }

  function authorizeRequest(req, res) {
    // DSH 0.2.3+ enforces auth:'required' at the WebServer layer. DSH 0.2.1
    // and 0.2.2 ignore the route's auth field and have no
    // connection:authentication service, so enforce Connection's Host/Origin
    // and browser-cookie admission in the handler for those versions.
    if (hasNativeRouteAuth()) return true
    let connection = null
    try {
      connection = ctx.get('connection') ?? null
    } catch {
      connection = null
    }
    if (!connection || typeof connection.admit !== 'function') {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('authentication unavailable')
      return false
    }
    let admission
    try {
      admission = connection.admit(req)
    } catch {
      admission = { rejection: 503 }
    }
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      const status = Number(admission.rejection)
      const code = status === 401 || status === 403 || status === 503 ? status : 401
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(code === 401 ? 'unauthorized' : code === 403 ? 'forbidden' : 'authentication unavailable')
      return false
    }
    if (!admission || typeof admission !== 'object' || !admission.peer) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('unauthorized')
      return false
    }
    return true
  }

  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      // DSH 0.2.3+ enforces this at the WebServer layer; older hosts such as
      // 0.2.1-rc.1 ignore auth, so authorizeRequest() enforces the same
      // Connection Host/Origin + browser-cookie admission inside the handler.
      auth: 'required',
      handler: (req, res) => {
        if (!authorizeRequest(req, res)) return
        return app.handle(req, res)
      },
    }),
    'dsh-vps-panel: api',
  )

  ctx.effect(() => {
    let stopped = false
    let running = false
    const run = () => {
      if (stopped || running) return
      running = true
      Promise.resolve()
        .then(() => app.checkNotifications())
        .catch(() => undefined)
        .finally(() => { running = false })
    }
    const first = setTimeout(run, 5000)
    const timer = setInterval(run, effective.refreshSeconds * 1000)
    // Do not keep a test or short-lived host process alive just for this loop.
    if (typeof first.unref === 'function') first.unref()
    if (typeof timer.unref === 'function') timer.unref()
    return () => {
      stopped = true
      clearTimeout(first)
      clearInterval(timer)
    }
  }, 'dsh-vps-panel: notify loop')
}
