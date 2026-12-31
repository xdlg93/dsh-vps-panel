/**
 * Multi-host connection config and SSH private-key credentials.
 *
 * hosts.json holds only non-sensitive connection fields per host: name (stable
 * internal id), label, address, port, user, key path, agent path, credential
 * record key and public key metadata. A pasted private key goes to the DSH
 * credentials store, never to the plugin data directory or logs. Each SSH call
 * that needs a stored key materializes it into a 0600 file under a private
 * temporary directory and removes that directory when the call ends.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const HOSTS_FILE = 'hosts.json'
export const LEGACY_HOST_FILE = 'host.json'
export const LEGACY_NOTIFY_FILE = 'notify-state.json'
export const HOSTS_VERSION = 1
export const DEFAULT_AGENT_PATH = '/usr/local/bin/vpn-agent'
export const DEFAULT_TRAFFIC_QUOTA_GB = 2000
export const LEGACY_CREDENTIAL_KEY = 'dsh-vps-panel/host'
const MAX_PRIVATE_KEY_BYTES = 64 * 1024

const HOST_RE = /^[A-Za-z0-9._:[\]-]+$/
const USER_RE = /^[A-Za-z0-9._-]+$/
export const HOST_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const LABEL_RE = /^[^\n\r\0/\\]{1,64}$/

function cleanText(value, max) {
  const text = String(value ?? '').trim()
  if (text.length > max || /[\0\r\n]/.test(text)) return null
  return text
}

/** Validate a host's stable internal name (also used for its data directory). */
export function validateHostName(raw, existingNames = []) {
  const name = String(raw ?? '').trim()
  if (!HOST_NAME_RE.test(name)) {
    throw new Error('主机名只能用字母、数字和 - _ .，长度 1–32')
  }
  if (existingNames.includes(name)) throw new Error(`主机名 ${name} 已存在`)
  return name
}

/** Derive a valid internal name from a label/address for legacy migration. */
export function deriveHostName(value) {
  let name = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/[^a-z0-9]+$/, '')
  if (!name) name = 'vps'
  if (name.length > 32) name = name.slice(0, 32)
  if (!/^[A-Za-z0-9]/.test(name)) name = `h-${name}`.slice(0, 32)
  return name
}

export function uniqueHostName(base, existingNames = []) {
  let name = deriveHostName(base)
  if (!existingNames.includes(name)) return name
  for (let i = 2; i < 1000; i += 1) {
    const suffix = `-${i}`
    const candidate = `${name.slice(0, 32 - suffix.length)}${suffix}`
    if (!existingNames.includes(candidate)) return candidate
  }
  return `host-${Date.now().toString(36)}`.slice(0, 32)
}

/** Validate and normalize host form input (excluding the stable name). */
export function normalizeHostInput(input = {}, { current = null } = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const host = String(src.host ?? '').trim()
  if (!host) throw new Error('VPS 地址不能为空')
  if (host.length > 255 || host.startsWith('-') || !HOST_RE.test(host)) {
    throw new Error('VPS 地址格式不正确，只接受 IP 或域名')
  }
  const portRaw = src.port === undefined || src.port === null || src.port === '' ? 22 : Number(src.port)
  if (!Number.isInteger(portRaw) || portRaw < 1 || portRaw > 65535) {
    throw new Error('端口必须是 1–65535 的整数')
  }
  const user = String(src.user ?? '').trim()
  if (!user) throw new Error('SSH 用户名不能为空')
  if (user.length > 64 || !USER_RE.test(user)) {
    throw new Error('SSH 用户名格式不正确')
  }
  const authType = src.authType === 'credential' ? 'credential' : 'keyPath'
  const keyPath = cleanText(src.keyPath ?? '', 512)
  if (keyPath === null) throw new Error('私钥路径格式不正确')
  const agentRaw = cleanText(src.agentPath ?? '', 512)
  if (agentRaw === null) throw new Error('vpn-agent 路径格式不正确')
  const agentPath = agentRaw || DEFAULT_AGENT_PATH
  const quotaRaw = src.trafficQuotaGB === undefined || src.trafficQuotaGB === null || src.trafficQuotaGB === ''
    ? (current?.trafficQuotaGB !== undefined ? current.trafficQuotaGB : DEFAULT_TRAFFIC_QUOTA_GB)
    : Number(src.trafficQuotaGB)
  if (!Number.isFinite(quotaRaw) || quotaRaw < 0 || quotaRaw > 100000) {
    throw new Error('全局流量配额必须在 0–100 T 之间')
  }
  const trafficQuotaGB = Math.round(quotaRaw * 100) / 100
  let label = current?.label || ''
  if (src.label !== undefined) {
    const raw = String(src.label ?? '').trim()
    if (raw) label = raw
    else if (!label) label = typeof src.name === 'string' ? src.name.trim() : ''
  } else if (!label) {
    label = typeof src.name === 'string' ? src.name.trim() : ''
  }
  if (!label) label = `${user}@${host}`
  if (!LABEL_RE.test(label)) throw new Error('显示名称不能含斜杠或换行，长度 1–64')
  return {
    label,
    host,
    port: portRaw,
    user,
    authType,
    keyPath: authType === 'keyPath' ? keyPath : '',
    agentPath,
    trafficQuotaGB,
  }
}

