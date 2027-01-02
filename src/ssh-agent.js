/**
 * SSH transport for vpn-agent.
 *
 * The plugin never listens on the VPS and never writes Xray/Hysteria2 configs.
 * Every operation is an `ssh` child process (execFile, no local shell) running
 * one quoted vpn-agent command. Writes are serialized so two UI actions cannot
 * interleave their SQLite locks or quota checks.
 */

import { execFile } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AgentError,
  AGENT_COMMANDS,
  buildRemoteCommand,
  parseAgentEnvelope,
  normalizeSummary,
  extractJson,
} from './agent.js'

const READ_COMMANDS = new Set(['summary', 'users', 'events', 'settings', 'links', 'speed'])

export function expandHome(path) {
  if (typeof path !== 'string' || !path) return ''
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}

/** Promise wrapper preserving stdout/stderr and exit details on failure. */
export function defaultExecFile(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout
        error.stderr = stderr
        reject(error)
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function oneLine(value, max = 320) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function safeHost(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 255
    && !value.startsWith('-')
    && /^[A-Za-z0-9._:[\]-]+$/.test(value)
}

function safeUser(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value)
}

export class AgentClient {
  constructor(options = {}) {
    const {
      host = '',
      port = 22,
      user = 'root',
      keyPath = '',
      keyMaterial = '',
      agentPath = '/usr/local/bin/vpn-agent',
      connectTimeoutSeconds = 8,
      readTimeoutMs = 20000,
      writeTimeoutMs = 45000,
      summaryTtlMs = 15000,
      execImpl = defaultExecFile,
    } = options
    this.execImpl = execImpl
    this._summary = null // { data, fetchedAt }
    this._summaryInFlight = null
    this._summaryGeneration = 0
    this._writeTail = Promise.resolve()
    this.connectTimeoutSeconds = Math.max(1, Number(connectTimeoutSeconds) || 8)
    this.readTimeoutMs = Math.max(1000, Number(readTimeoutMs) || 20000)
    this.writeTimeoutMs = Math.max(30000, Number(writeTimeoutMs) || 45000)
    this.summaryTtlMs = Math.max(0, Number(summaryTtlMs) || 0)
    this.updateConnection({ host, port, user, keyPath, keyMaterial, agentPath })
    this._summary = null
    this._summaryInFlight = null
  }

