// Smoke test: load the real Host plugin, register its prefix route through a
// fake host context, and exercise local-only endpoints over HTTP. No SSH call
// is made because these endpoints do not touch the VPS.
import { createServer } from 'node:http'
import { mkdtemp, rm, mkdir, symlink, readFile } from 'node:fs/promises'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HARNESS = process.env.DSH_HARNESS_ROOT || join(homedir(), 'DSH', 'deepseek-harness')
const schemasteryTarget = join(HARNESS, 'vendor', 'schemastery')

let createdNodeModules = false
let linkedSchemastery = false
if (existsSync(schemasteryTarget)) {
  const scopeDir = join(root, 'node_modules', '@deepseek-ai')
  const link = join(scopeDir, 'schemastery')
  if (!existsSync(link)) {
    createdNodeModules = !existsSync(join(root, 'node_modules'))
    await mkdir(scopeDir, { recursive: true })
    try {
      await symlink(schemasteryTarget, link, 'dir')
      linkedSchemastery = true
    } catch { /* another process may have created it */ }
  }
}

async function cleanupModules() {
  if (!linkedSchemastery) return
  try {
    const link = join(root, 'node_modules', '@deepseek-ai', 'schemastery')
    if (!createdNodeModules) {
      await rm(link, { recursive: true, force: true }).catch(() => {})
      return
    }
    if (readdirSync(join(root, 'node_modules')).length === 1) {
      rmSync(join(root, 'node_modules'), { recursive: true, force: true })
    } else {
      await rm(link, { recursive: true, force: true }).catch(() => {})
    }
  } catch { /* cleanup failure should not fail the smoke result */ }
}

let failed = 0
let tempDir = ''
const cleanups = []
try {
  if (!existsSync(schemasteryTarget)) {
    console.log(`跳过：找不到 ${schemasteryTarget}，冒烟检查需要 DSH 的 schemastery`)
    process.exit(0)
  }
  const mod = await import(pathToFileURL(join(root, 'index.js')).href)
  if (mod.name !== 'dsh-vps-panel') throw new Error(`unexpected name: ${mod.name}`)
  if (!Array.isArray(mod.inject) || !mod.inject.includes('webServer')) throw new Error('inject must include webServer')
  if (!mod.Config) throw new Error('Config schema is missing')
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (manifest.engines?.dsh !== '>=0.2.1-rc.1 <0.5.0') {
    throw new Error(`unexpected dsh engine range: ${manifest.engines?.dsh}`)
  }

  tempDir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-smoke-'))
  const routes = []
  const connection = {
    admit(req) {
      const flag = req.headers['x-test-auth']
      if (flag === 'deny') return { rejection: 401 }
      if (flag === 'forbidden') return { rejection: 403 }
      if (flag === 'unavailable') return { rejection: 503 }
      return { peer: { id: 'test-peer' } }
    },
  }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return dispose
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    get(name) {
      return name === 'connection' ? connection : null
    },
  }

  // refreshSeconds is large so the background timer does not run during the test.
  const config = mod.Config({ dataDir: tempDir, refreshSeconds: 3600 })
  await mod.apply(ctx, config)

  const route = routes.find((r) => r.path === '/api/dsh-vps-panel')
  if (!route) throw new Error('prefix route was not registered')
  if (route.kind !== 'prefix') throw new Error(`expected prefix route, got ${route.kind}`)
  if (route.auth !== 'required') throw new Error(`expected authenticated route, got auth=${route.auth}`)
  if (typeof route.handler !== 'function') throw new Error('route handler is missing')

  const server = createServer(async (req, res) => {
    if (!(req.url || '').startsWith('/api/dsh-vps-panel')) {
      res.writeHead(404)
      res.end('not plugin route')
      return
    }
    try {
      await route.handler(req, res)
    } catch (e) {
      res.writeHead(500)
      res.end(`handler threw: ${e.message}`)
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/dsh-vps-panel`
  try {
    const checks = [
      ['GET', '/settings', 200],
      ['GET', '/hosts', 200],
      ['GET', '/summary', 409],
      ['GET', '/speed', 409],
      ['GET', '/missing', 404],
    ]
    for (const [method, path, want] of checks) {
      const r = await fetch(base + path, { method })
      const ok = r.status === want
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${method} ${path} -> ${r.status}`)
      if (!ok) failed += 1
    }
    for (const [flag, want] of [['deny', 401], ['forbidden', 403], ['unavailable', 503]]) {
      const r = await fetch(`${base}/settings`, { headers: { 'x-test-auth': flag } })
      const ok = r.status === want
      console.log(`${ok ? 'PASS' : 'FAIL'}  handler auth ${flag} -> ${r.status}`)
      if (!ok) failed += 1
    }
    const settings = await fetch(`${base}/settings`).then((r) => r.json())
    if (!settings.ok || !settings.notify || !settings.defaults) {
      console.log(`FAIL  settings payload: ${JSON.stringify(settings).slice(0, 200)}`)
      failed += 1
    } else {
      console.log(`PASS  settings payload exposes local notify settings and defaults`)
    }
  } finally {
    await new Promise((resolve) => server.close(() => resolve()))
  }
} catch (error) {
  console.log(`FAIL  smoke test threw: ${error?.stack || error}`)
  failed += 1
} finally {
  for (const dispose of cleanups) {
    try { dispose() } catch { /* ignore */ }
  }
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  await cleanupModules()
}
process.exit(failed ? 1 : 0)