/** Shape returned to the authenticated panel; never includes key material. */
export function publicHost(host) {
  if (!host) return null
  return {
    name: host.name,
    label: host.label,
    host: host.host,
    port: host.port,
    user: host.user,
    authType: host.authType === 'credential' ? 'credential' : 'keyPath',
    keyPath: host.authType === 'credential' ? '' : (host.keyPath || ''),
    keyMeta: host.keyMeta || null,
    agentPath: host.agentPath,
    trafficQuotaGB: Number.isFinite(Number(host.trafficQuotaGB)) ? Number(host.trafficQuotaGB) : DEFAULT_TRAFFIC_QUOTA_GB,
    updatedAt: host.updatedAt || '',
  }
}

export function hostsPath(dataDir) {
  return join(dataDir, HOSTS_FILE)
}

export function legacyHostPath(dataDir) {
  return join(dataDir, LEGACY_HOST_FILE)
}

export function legacyNotifyPath(dataDir) {
  return join(dataDir, LEGACY_NOTIFY_FILE)
}

export function hostsDataDir(dataDir) {
  return join(dataDir, 'hosts')
}

export function hostDataDir(dataDir, name) {
  return join(hostsDataDir(dataDir), name)
}

export function hostNotifyStatePath(dataDir, name) {
  return join(hostDataDir(dataDir, name), 'notify-state.json')
}

