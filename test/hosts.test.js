import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  normalizeHostInput,
  validateHostName,
  deriveHostName,
  uniqueHostName,
  publicHost,
  loadHostRecords,
  saveHostRecords,
  loadLegacyHostRecord,
  configHostRecord,
  hostDataDir,
  hostNotifyStatePath,
  parsePrivateKey,
  savePrivateKey,
  readPrivateKey,
  deletePrivateKey,
  newCredentialKey,
} from '../src/hosts.js'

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

test('normalizeHostInput validates address, port, user and paths', () => {
  const host = normalizeHostInput({ host: '203.0.113.10', port: '2222', user: 'admin' })
  assert.deepEqual(host, {
    label: 'admin@203.0.113.10',
    host: '203.0.113.10',
    port: 2222,
    user: 'admin',
    authType: 'keyPath',
    keyPath: '',
    agentPath: '/usr/local/bin/vpn-agent',
    trafficQuotaGB: 2000,
  })

  assert.equal(normalizeHostInput({ name: 'web01', host: '203.0.113.10', user: 'admin' }).label, 'web01')
  assert.equal(
    normalizeHostInput({ label: '', host: '203.0.113.10', user: 'admin' }, { current: { label: '旧名称' } }).label,
    '旧名称',
  )
  assert.throws(() => normalizeHostInput({ host: '', user: 'root' }), /地址不能为空/)
  assert.throws(() => normalizeHostInput({ host: '-oProxyCommand=x', user: 'root' }), /地址格式不正确/)
  assert.throws(() => normalizeHostInput({ host: 'vps.example', port: 0, user: 'root' }), /端口/)
  assert.throws(() => normalizeHostInput({ host: 'vps.example', user: 'bad user' }), /用户名/)
  assert.throws(() => normalizeHostInput({ host: 'vps.example', user: 'root', keyPath: 'a\nb' }), /私钥路径/)
  assert.throws(() => normalizeHostInput({ host: 'vps.example', user: 'root', agentPath: 'a\nb' }), /vpn-agent/)
  assert.throws(() => normalizeHostInput({ host: 'vps.example', user: 'root', label: 'a/b' }), /显示名称/)
})

test('host names are stable, unique and directory-safe', () => {
  assert.equal(validateHostName('web01', []), 'web01')
  assert.equal(validateHostName('example-203.0.113.10', []), 'example-203.0.113.10')
  assert.throws(() => validateHostName('', []), /主机名/)
  assert.throws(() => validateHostName('bad/name', []), /主机名/)
  assert.throws(() => validateHostName('web01', ['web01']), /已存在/)
  assert.equal(deriveHostName('Example 203.0.113.10'), 'example-203.0.113.10')
  assert.equal(uniqueHostName('example-203.0.113.10', ['example-203.0.113.10']), 'example-203.0.113.10-2')
})

test('publicHost hides key material and keeps connection metadata', () => {
  const host = {
    name: 'web01',
    label: 'My VPS',
    host: '203.0.113.10',
    port: 22,
    user: 'root',
    authType: 'credential',
    keyPath: '/should/not/show',
    credentialKey: 'dsh-vps-panel/h-abc',
    keyMeta: { type: 'ssh-ed25519', publicKey: 'ssh-ed25519 AAAA test', fingerprint: 'SHA256:abc', comment: 'test' },
    agentPath: '/usr/local/bin/vpn-agent',
    updatedAt: '2026-12-31T00:00:00.000Z',
    privateKey: 'SHOULD-NOT-LEAK',
  }
  const pub = publicHost(host)
  assert.equal(pub.name, 'web01')
  assert.equal(pub.keyPath, '')
  assert.equal(pub.credentialKey, undefined)
  assert.equal(pub.privateKey, undefined)
  assert.equal(pub.keyMeta.fingerprint, 'SHA256:abc')
})