  /**
   * Replace connection parameters and drop cached summaries. An empty host
   * means the plugin has no host yet; commands then fail with
   * `host-not-configured` instead of constructing an invalid ssh target.
   */
  updateConnection({ host, port = this.port, user = this.user, keyPath = this.keyPath, keyMaterial = this.keyMaterial, agentPath = this.agentPath } = {}) {
    const nextHost = typeof host === 'string' ? host.trim() : ''
    if (nextHost && !safeHost(nextHost)) throw new AgentError('ssh-failed', 'SSH 主机配置无效')
    if (!safeUser(user)) throw new AgentError('ssh-failed', 'SSH 用户配置无效')
    const p = Number(port)
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      throw new AgentError('ssh-failed', 'SSH 端口配置无效')
    }
    if (typeof agentPath !== 'string' || !agentPath.trim() || /[\0\r\n]/.test(agentPath)) {
      throw new AgentError('invalid-input', 'agentPath 不能为空')
    }
    const rawKey = typeof keyPath === 'string' ? keyPath : ''
    if (/[\0\r\n]/.test(rawKey)) throw new AgentError('invalid-input', 'SSH 私钥路径无效')
    this.host = nextHost
    this.configured = Boolean(nextHost)
    this.port = p
    this.user = user
    this.keyPath = expandHome(rawKey)
    this.keyMaterial = typeof keyMaterial === 'string' ? keyMaterial : ''
    this.agentPath = agentPath.trim()
    this._summary = null
    this._summaryInFlight = null
    this._summaryGeneration += 1
    return this
  }

  sshArgs(remoteCommand, keyFile = this.keyPath) {
    const args = []
    if (keyFile) {
      args.push('-i', keyFile, '-o', 'IdentitiesOnly=yes')
    }
    args.push(
      '-p', String(this.port),
      '-o', 'BatchMode=yes',
      '-o', `ConnectTimeout=${this.connectTimeoutSeconds}`,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'LogLevel=ERROR',
      `${this.user}@${this.host}`,
      remoteCommand,
    )
    return args
  }

  _classifyFailure(error, command, timeoutMs) {
    const stdout = error?.stdout === undefined ? '' : String(error.stdout)
    // An agent domain failure can come back with a non-zero exit code.
    if (stdout.trim()) {
      try {
        const data = extractJson(stdout)
        if (data.ok === false) {
          const message = typeof data.error === 'string' && data.error.trim()
            ? data.error.trim()
            : 'vpn-agent 返回错误'
          return new AgentError('agent-error', message, { exitCode: error?.code })
        }
      } catch { /* not JSON, use exit/stderr below */ }
    }

    const code = error?.code
    if (error?.killed === true || error?.signal || code === 'ETIMEDOUT') {
      const seconds = Math.round(timeoutMs / 1000)
      return new AgentError('ssh-timeout', `SSH 执行 vpn-agent ${command} 超时（${seconds} 秒）`)
    }
    if (code === 'ENOENT') {
      return new AgentError('ssh-failed', '找不到本机 ssh 命令，无法连接 VPS')
    }
    const stderr = oneLine(error?.stderr || error?.message || '')
    if (code === 255) {
      return new AgentError('ssh-failed', `SSH 连接 VPS 失败${stderr ? `：${stderr}` : ''}`, { exitCode: code })
    }
    if (code === 127
      || /command not found|No such file or directory|not found/i.test(stderr)) {
      return new AgentError(
        'agent-unavailable',
        `远端 vpn-agent 不可用（${this.agentPath}）${stderr ? `：${stderr}` : ''}`,
        { exitCode: code },
      )
    }
    if (/permission denied|host key verification failed|could not resolve hostname|connection timed out|connection refused|network is unreachable|no route to host/i.test(stderr)) {
      return new AgentError('ssh-failed', `SSH 连接 VPS 失败：${stderr}`, { exitCode: code })
    }
    const suffix = stderr ? `：${stderr}` : (typeof code === 'number' ? `（退出码 ${code}）` : '')
    return new AgentError('agent-failed', `vpn-agent ${command} 执行失败${suffix}`, { exitCode: code })
  }

  /**
   * Run one read-only agent command and parse its envelope.
   * `timeoutMs` defaults by command family; writes must be >= 30 seconds.
   */
  async run(command, args = [], { timeoutMs } = {}) {
    if (!this.configured) {
      throw new AgentError('host-not-configured', '尚未配置 VPS 主机，请先添加主机')
    }
    if (!AGENT_COMMANDS.has(command)) {
      throw new AgentError('invalid-input', `不支持的 vpn-agent 命令：${command}`)
    }
    const limit = READ_COMMANDS.has(command) ? this.readTimeoutMs : this.writeTimeoutMs
    const effectiveTimeout = Math.max(1000, Number(timeoutMs) || limit)
    const remote = buildRemoteCommand(this.agentPath, command, args)
    let tempDir = ''
    let result
    try {
      let keyFile = this.keyPath
      if (this.keyMaterial) {
        try {
          tempDir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-key-'))
          keyFile = join(tempDir, 'id')
          await writeFile(keyFile, this.keyMaterial, { encoding: 'utf8', mode: 0o600 })
          await chmod(keyFile, 0o600)
        } catch (error) {
          throw new AgentError('ssh-failed', `无法准备 SSH 私钥临时文件：${oneLine(error?.message || error)}`)
        }
      }
      try {
        result = await this.execImpl('ssh', this.sshArgs(remote, keyFile), {
          timeout: effectiveTimeout,
          maxBuffer: 2 * 1024 * 1024,
          encoding: 'utf8',
          windowsHide: true,
          killSignal: 'SIGKILL',
        })
      } catch (error) {
        throw this._classifyFailure(error, command, effectiveTimeout)
      }
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
    return parseAgentEnvelope(result?.stdout ?? '')
  }

  /**
   * Check one candidate host without touching the active connection or cache.
   * Returns a small summary detail the host form can show on success.
   */
  async testConnection({ host, port, user, keyPath = '', keyMaterial = '', agentPath } = {}) {
    const tester = new AgentClient({
      host: String(host ?? '').trim(),
      port,
      user,
      keyPath,
      keyMaterial,
      agentPath: agentPath || this.agentPath,
      readTimeoutMs: Math.min(this.readTimeoutMs, 20000),
      summaryTtlMs: 0,
      execImpl: this.execImpl,
    })
    const summary = normalizeSummary(await tester.run('summary'))
    const services = summary.services || {}
    const active = ['xray', 'hysteria-server', 'anytls-server']
      .filter((key) => services[key] === 'active').length
    return {
      ok: true,
      detail: {
        period: summary.period,
        users: summary.users.length,
        services,
        services_active: active,
      },
    }
  }

  invalidateSummary() {
    this._summary = null
    this._summaryGeneration += 1
    // A caller that starts after a write must not join a summary SSH call that
    // began before the write and may return pre-write data.
    this._summaryInFlight = null
  }

  /** Return the cached summary without starting an SSH call, or null. */
  peekSummary() {
    if (!this._summary) return null
    const now = Date.now()
    return {
      summary: structuredClone(this._summary.data),
      cached: true,
      fetched_at: new Date(this._summary.fetchedAt).toISOString(),
      age_ms: now - this._summary.fetchedAt,
    }
  }

  /**
   * Return a cached, projected summary. Concurrent callers share one SSH call.
   * Result: `{ summary, cached, fetched_at, age_ms }`.
   */
  async getSummary({ fresh = false } = {}) {
    const now = Date.now()
    if (!fresh && this._summary && now - this._summary.fetchedAt < this.summaryTtlMs) {
      return {
        summary: structuredClone(this._summary.data),
        cached: true,
        fetched_at: new Date(this._summary.fetchedAt).toISOString(),
        age_ms: now - this._summary.fetchedAt,
      }
    }
    if (this._summaryInFlight) return this._summaryInFlight

    const generation = this._summaryGeneration
    const task = (async () => {
      try {
        const raw = await this.run('summary')
        const data = normalizeSummary(raw)
        const fetchedAt = Date.now()
        if (this._summaryGeneration === generation) {
          this._summary = { data, fetchedAt }
        }
        return {
          summary: structuredClone(data),
          cached: false,
          fetched_at: new Date(fetchedAt).toISOString(),
          age_ms: 0,
        }
      } finally {
        if (this._summaryInFlight === task) this._summaryInFlight = null
      }
    })()
    this._summaryInFlight = task
    return task
  }

  /** Serialize mutations in-process; one failed write does not stall the queue. */
  serialize(fn) {
    const next = this._writeTail.then(fn, fn)
    this._writeTail = next.then(() => undefined, () => undefined)
    return next
  }
}

/**
 * Convenience wrapper used by tests and tooling: run one agent envelope
 * classification without constructing a client.
 */
export function classifyAgentStdout(stdout) {
  return parseAgentEnvelope(stdout)
}