async function readJson(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    if (!text.trim()) return fallback
    const parsed = JSON.parse(text)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(file, value, mode = 0o600) {
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  const tmp = `${file}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode })
  await rename(tmp, file)
}

function validCredentialKey(value) {
  return typeof value === 'string' && /^[a-z0-9-]+\/[a-z0-9-]+$/.test(value) ? value : ''
}

function normalizeKeyMeta(value) {
  if (!value || typeof value !== 'object') return null
  return {
    type: String(value.type ?? ''),
    publicKey: String(value.publicKey ?? ''),
    fingerprint: String(value.fingerprint ?? ''),
    comment: String(value.comment ?? ''),
  }
}

function storedRecord(host) {
  const normalized = normalizeHostInput(host, { current: host })
  const name = typeof host?.name === 'string' && HOST_NAME_RE.test(host.name) ? host.name : ''
  if (!name) throw new Error('主机记录缺少有效名称')
  const credentialKey = host?.authType === 'credential' ? validCredentialKey(host.credentialKey) : ''
  return {
    name,
    ...normalized,
    ...(credentialKey ? { credentialKey } : {}),
    ...(normalized.authType === 'credential' && normalizeKeyMeta(host.keyMeta) ? { keyMeta: normalizeKeyMeta(host.keyMeta) } : {}),
    createdAt: typeof host?.createdAt === 'string' ? host.createdAt : '',
    updatedAt: typeof host?.updatedAt === 'string' ? host.updatedAt : '',
  }
}

/**
 * Read hosts.json. Returns null when the file does not exist (so startup can
 * migrate legacy host.json/config), or an array (possibly empty) otherwise.
 */
export async function loadHostRecords(dataDir) {
  let text
  try {
    text = await readFile(hostsPath(dataDir), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    return null
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.hosts) ? parsed.hosts : [])
  const out = []
  const seen = new Set()
  for (const item of list) {
    try {
      const rec = storedRecord(item)
      if (seen.has(rec.name)) continue
      seen.add(rec.name)
      out.push(rec)
    } catch {
      // Skip malformed host entries instead of breaking the whole panel.
    }
  }
  return out
}

export async function saveHostRecords(dataDir, hosts) {
  await mkdir(dataDir, { recursive: true })
  const payload = { version: HOSTS_VERSION, hosts }
  await writeJsonAtomic(hostsPath(dataDir), payload)
  return payload
}

/** Read the previous single-host file (host.json), if present. */
export async function loadLegacyHostRecord(dataDir) {
  const raw = await readJson(legacyHostPath(dataDir), null)
  const host = raw && typeof raw === 'object' ? (raw.host && typeof raw.host === 'object' ? raw.host : raw) : null
  if (!host) return null
  try {
    if (!host.host) return null
    const normalized = normalizeHostInput(host, { current: null })
    const name = deriveHostName(host.label || host.host)
    const credentialKey = normalized.authType === 'credential' ? LEGACY_CREDENTIAL_KEY : ''
    const keyMeta = normalizeKeyMeta(host.keyMeta)
    return {
      name,
      ...normalized,
      label: typeof host.label === 'string' && LABEL_RE.test(host.label) ? host.label : `${normalized.user}@${normalized.host}`,
      ...(credentialKey ? { credentialKey } : {}),
      ...(normalized.authType === 'credential' && keyMeta ? { keyMeta } : {}),
      createdAt: typeof host.createdAt === 'string' ? host.createdAt : '',
      updatedAt: typeof host.updatedAt === 'string' ? host.updatedAt : '',
    }
  } catch {
    return null
  }
}

/** Build the initial host record from plugin config (legacy/manual setup). */
export function configHostRecord(cfg) {
  const host = String(cfg?.host ?? '').trim()
  if (!host) return null
  try {
    const normalized = normalizeHostInput({
      host,
      port: cfg.port,
      user: cfg.user,
      authType: 'keyPath',
      keyPath: cfg.keyPath || '',
      agentPath: cfg.agentPath,
      trafficQuotaGB: Number.isFinite(Number(cfg.globalBudgetGB)) && Number(cfg.globalBudgetGB) > 0
        ? Number(cfg.globalBudgetGB) : DEFAULT_TRAFFIC_QUOTA_GB,
    }, { current: null })
    return {
      name: deriveHostName(host),
      ...normalized,
      createdAt: '',
      updatedAt: '',
    }
  } catch {
    return null
  }
}

/** Create a fresh DSH credential record key for a new host. */
export function newCredentialKey() {
  return `dsh-vps-panel/h-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function execFileAsync(command, args, options) {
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

function oneLine(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * Validate one passphrase-free OpenSSH/PEM private key and derive its public
 * metadata. The key goes into a private temp file only for ssh-keygen.
 */
export async function parsePrivateKey(raw) {
  const privateKey = String(raw ?? '').trim()
  if (!privateKey) throw new Error('私钥不能为空')
  if (Buffer.byteLength(privateKey, 'utf8') > MAX_PRIVATE_KEY_BYTES) {
    throw new Error('私钥过大')
  }
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-keycheck-'))
  const file = join(dir, 'id')
  try {
    await writeFile(file, `${privateKey}\n`, { encoding: 'utf8', mode: 0o600 })
    let result
    try {
      result = await execFileAsync('ssh-keygen', ['-y', '-P', '', '-f', file], {
        timeout: 8000,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
        windowsHide: true,
      })
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new Error('本机找不到 ssh-keygen，无法校验私钥')
      }
      const detail = oneLine(error?.stderr || error?.message || error)
      if (/passphrase|incorrect/i.test(detail)) {
        throw new Error('当前只支持无口令的 SSH 私钥')
      }
      throw new Error(`私钥格式不支持：${detail || '无法解析'}`)
    }
    const line = String(result.stdout || '').split('\n').map((x) => x.trim()).find(Boolean) || ''
    const parts = line.split(/\s+/)
    if (parts.length < 2) throw new Error('私钥无法派生出公钥')
    const blob = Buffer.from(parts[1], 'base64')
    if (blob.length === 0) throw new Error('私钥无法派生出公钥')
    const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
    return {
      privateKey,
      keyMeta: {
        type: parts[0],
        publicKey: line,
        fingerprint,
        comment: parts.slice(2).join(' '),
      },
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function savePrivateKey(credentials, credentialKey, privateKey) {
  if (!credentials?.modifyRecord) throw new Error('DSH 凭据服务不可用')
  if (!validCredentialKey(credentialKey)) throw new Error('凭据记录名无效')
  await credentials.modifyRecord(credentialKey, async () => ({
    kind: 'grant',
    payload: { version: 1, privateKey },
  }))
}

export async function readPrivateKey(credentials, credentialKey) {
  if (!validCredentialKey(credentialKey)) throw new Error('主机还没有配置私钥')
  if (!credentials?.readRecord) throw new Error('DSH 凭据服务不可用')
  const record = await credentials.readRecord(credentialKey)
  const privateKey = record?.kind === 'grant' ? record.payload?.privateKey : undefined
  if (typeof privateKey !== 'string' || !privateKey.trim()) {
    throw new Error('主机还没有配置私钥')
  }
  return privateKey
}

export async function deletePrivateKey(credentials, credentialKey) {
  if (!validCredentialKey(credentialKey) || !credentials?.deleteRecord) return
  try {
    await credentials.deleteRecord(credentialKey)
  } catch {
    // Best effort: an unavailable store must not block host changes.
  }
}