test('host records save and load per-host entries with isolated data paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-hosts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.equal(await loadHostRecords(dir), null)

  const saved = await saveHostRecords(dir, [
    {
      name: 'web01',
      label: 'Web 01',
      host: 'vps.example',
      port: 2200,
      user: 'root',
      authType: 'keyPath',
      keyPath: '~/.ssh/k',
      agentPath: '/opt/vpn-agent',
      createdAt: '2026-12-31T00:00:00.000Z',
    },
    {
      name: 'web02',
      host: '203.0.113.10',
      port: 22,
      user: 'admin',
      authType: 'credential',
      credentialKey: 'dsh-vps-panel/h-abc',
      keyMeta: { type: 'ssh-ed25519', fingerprint: 'SHA256:xyz' },
      agentPath: '/usr/local/bin/vpn-agent',
    },
  ])
  assert.equal(saved.version, 1)
  const loaded = await loadHostRecords(dir)
  assert.equal(loaded.length, 2)
  assert.equal(loaded[0].name, 'web01')
  assert.equal(loaded[0].port, 2200)
  assert.equal(loaded[1].authType, 'credential')
  assert.equal(loaded[1].credentialKey, 'dsh-vps-panel/h-abc')

  const raw = JSON.parse(await readFile(join(dir, 'hosts.json'), 'utf8'))
  assert.equal(raw.hosts.length, 2)
  assert.equal(hostDataDir(dir, 'web01'), join(dir, 'hosts', 'web01'))
  assert.equal(hostNotifyStatePath(dir, 'web01'), join(dir, 'hosts', 'web01', 'notify-state.json'))
})

test('legacy host.json and config seed one host record', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-legacy-'))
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
  const legacy = await loadLegacyHostRecord(dir)
  assert.equal(legacy.name, 'example-203.0.113.10')
  assert.equal(legacy.host, '203.0.113.10')
  assert.equal(legacy.label, 'Example 203.0.113.10')

  const fromConfig = configHostRecord({
    host: 'vps.example',
    port: 2222,
    user: 'admin',
    keyPath: '~/.ssh/k',
    agentPath: '/opt/vpn-agent',
  })
  assert.equal(fromConfig.name, 'vps.example')
  assert.equal(fromConfig.port, 2222)
  assert.equal(fromConfig.label, 'admin@vps.example')
  assert.equal(configHostRecord({ host: '' }), null)
})

test('per-host credential helpers store, read, and delete one private key record', async () => {
  const credentials = fakeCredentials()
  const key1 = newCredentialKey()
  const key2 = newCredentialKey()
  assert.match(key1, /^dsh-vps-panel\/h-[a-z0-9]+$/)
  assert.notEqual(key1, key2)
  await savePrivateKey(credentials, key1, 'KEY-ONE')
  await savePrivateKey(credentials, key2, 'KEY-TWO')
  assert.equal(await readPrivateKey(credentials, key1), 'KEY-ONE')
  assert.equal(await readPrivateKey(credentials, key2), 'KEY-TWO')
  await deletePrivateKey(credentials, key1)
  await assert.rejects(() => readPrivateKey(credentials, key1), /还没有配置私钥/)
  assert.equal(await readPrivateKey(credentials, key2), 'KEY-TWO')
  await deletePrivateKey(credentials, key2)
  assert.equal(credentials.records.size, 0)
})

test('parsePrivateKey derives public metadata and rejects bad input', async (t) => {
  await assert.rejects(() => parsePrivateKey(''), /私钥不能为空/)
  await assert.rejects(() => parsePrivateKey('not a key'), /私钥格式不支持|无法派生/)

  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'dsh-vps-panel-keytest-'))
    const file = join(dir, 'id')
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'panel-test', '-f', file], { stdio: 'ignore' })
    const key = await readFile(file, 'utf8')
    const parsed = await parsePrivateKey(key)
    assert.match(parsed.keyMeta.type, /^ssh-/)
    assert.match(parsed.keyMeta.publicKey, /^ssh-\S+ AAAA/)
    assert.match(parsed.keyMeta.fingerprint, /^SHA256:/)
    assert.equal(parsed.privateKey, key.trim())
  } catch (e) {
    if (e && /ENOENT/.test(String(e.message))) {
      t.skip('ssh-keygen is unavailable')
      return
    }
    throw e
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})
