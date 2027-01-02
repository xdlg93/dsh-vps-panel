// Static checks for the Client half. The panel runs in the DSH Web page and
// cannot be rendered from Node without the host, so this checks the contract
// points that have broken in real plugins before: module id, slot registration,
// locale keys, link reveal flow, confirm flow, polling/cleanup and forbidden
// browser APIs.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = join(root, 'client.js')
const src = readFileSync(clientPath, 'utf8')

function region(startMarker, endMarker) {
  const start = src.indexOf(startMarker)
  if (start < 0) return ''
  const end = src.indexOf(endMarker, start + startMarker.length)
  return end < 0 ? src.slice(start) : src.slice(start, end)
}
const downloadLimitInfoSrc = region('function downloadLimitInfo(', 'function userLiveSpeed(')
const userLiveSpeedSrc = region('function userLiveSpeed(', 'function makeSpeedDraft(')
const formatBpsSrc = region('function formatBps(', 'function speedLimitEnabled(')
const onlineProtocolRateSrc = region('function onlineProtocolRate(', 'function makeSpeedDraft(')
const onlineDetailModalSrc = region('function OnlineDetailModal(', 'function UserForm(')
const usersTableHeadSrc = region("h('table', { style: { ...S.table, minWidth: '1600px' } },", "h('tbody', null, visibleUsers.map")
const usersTableRowSrc = region("return h('tr', { key: user.name || role }", 'function SpeedLimitPanel(')
const userEditFormSrc = region('function UserEditForm(', 'function HostSwitcher(')
const requestQuotaSrc = region('const requestQuota = ', 'const requestToggle = ')
const speedLimitPanelSrc = region('function SpeedLimitPanel(', 'function NotifyPanel(')
const saveSpeedLimitSrc = region('const saveSpeedLimit = ', 'if (!hostsLoaded)')

let onlineRate = null
try {
  const rateSandbox = {}
  vm.runInNewContext(
    `${formatBpsSrc}\n${onlineProtocolRateSrc}\nthis.onlineProtocolRate = onlineProtocolRate`,
    rateSandbox,
  )
  onlineRate = rateSandbox.onlineProtocolRate
} catch { /* reported by the helper checks below */ }
const rateT = (key, vars) => {
  if (key === 'speedUnavailable') return '采样不可用'
  if (key === 'speedCell') return `↓ ${vars.down}  ↑ ${vars.up}`
  return key
}
const sampleRateSpeed = (overrides = {}) => ({
  available: true,
  stale: false,
  protocols: { vless: { available: true }, hysteria2: { available: true }, anytls: { available: false } },
  users: {
    alice: {
      down_bps: 3000000,
      up_bps: 2000,
      vless_down_bps: 1000000,
      vless_up_bps: 0,
      hysteria2_down_bps: 2000000,
      hysteria2_up_bps: 2000,
    },
  },
  ...overrides,
})

let failed = 0
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  (${detail})` : ''}`)
  if (!ok) failed += 1
}

const syntax = spawnSync(process.execPath, ['--check', clientPath], { encoding: 'utf8' })
check('客户端语法检查', syntax.status === 0, syntax.stderr.trim().slice(0, 300))

let definition = null
try {
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { definition = def },
      },
    },
  }
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
} catch (error) {
  check('客户端模块加载', false, error.message)
}

check('模块 id 为 dsh-vps-panel', definition?.id === 'dsh-vps-panel')

let plugin = null
let registeredLocale = null
const slotRegistrations = []

if (definition?.factory) {
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
    useRef(initial) { return { current: initial } },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
  }
  try {
    plugin = definition.factory((name) => {
      if (name === 'react') return React
      throw new Error(`unexpected require: ${name}`)
    })
    const ctx = {
      effect(fn) { return fn() },
      locale: {
        register(ns, dictionaries) { registeredLocale = { ns, ...dictionaries } },
        bind() { return (key) => key },
      },
      slots: {
        inject(name, cb) { cb() },
        register(def, component) {
          slotRegistrations.push({ def, component })
          return def
        },
      },
    }
    plugin.apply(ctx)
  } catch (error) {
    check('客户端 apply 注册', false, error.message)
  }
}

check('inject 包含 slots 与 locale',
  Array.isArray(plugin?.inject) && plugin.inject.includes('slots') && plugin.inject.includes('locale'))
check('注册独立 locale 命名空间 vps-panel',
  registeredLocale?.ns === 'vps-panel' && /locale\.register\('vps-panel'/.test(src))
check('locale.bind 使用 vps-panel', /locale\.bind\('vps-panel'\)/.test(src))

const zh = registeredLocale?.zh || {}
const en = registeredLocale?.en || {}
const zhKeys = Object.keys(zh)
const enKeys = Object.keys(en)
const missingEn = zhKeys.filter((k) => !Object.hasOwn(en, k))
const missingZh = enKeys.filter((k) => !Object.hasOwn(zh, k))
check('中英文文案键完整', missingEn.length === 0 && missingZh.length === 0,
  `zh 缺 en=${JSON.stringify(missingEn)} en 缺 zh=${JSON.stringify(missingZh)}`)
check('文案字典非空且数量一致', zhKeys.length > 100 && zhKeys.length === enKeys.length,
  `zh=${zhKeys.length} en=${enKeys.length}`)

const usedKeys = new Set()
for (const match of src.matchAll(/\bt\('([^']+)'/g)) usedKeys.add(match[1])
const missingKeys = [...usedKeys].filter((k) => !Object.hasOwn(zh, k) || !Object.hasOwn(en, k))
check('代码中所有 t(key) 都有中英文文案', missingKeys.length === 0, JSON.stringify(missingKeys))

const sidebar = slotRegistrations.find(({ def }) => def.name === 'sidebar.panellist')
const main = slotRegistrations.find(({ def }) => def.name === 'main')
check('注册侧边栏入口', sidebar?.def.id === 'dsh-vps-panel' && sidebar?.def.order === 61
  && typeof sidebar?.def.label === 'function' && typeof sidebar?.component === 'function')
check('注册主面板', main?.def.key === 'dsh-vps-panel' && typeof main?.def.inject === 'function')

let iconTree = null
try { iconTree = sidebar?.component({ size: 18 }) } catch { /* reported below */ }
const iconJson = iconTree ? JSON.stringify(iconTree) : ''
check('侧边栏图标为单个 currentColor SVG', iconTree?.type === 'svg'
  && iconTree?.props?.width === 18 && iconTree?.props?.['aria-hidden'] === 'true'
  && iconJson.includes('currentColor') && !/iframe/.test(iconJson))

const checks = [
  ['中文侧边栏入口标题为 VPS，页面内标题仍为 VPS 面板', zh.nav === 'VPS' && zh.title === 'VPS 面板'
    && en.nav === 'VPS' && en.title === 'VPS panel'],
  ['API 前缀正确', /const API = '\/api\/dsh-vps-panel'/.test(src)],
  ['summary 按主机查询且手动刷新带 fresh=1', /hostPath\('\/summary', hostName, fresh \? \{ fresh: 1 \} : \{\}\)/.test(src)],
  ['按 refresh_seconds 轮询并清理定时器', /refresh_seconds/.test(src) && /setInterval\(/.test(src) && /clearInterval\(/.test(src)],
  ['轮询请求不重叠', /summaryBusyRef/.test(src) && /summaryInFlightRef/.test(src)],
  ['事件按主机与 limit=100 读取', /hostPath\('\/events', hostName, \{ limit: 100 \}\)/.test(src)],
  ['事件记录标题单行包含主机终端查询指令且无命令文本块和复制按钮', /最近 100 条操作与配额事件，查询更多事件：vpn-agent events --limit 500。/.test(zh.eventsNote || '')
    && !/onCopyCommand/.test(src) && !/commandCopied/.test(src)
    && !/eventsMoreHint/.test(src) && !/eventsQueryHint/.test(src)
    && !/eventsQueryCommand/.test(src) && !/ssh -i/.test(src)],
  ['设置按主机读取且目标走本地接口', /apiFetch\(hostPath\('\/settings', hostName\)\)/.test(src)
    && /apiFetch\('\/targets'\)/.test(src)],
  ['读取设置不覆盖未保存通知草稿', /notifyDirtyRef/.test(src)],
  ['新增用户与通知保存按钮使用紧凑主按钮', (src.match(/btnStyle\('smPrimary'/g) || []).length >= 2],
  ['所有写操作经过确认弹窗', (src.match(/requestConfirm\(\{/g) || []).length >= 6
    && /function ConfirmDialog/.test(src) && /const runConfirm = async/.test(src)],
  ['确认弹窗支持错误重试与提交中禁用', /confirmError/.test(src) && /error \? h\('div', \{ style: S\.errorNotice \}/.test(src)
    && /disabled: busy/.test(src)],
  ['新增用户需确认', /requestAddUser/.test(src) && /apiFetch\(hostPath\('\/users', hostName\), \{ method: 'POST', body: payload \}\)/.test(src)],
  ['改配额需确认', /requestQuota/.test(src) && /method: 'PATCH'/.test(src) && /body: \{ quota_gb: quotaGb \}/.test(src)],
  ['启停需确认', /requestToggle/.test(src) && /body: \{ enabled: enabling \}/.test(src)],
  ['重置需确认', /requestReset/.test(src) && /\/reset'/.test(src)],
  ['删除需确认', /requestDelete/.test(src) && /method: 'DELETE'/.test(src)],
  ['通知设置保存需确认', /saveNotify\(payload\)/.test(src) && /body: \{ notify \}/.test(src)],
  ['不使用浏览器原生确认框', !/window\.confirm\s*\(/.test(src) && !/(^|[^.\w])alert\s*\(/.test(src) && !/(^|[^.\w])prompt\s*\(/.test(src)],
  ['链接默认掩码', /useState\(\{ vless: false, hysteria2: false, anytls: false \}\)/.test(src)
    && /maskLink\(url, t\('linkMasked'\)\)/.test(src)],
  ['链接提示包含凭据警告', /t\('linksWarning'\)/.test(src) && /链接包含登录凭据/.test(zh.linksWarning || '')],
  ['链接显示后才出现复制按钮', /revealed\[proto\]/.test(src)
    && /style: S\.linkBox \}, url\)/.test(src)],
  ['链接可手动隐藏且关闭清空', /t\('hideLink'\)/.test(src) && /onClose: \(\) => setLinkDialog\(null\)/.test(src)],
  ['添加成功展示掩码链接', /setLinkDialog\(\{[\s\S]{0,700}success: true/.test(src)],
  ['复制使用 clipboard 并带回退', /navigator\.clipboard\.writeText/.test(src) && /document\.execCommand\('copy'\)/.test(src)],
  ['localStorage 只保存折叠面板状态，不保存链接', /const storageKey = 'dsh-vps-panel\.panel\.' \+ id/.test(src)
    && (src.match(/localStorage/g) || []).length <= 4
    && !/localStorage\.(getItem|setItem)\([^)]*link/i.test(src)],
  ['链接不打印到控制台', !/console\./.test(src)],
  ['无 iframe 或 innerHTML', !/<iframe|dangerouslySetInnerHTML/.test(src)],
  ['不硬编码旧 HOME', !src.includes('/home/' + 'xdl')],
  ['服务卡片展示三项服务', /key: 'xray'/.test(src) && /key: 'hysteria-server'/.test(src) && /key: 'anytls-server'/.test(src)],
  ['总览显示全局配额与周期', /usedOfBudget/.test(src) && /usageMeta/.test(src)
    && /detail: `\$\{usageAmount\} · \$\{t\('usageMeta'/.test(src)
    && /全局配额/.test(zh.cardUsage || '') && /Global quota/.test(en.cardUsage || '')],
  ['概览不展示系统状态', !/t\('cardSystem'\)/.test(src)],
  ['卡片与弹窗样式参考多机监控', /panelBg: 'var\(--dsw-alias-bg-elevated, transparent\)'/.test(src)
    && /border: 'var\(--dsw-alias-border-subtle, rgba\(128,128,128,\.25\)\)'/.test(src)
    && /dialog: \{[\s\S]{0,260}borderRadius: '10px'/.test(src)
    && /btn: \{[\s\S]{0,220}borderRadius: '7px'/.test(src)],
  ['收起卡片仅保留标题与按钮', /open && actions/.test(src)
    && /open\s*\?\s*h\('div', \{ style: \{ display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 \} \},\s*extra \?/.test(src)],
  ['用户表每行单行显示且按钮等宽', /S\.inlineCell/.test(src) && /S\.quotaBar/.test(src)
    && /flexWrap: 'nowrap'/.test(src) && /actionBtn: \{ minWidth: '76px'/.test(src)
    && /minWidth: '1600px'/.test(src)],
  ['不再包含配额设置卡片', !/function SettingsPanel/.test(src) && !/t\('settingsTitle'\)/.test(src)
    && !/t\('agentDefaultQuota'\)/.test(src) && !/t\('agentGlobalBudget'\)/.test(src)
    && !/t\('enforceAction'\)/.test(src)],
  ['用户表显示配额进度与状态', /quotaGbValue/.test(src) && /statusQuotaBlocked/.test(src) && /statusGlobalBlocked/.test(src)],
  ['owner 不可编辑配额、启停、删除', /role !== 'owner'/.test(src) && /role !== 'owner' && role !== 'general'/.test(src)],
  ['配额编辑限制 1..max 并校验数字', /errQuotaNumber/.test(src) && /errQuotaRange/.test(src)],
  ['新增用户校验用户名、保留角色、配额、协议', /USERNAME_RE\.test/.test(src)
    && /trimmed === ownerName \|\| trimmed === generalName/.test(src)
    && /errQuotaRange/.test(src) && /errProtocolsRequired/.test(src)],
  ['用户默认与最高配额读取自主机 agent 设置', /settings\.default_quota_gb/.test(src) && /settings\.max_quota_gb/.test(src)],
  ['general 配额上限按角色放宽到 1TiB', /GENERAL_MAX_QUOTA_GB = 1024/.test(src)
    && /editUser\.role === 'general' \? GENERAL_MAX_QUOTA_GB/.test(src)],
  ['通知阈值和简报开关齐全', ['user80', 'user100', 'global80', 'global100', 'daily', 'monthly']
    .every((key) => new RegExp(`'${key}'`).test(src))],
  ['通知目标保留当前值并支持手动输入', /currentInList/.test(src) && /t\('currentTargetOption'/.test(src)
    && /t\('manualTarget'\)/.test(src) && /botIdLabel/.test(src) && /targetIdLabel/.test(src)],
  ['queued 状态明确说明未送达', /未送达/.test(zh.testQueued || '') && /not delivered/i.test(en.testQueued || '')
    && /status === 'queued'/.test(src)],
  ['测试通知使用已保存配置并有提示', /t\('notifyTestHint'\)/.test(src) && /hostPath\('\/notify\/test', hostName\)/.test(src)],
  ['测试通知展示 sent/queued/failed/skipped', /testStatusInfo/.test(src)
    && ['sent', 'queued', 'skipped'].every((s) => new RegExp(`status === '${s}'`).test(src))],
  ['事件类型有固定翻译表', ['add', 'remove', 'disable', 'enable', 'quota', 'block', 'unblock', 'reset', 'settings', 'init']
    .every((kind) => new RegExp(`case '${kind}':`).test(src))],
  ['事件时间按本地时区显示', /fmtLocalTime\(ev && ev\.ts\)/.test(src)],
  ['错误直接展示服务端信息', /data\.error/.test(src) && /errMsg\(e\)/.test(src)],
  ['保留刷新失败时的旧数据并提示', /summary && summaryError/.test(src) && /stalePrefix/.test(src)],
  ['初始加载与空态', /if \(!hostsLoaded\)/.test(src) && /usersEmpty/.test(src) && /eventsEmpty/.test(src)],
  ['Hysteria2 重启提示', /hy2RestartNote/.test(src) && /hy2RestartWarn/.test(src)],
  ['主题 token 使用当前 DSH 名称并带 fallback', ['--dsw-alias-label-primary', '--dsw-alias-bg-elevated',
    '--dsw-alias-bg-overlay', '--dsw-alias-border-subtle', '--dsw-alias-state-error-primary',
    '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary']
    .every((token) => src.includes(token))],
  ['全站不再使用全局预算措辞', !/全局预算/.test(src) && !/Global budget/.test(src)],
  ['移动端表格横向滚动', /overflowX: 'auto'/.test(src) && /minWidth: 0/.test(src) && /maxWidth: '100%'/.test(src)],
  ['模态框和确认框都不使用固定页面宽度', /maxWidth: '520px'/.test(src) && /maxWidth: '100%'/.test(src)],
  ['不读取宿主 DOM 或样式', !/querySelector/.test(src) && !/document\.body\.appendChild\(.*app/.test(src)],
  ['圆角边框兼容：插件作用域固定 corner-shape: round',
    /const ROUND_CORNER_CSS = '\[data-dsh-vps-panel\], \[data-dsh-vps-panel\] \*, \[data-dsh-vps-panel\] \*::before, \[data-dsh-vps-panel\] \*::after \{ corner-shape: round; \}'/.test(src)
    && /style\.dataset\.plugin = 'dsh-vps-panel'/.test(src)
    && /document\.createElement\('style'\)/.test(src)
    && /document\.head\.appendChild\(style\)/.test(src)
    && /style\.remove\(\)/.test(src)
    && (src.match(/'data-dsh-vps-panel': ''/g) || []).length >= 2],
  ['不 require 宿主客户端包', !/require\(['"](?!react['"])/.test(src)],
  ['主机认证方式切换保持下拉框宽度并统一自定义下拉外观',
    /const HOST_FIELDS_CSS = '\[data-dsh-vps-panel\] \.dsh-vps-host-fields \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); \} @media \(max-width: 980px\)/.test(src)
    && /className: 'dsh-vps-host-fields'/.test(src)
    && /form\.authType === 'credential' \? \{ gridColumn: 'span 2' \} : \{\}/.test(src)
    && /backgroundImage: "url\(\\"data:image\/svg\+xml/.test(src)
    && /style\.textContent = `\$\{ROUND_CORNER_CSS\} \$\{HOST_FIELDS_CSS\} \$\{SELECT_FOCUS_CSS\}`/.test(src)],
  ['下拉框不使用原生 select 而由普通元素绘制边框与选项',
    /function selectControl\(props, \.\.\.children\)/.test(src)
    && /function SelectControl\(props\)/.test(src)
    && /className: 'dsh-vps-select-wrap'/.test(src)
    && /'data-dsh-vps-select': 'custom'/.test(src)
    && /role: 'button'/.test(src) && /role: 'listbox'/.test(src)
    && /selectWrap: \{[\s\S]{0,260}border: `1px solid \$\{C\.borderStrong\}`/.test(src)
    && /selectMenu: \{[\s\S]{0,260}background: C\.modalBg/.test(src)
    && /SELECT_FOCUS_CSS = '\[data-dsh-vps-panel\] \.dsh-vps-select-wrap:focus-within, \[data-dsh-vps-panel\] \.dsh-vps-select-wrap\[data-open="true"\] \{ border-color:/.test(src)
    && (src.match(/selectControl\(\{/g) || []).length === 5
    && !/h\('select'/.test(src)],
  ['主机说明使用新的密钥生成命令并保留 ssh-copy-id',
    zh.hostSetupStep2 === '2. 在 DSH 主机生成 SSH 密钥，并把公钥加入 VPS：'
    && (src.match(/ssh-keygen -t ed25519 -f ~\/\.ssh\/id_ed25519_vps -C "vps"/g) || []).length >= 2
    && (src.match(/ssh-copy-id -i ~\/\.ssh\/id_ed25519_vps\.pub/g) || []).length >= 2
    && !/ssh-keygen -t ed25519 -f ~\/\.ssh\/id_ed25519_vps -N ""/.test(src)
    && !/Windows|USERPROFILE/.test(src)
    && /root/.test(zh.hostSetupStep2Hint || '') && /root/.test(en.hostSetupStep2Hint || '')],
  ['主机添加流程含测试连接与明确步骤', /function HostForm/.test(src)
    && /apiFetch\('\/hosts\/test'/.test(src) && /\/hosts\/update/.test(src) && /\/hosts\/add/.test(src)
    && /hostUnconfiguredTitle/.test(src) && /hostKeySetupTitle/.test(src)
    && /function HostOnboarding/.test(src)],
  ['多主机切换器与主机总览按监控插件样式', /function HostSwitcher/.test(src) && /function HostOverview/.test(src)
    && /h\(HostSwitcher/.test(src) && /h\(HostOverview/.test(src)
    && /apiFetch\('\/hosts'\)/.test(src) && /apiFetch\('\/hosts\/remove'/.test(src)
    && /dsw-alias-bg-inverse/.test(src) && /function HostRemoveConfirm/.test(src)],
  ['数据接口按当前主机隔离查询', /hostPath\('\/users\//.test(src) && /hostPath\('\/settings', hostName\)/.test(src)
    && /hostPath\('\/notify\/test', hostName\)/.test(src) && /hostRef/.test(src)
    && /hostPath\('\/events', hostName/.test(src)],
  ['不再包含主机连接设置区块', !/function SettingsPanel/.test(src) && !/t\('hostSectionTitle'\)/.test(src)
    && !/const \[hostInfo/.test(src)],
  ['主机认证支持私钥路径与粘贴私钥', /authKeyPath/.test(src) && /authCredential/.test(src)
    && /h\('textarea'/.test(src) && /hostPrivateKeyHint/.test(src)],
  ['主要卡片使用可折叠面板', /function CollapsiblePanel/.test(src)
    && (src.match(/h\(CollapsiblePanel/g) || []).length >= 5
    && /id: 'overview'/.test(src) && /id: 'users'/.test(src)
    && /id: 'notify'/.test(src) && /id: 'events'/.test(src) && /id: 'hosts'/.test(src)],
  ['新增用户按钮位于用户与配额卡片', /function UsersPanel[\s\S]*?t\('addUser'\)[\s\S]*?function NotifyPanel/.test(src)
    && !/setAddOpen\(true\)[\s\S]{0,80}t\('addUser'\)/.test(src.slice(src.indexOf('function Panel')))],
  ['新增用户和编辑配额弹窗收窄为紧凑宽度并对齐输入框', /function Modal\(\{ t, title, onClose, children, zIndex, maxWidth \}\)/.test(src)
    && /function UserForm[\s\S]*?maxWidth: '340px'[\s\S]*?function UserEditForm/.test(src)
    && /function UserEditForm[\s\S]*?maxWidth: '340px'[\s\S]*?function HostSwitcher/.test(src)
    && /style: \{ \.\.\.S\.input, width: '100%' \}/.test(src)],
  ['新增用户和编辑配额弹窗使用紧凑纵向字段布局', /modalField: \{ display: 'flex', flexDirection: 'column', gap: '4px'/.test(src)
    && /function UserForm[\s\S]*?S\.modalField[\s\S]*?function UserEditForm/.test(src)
    && /function UserEditForm[\s\S]*?S\.modalField[\s\S]*?function HostSwitcher/.test(src)
    && !/function UserForm[\s\S]*?S\.fieldWrapWide[\s\S]*?function UserEditForm/.test(src)
    && !/function UserEditForm[\s\S]*?S\.fieldWrapWide[\s\S]*?function HostSwitcher/.test(src)],
  ['用户操作提供编辑按钮与编辑弹窗', /t\('actEdit'\)/.test(src) && /function UserEditForm/.test(src)
    && /editUserTitle/.test(src)],
  ['用户与配额卡片内容可滚动', /usersScroll: \{ maxHeight: 'min\(460px, 60vh\)', overflowY: 'auto'/.test(src)
    && /\.\.\.S\.usersScroll/.test(src)],
  ['在线分项字段用于用户行和明细弹窗', /online_vless/.test(src) && /online_hysteria2/.test(src)
    && /online_ips/.test(src) && /online_detail/.test(src) && /function OnlineDetailModal/.test(src)
    && /onlineVlessUnavailable/.test(src) && /onlineHy2Unavailable/.test(src)
    && /onlineHy2Incomplete/.test(src) && /available === true/.test(src) && /complete === true/.test(src)
    && /^\{count\}（VLESS : \{vless\}  ·  HY : \{hy2\}）$/.test(zh.onlineCell || '')
    && /VLESS : \{vless\}  ·  HY : \{hy2\}/.test(zh.onlineDetailSummary || '')
    && /VLESS : \{vless\}  ·  HY : \{hy2\}/.test(zh.onlineBreakdown || '')
    && /VLESS : \{vless\}  ·  HY : \{hy2\}/.test(zh.onlineDetailSummary || '')],
  ['用户与配额卡片显示在线摘要和仅看在线筛选', /S\.usersOnlineSummary/.test(src)
    && /onlineUsersLabel/.test(src) && /onlineCountLabel/.test(src) && /offlineUsersLabel/.test(src)
    && /onlyOnline/.test(src) && /onlineCell/.test(src) && /colOnline: '在线数'/.test(src)],
  ['实时概览包含多列用户卡片并同步在线口径且无小标题', /function OverviewUserCard/.test(src)
    && /S\.onlineUserGrid/.test(src) && !/overviewUserCardsTitle/.test(src)
    && !/overviewUserCardsHint/.test(src)
    && /cardMonthUsage/.test(src) && /onRequestOnline/.test(src)
    && /onlineUserGrid: \{ display: 'flex', gap: '12px', flexWrap: 'wrap'/.test(src)
    && /onlineUserCard: \{[\s\S]{0,120}flex: '1 1 200px', minWidth: '170px'/.test(src)
    && /用户 · 在线用户 \{online\} · 在线数 \{sessions\}/.test(zh.usersOnline || '')
    && !/在线 \{online\} 人/.test(zh.usersOnline || '')
    && /rolePriority/.test(src) && /role === 'owner' \? 0 : .*role === 'general' \? 1 : 2/.test(src)
    && !/headerRight: gPct === null/.test(src)],
  ['AnyTLS 协议与链接可展示', /protoAnytls/.test(src) && /linkAnytls/.test(src)
    && /linkRow\('anytls'/.test(src) && /proto\.anytls/.test(src)],
  ['说明 owner 与 general 的区别', /usersRoleNote/.test(src)
    && /owner 是所有者账号/.test(zh.usersRoleNote || '')
    && /general 是通用共享账号/.test(zh.usersRoleNote || '')],
  ['主机总览显示主机名、状态、本月用量、用户 / 在线和操作', /function HostOverview[\s\S]*?hostMonthUsage[\s\S]*?cardUsers[\s\S]*?function HostOnboarding/.test(src)
    && /user_count/.test(src) && /online_users/.test(src) && /online_count/.test(src)
    && !/function HostOverview[\s\S]*?hostAddressLabel[\s\S]*?function HostOnboarding/.test(src)
    && !/function HostOverview[\s\S]*?hostUserShort[\s\S]*?function HostOnboarding/.test(src)
    && !/function HostOverview[\s\S]*?hostAuthColumn[\s\S]*?function HostOnboarding/.test(src)
    && /usages: hostUsages/.test(src)],
  ['概览和主机总览按 vnstat 出站用量与全局配额展示', /outbound_month_bytes/.test(src) && /usageFromSummary/.test(src)
    && /vnstatUnavailable/.test(src) && /周期 : \{period\}（UTC） · vnstat 出站/.test(zh.usageMeta || '')
    && /hostPath\('\/summary', h\.name\)/.test(src)],
  ['全局配额按十进制 T 格式显示', /function formatQuotaGb/.test(src)
    && /formatQuotaGb\(quota\)/.test(src) && /usedOfBudget/.test(src)
    && /budget \/ 1e9/.test(src) && !/formatQuotaBytes/.test(src)],
  ['全局流量配额已移到主机编辑表单', /hostTrafficQuotaLabel/.test(src) && /trafficQuotaT/.test(src)
    && /trafficQuotaGB/.test(src) && /全局流量配额（T）/.test(zh.hostTrafficQuotaLabel || '')
    && !/t\('agentBudgetHint'\)/.test(src)],
  ['概览标题为实时概览且无配额设置卡片', /overviewTitle: '实时概览'/.test(src)
    && !/function SettingsPanel/.test(src) && !/t\('settingsTitle'\)/.test(src)],
  ['推送目标和阈值通知、消息格式和用量简报按双列对齐', /S\.notifyColumns/.test(src)
    && /gridTemplateColumns: 'repeat\(auto-fit, minmax\(280px, 1fr\)\)'/.test(src)
    && /S\.notifyTargetField/.test(src) && /S\.notifyFormatField/.test(src)
    && /S\.notifyThresholdGrid/.test(src)
    && (src.match(/style: S\.notifyColumns/g) || []).length >= 2],
  ['推送通知使用独立卡片', /function NotifyPanel/.test(src) && /id: 'notify'/.test(src)
    && /推送通知/.test(zh.notifySectionTitle || '') && !/function SettingsPanel/.test(src)],
  ['弹窗样式与主机表单一致', /dialog: \{[\s\S]{0,220}border: '1px solid var\(--dsw-alias-border-strong, #94a3b8\)'/.test(src)
    && /h\('div', \{ style: S\.panelHeader \},\s*h\('div', \{ style: \{ \.\.\.S\.sectionTitle, wordBreak: 'break-word' \} \}, title\)/.test(src)],
  ['再次进入插件时使用内存缓存立即渲染并后台刷新', /const panelCache = \{/.test(src)
    && /summaries: \{\}/.test(src) && /panelCache\.summaries\[hostName\] = d/.test(src)
    && /cachedHostSummary/.test(src) && /panelCache\.events\[hostName\] = list/.test(src)
    && /panelCache\.settings\[hostName\] = d/.test(src)
    && /delete panelCache\.summaries\[name\]/.test(src)],
  ['概要加载中不显示不可用警告并支持自动重试', !/t\('agentNeedSummary'\)/.test(src)
    && /initialLoading \? t\('loading'\) : t\('summaryUnavailable'\)/.test(src) && /retryTimerRef/.test(src)],

  // ---- Live rate + download speed limits ----
  ['实时速率独立轮询间隔为 4 秒（3–5 秒区间）', (() => {
    const m = src.match(/const SPEED_POLL_MS = (\d+)/)
    return Boolean(m) && Number(m[1]) >= 3000 && Number(m[1]) <= 5000
  })()],
  ['实时速率轮询独立请求 /speed 且按主机隔离',
    /apiFetch\(hostPath\('\/speed', hostName\)\)/.test(src)
    && /hostPath\('\/speed', hostName\)/.test(src)],
  ['实时速率轮询使用独立 busy/in-flight 防止重叠',
    /const speedBusyRef = React\.useRef\(false\)/.test(src)
    && /const speedInFlightRef = React\.useRef\(null\)/.test(src)
    && /if \(speedBusyRef\.current\) \{/.test(src)
    && /speedInFlightRef\.current = job/.test(src)],
  ['实时速率轮询在主机切换或卸载时清理 interval', (() => {
    const block = region('// Live rate has its own 4-second poll', 'const onRefresh = async')
    return /loadSpeed\(host, \{ wait: true \}\)/.test(block) && /SPEED_POLL_MS/.test(block)
      && /setInterval\(/.test(block) && /return \(\) => \{ clearInterval\(id\) \}/.test(block)
  })()],
  ['实时速率轮询不改变 summary 的 refresh_seconds 定时器',
    /setInterval\(\(\) => \{ loadSummary\(hostRef\.current\) \}, refreshSec \* 1000\)/.test(src)
    && /refreshSec \* 1000/.test(src) && !/SPEED_POLL_MS[\s\S]{0,80}loadSummary/.test(src)],
  ['实时速率失败保留上次数据并显示错误', (() => {
    const block = region('const loadSpeed = React.useCallback', 'const loadEvents = React.useCallback')
    return /setSpeed\(d\)/.test(block) && /setSpeedError\(''\)/.test(block)
      && /catch \(e\) \{[\s\S]{0,140}setSpeedError\(errMsg\(e\)\)/.test(block)
      && !/catch \(e\) \{[\s\S]{0,140}setSpeed\(null\)/.test(block)
  })()],
  ['主机切换重置实时速率状态', (() => {
    const block = region('React.useEffect(() => {\n        if (!hostsLoaded) return undefined', 'const hostNamesKey')
    return /setSpeed\(null\)/.test(block) && /setSpeedError\(''\)/.test(block)
  })()],
  ['首屏回退 summary.speed 且轮询始终走 /speed',
    /const liveSpeed = speed \|\| \(summary && summary\.speed\) \|\| null/.test(src)
    && /const liveSpeed = speed \|\| \(data && data\.speed\) \|\| null/.test(src)
    && /hostPath\('\/speed', hostName\)/.test(src)
    && !/panelCache\.speed/.test(src) && !/localStorage\.(getItem|setItem)\([^)]*speed/i.test(src)],
  ['手动刷新与限速保存后刷新实时速率',
    /loadSpeed\(current, \{ wait: true \}\)/.test(src)
    && /const saveSpeedLimit = async \(agent\) => \{[\s\S]{0,220}body: \{ agent \}[\s\S]{0,200}refreshAfterMutation\(hostName, \{ speed: true \}\)/.test(src)
    && /refreshAfterMutation\(hostName, \{ speed: true \}\)/.test(requestQuotaSrc)
    && /refreshAfterMutation\(hostName, \{ speed: true \}\)/.test(saveSpeedLimitSrc)],
  ['实时概览显示 VLESS/Hysteria2 协议速度与合计',
    /function formatBps/.test(src) && /t\('cardSpeed'\)/.test(src)
    && /formatBps\(protoRaw\.down_bps\)/.test(src) && /formatBps\(protoRaw\.up_bps\)/.test(src)
    && /protocolSpeedText\(protocols\.vless\)/.test(src)
    && /protocolSpeedText\(protocols\.hysteria2\)/.test(src)
    && /t\('speedTotal'\)/.test(src)],
  ['AnyTLS 实时速率固定显示不统计',
    zh.speedNotCounted === '不统计' && en.speedNotCounted === 'Not counted'
    && /t\('protoAnytls'\)[\s\S]{0,300}t\('speedNotCounted'\)/.test(src)
    && !/protocols\.anytls[\s\S]{0,120}formatBps/.test(src)],
  ['实时速率显示采样不可用与数据过期状态',
    zh.speedUnavailable === '采样不可用' && en.speedUnavailable === 'Sampling unavailable'
    && zh.speedStale === '数据过期' && en.speedStale === 'Stale data'
    && /speed\.available === false/.test(src) && /speed\.stale === true/.test(src)
    && /speedStatusLines\.push\(t\('speedUnavailable'\)\)/.test(src)
    && /speedStatusLines\.push\(t\('speedStale'\)\)/.test(src)],
  ['限速设置卡片独立存在且不是 SettingsPanel',
    /function SpeedLimitPanel/.test(src) && /id: 'speed'/.test(src)
    && zh.speedSectionTitle === '限速设置' && en.speedSectionTitle === 'Speed limits'
    && !/function SettingsPanel/.test(src) && !/t\('settingsTitle'\)/.test(src)],
  ['限速设置卡片位于用户与配额之后、推送通知之前',
    /function UsersPanel[\s\S]*?function SpeedLimitPanel[\s\S]*?function NotifyPanel/.test(src)
    && /overviewSection,\s*usersSection,\s*speedLimitSection,\s*notifySection/.test(src)],
  ['用户与限速卡片使用互不重复的兄弟 key，避免 React 协调重复插入',
    /h\(UsersPanel, \{\s*key: `users:\$\{host\}`/.test(src)
    && /h\(SpeedLimitPanel, \{\s*key: `speed:\$\{host\}`/.test(src)
    && !/h\(UsersPanel,[\s\S]{0,80}key: host,/.test(src)
    && !/h\(SpeedLimitPanel,[\s\S]{0,80}key: host,/.test(src)],
  ['限速设置读取 summary.settings 并展示服务状态',
    /const agentSettings = summary && summary\.settings/.test(src)
    && /speed_limit_enabled/.test(src) && /summary\.speed_limit/.test(src)
    && /t\('svcActive'\)/.test(src)
    && /t\('speedServiceInactive', \{ status: service \|\| t\('svcUnknown'\) \}\)/.test(src)],
  ['限速设置包含总开关、20/50/100 默认与范围校验',
    /t\('speedEnabled'\)/.test(src)
    && /defaultMbps: numText\(s\.default_download_limit_mbps, 20\)/.test(src)
    && /generalMbps: numText\(s\.general_download_limit_mbps, 50\)/.test(src)
    && /hy2Mbps: numText\(s\.hysteria2_download_limit_mbps, 100\)/.test(src)
    && /typeof draft\.enabled !== 'boolean'/.test(src)
    && /parseLimitInput\(draft\.defaultMbps, 1, 100, t\('errSpeedDefault'\)\)/.test(src)
    && /parseLimitInput\(draft\.generalMbps, 1, 100, t\('errSpeedGeneral'\)\)/.test(src)
    && /parseLimitInput\(draft\.hy2Mbps, 0, 1000, t\('errSpeedHy2'\)\)/.test(src)],
  ['总开关关闭时明确显示限速已关闭',
    zh.speedDisabledNotice === '限速已关闭（不限速）'
    && en.speedDisabledNotice === 'Speed limits are off (unlimited)'
    && /t\('speedDisabledNotice'\)/.test(src) && /draft\.enabled === false/.test(src)],
  ['限速说明覆盖下载方向、VLESS 每用户共享、HY2 协议级含 owner、AnyTLS 与开关/生效',
    ['speedNoteDownload', 'speedNoteVless', 'speedNoteHy2', 'speedNoteAnytls', 'speedNoteOff', 'speedNoteApply']
      .every((key) => new RegExp(`t\\('${key}'\\)`).test(src))
    && /只限下载/.test(zh.speedNoteDownload || '') && /上传不限/.test(zh.speedNoteDownload || '')
    && /每用户/.test(zh.speedNoteVless || '') && /共享/.test(zh.speedNoteVless || '')
    && /协议级共享/.test(zh.speedNoteHy2 || '') && /含 owner/.test(zh.speedNoteHy2 || '')
    && /AnyTLS 不统计/.test(zh.speedNoteAnytls || '')
    && /总开关关闭/.test(zh.speedNoteOff || '') && /均不限速/.test(zh.speedNoteOff || '')
    && /约 2 秒生效/.test(zh.speedNoteApply || '') && /无需重启/.test(zh.speedNoteApply || '')],
  ['限速设置保存经过确认弹窗并提交四项 agent 设置', saveSpeedLimitSrc.length > 0
    && /body: \{ agent \}/.test(saveSpeedLimitSrc)
    && /function speedChangeLines/.test(src)
    && /requestConfirm\(\{[\s\S]{0,160}speedConfirmTitle/.test(speedLimitPanelSrc)
    && /speed_limit_enabled: draft\.enabled === true/.test(speedLimitPanelSrc)
    && /default_download_limit_mbps: defaultParsed\.value/.test(speedLimitPanelSrc)
    && /general_download_limit_mbps: generalParsed\.value/.test(speedLimitPanelSrc)
    && /hysteria2_download_limit_mbps: hy2Parsed\.value/.test(speedLimitPanelSrc)
    && /speedLimitDirtyRef/.test(speedLimitPanelSrc) && /speedLimitSyncedRef/.test(speedLimitPanelSrc)
    && /setStatus\(t\('saved'\)\)/.test(speedLimitPanelSrc)],
  ['用户表新增限速与实时速率列',
    /th\(t\('colLimit'\), 'limit'\)/.test(src) && /th\(t\('colLiveSpeed'\), 'liveSpeed'\)/.test(src)
    && /minWidth: '1600px'/.test(src)
    && /const limitInfo = downloadLimitInfo\(user, summary, t\)/.test(src)
    && /const liveSpeedInfo = userLiveSpeed\(speed, user\.name, t\)/.test(src)],
  ['用户表实时速率列移到本月用量列之前', (() => {
    const headKeys = [...usersTableHeadSrc.matchAll(/th\(t\('([^']+)'\), '([^']+)'\)/g)]
      .map((m) => m[2])
    const expectedHead = [
      'user', 'online', 'protocols', 'liveSpeed', 'usage', 'quota', 'limit', 'status', 'actions',
    ]
    const markers = [
      "user.name || '—'",
      'onlineCellLabel(user, t)',
      "t('protoVless')",
      'liveSpeedInfo.text',
      'formatBytes(usedBytes)',
      'usageDetail',
      'quotaGbValue',
      'limitInfo.valueText',
      'statusText',
      'style: S.rowActions',
    ]
    const positions = markers.map((marker) => usersTableRowSrc.indexOf(marker))
    const rowOrdered = positions.every((pos, i) => pos >= 0 && (i === 0 || pos > positions[i - 1]))
    const pos = (marker) => usersTableRowSrc.indexOf(marker)
    return JSON.stringify(headKeys) === JSON.stringify(expectedHead)
      && rowOrdered
      && pos('onlineCellLabel(user, t)') < pos("t('protoVless')")
      && pos("t('protoVless')") < pos('liveSpeedInfo.text')
      && pos('liveSpeedInfo.text') < pos('formatBytes(usedBytes)')
      && pos('formatBytes(usedBytes)') < pos('quotaGbValue')
      && pos('quotaGbValue') < pos('limitInfo.valueText')
  })()],
  ['用户限速显示生效值与继承/覆盖/关闭/所有者来源',
    /download_limit_override/.test(downloadLimitInfoSrc)
    && /download_limit_mbps/.test(downloadLimitInfoSrc)
    && /t\('speedSourceInherit'\)/.test(downloadLimitInfoSrc)
    && /t\('speedSourceOverride'\)/.test(downloadLimitInfoSrc)
    && /t\('speedSourceDisabled'\)/.test(downloadLimitInfoSrc)
    && /t\('speedSourceOwner'\)/.test(downloadLimitInfoSrc)
    && /t\('speedUnlimited'\)/.test(downloadLimitInfoSrc)
    && /t\('mbpsValue', \{ n: Number\(effective\) \}\)/.test(downloadLimitInfoSrc)
    && /if \(role === 'owner'\)/.test(downloadLimitInfoSrc)
    && /valueText: t\('speedUnlimited'\), sourceText/.test(downloadLimitInfoSrc)],
  ['用户实时速率取自 speed.users 并含分项提示与过期状态',
    /function userLiveSpeed/.test(src) && /speed\.users/.test(src)
    && /entry\.down_bps/.test(src) && /entry\.up_bps/.test(src)
    && /speedBreakdown/.test(src) && /liveSpeedInfo\.stale/.test(src)
    && /speedNotices\.push\(t\('speedStale'\)\)/.test(src)
    && /speedNotices\.push\(t\('speedUnavailable'\)\)/.test(src)
    && /speedStalePrefix/.test(src)],
  ['编辑弹窗限速选项为恢复默认/不限/自定义并展示当前生效值',
    /download_limit_override/.test(userEditFormSrc)
    && /editLimitInheritOpt/.test(userEditFormSrc)
    && /恢复默认/.test(zh.editLimitInheritOpt || '') && /Restore default/.test(en.editLimitInheritOpt || '')
    && /editLimitUnlimitedOpt/.test(userEditFormSrc)
    && /editLimitCustomOpt/.test(userEditFormSrc)
    && /editLimitCurrent/.test(userEditFormSrc)
    && /parseLimitInput\(customLimit, 1, 100, t\('errSpeedLimitRange'\)\)/.test(userEditFormSrc)
    && /formatGb\(user\.quota_gb\)/.test(userEditFormSrc)
    && /maxWidth: '340px'/.test(userEditFormSrc)
    && /S\.modalField/.test(userEditFormSrc)
    && !/S\.fieldWrapWide/.test(userEditFormSrc)],
  ['编辑弹窗 owner 限速只读不限',
    /const isOwner = user\.role === 'owner'/.test(userEditFormSrc)
    && /editLimitOwnerNote/.test(userEditFormSrc)
    && /disabled: true/.test(userEditFormSrc)
    && /editLimitUnlimitedOpt/.test(userEditFormSrc)],
  ['用户编辑顺序提交互斥 PATCH 并处理部分成功', (() => {
    const q = requestQuotaSrc.indexOf('body: { quota_gb: quotaGb }')
    const l = requestQuotaSrc.indexOf('body: { download_limit_mbps: downloadLimit }')
    return q >= 0 && l > q && /quotaApplied = true/.test(requestQuotaSrc)
      && /if \(quotaApplied\) \{[\s\S]{0,160}refreshAfterMutation\(hostName, \{ speed: true \}\)/.test(requestQuotaSrc)
      && /confirmQuotaLine/.test(requestQuotaSrc) && /confirmLimitLine/.test(requestQuotaSrc)
      && /if \(quotaGb !== null\) lines\.push\(t\('hy2RestartWarn'\)\)/.test(requestQuotaSrc)
      && /confirmEditTitle/.test(requestQuotaSrc) && /confirmLimitTitle/.test(requestQuotaSrc)
      && /await refreshAfterMutation\(hostName, \{ speed: true \}\)/.test(requestQuotaSrc)
      && /closeEditor\(\)/.test(requestQuotaSrc)
  })()],
  ['事件 kind speed_limit 翻译为限速',
    /case 'speed_limit': return t\('eventSpeedLimit'\)/.test(src)
    && zh.eventSpeedLimit === '限速' && en.eventSpeedLimit === 'Speed limit'],
  ['界面统一使用实时速率术语且源码与文案不再出现旧术语',
    zh.cardSpeed === '实时速率' && zh.colLiveSpeed === '实时速率'
    && en.cardSpeed === 'Live rate' && en.colLiveSpeed === 'Live rate'
    && zh.speedStalePrefix === '实时速率刷新失败，继续显示上次数据：'
    && en.speedStalePrefix === 'Live rate refresh failed; showing last data:'
    && zh.speedLoading === '等待实时速率采样…'
    && en.speedLoading === 'Waiting for live rate samples…'
    && !src.includes('实时速度') && !/Live speed|live speed/.test(src)
    && !/实时速度/.test(JSON.stringify(zh)) && !/Live speed|live speed/.test(JSON.stringify(en))],
  ['在线明细弹窗接收实时速率与错误并由 Panel 传入', (() => {
    const call = region('h(OnlineDetailModal, {', 'h(ConfirmDialog, {')
    return /function OnlineDetailModal\(\{ t, user, speed, speedError, onClose \}\)/.test(src)
      && /speed: liveSpeed/.test(call) && /speedError/.test(call)
      && /user: onlineDetailUser/.test(call)
      && /const liveSpeed = speed \|\| \(summary && summary\.speed\) \|\| null/.test(src)
  })()],
  ['在线明细速率 helper 集中处理可用性与缺失条目', (() => {
    if (typeof onlineRate !== 'function') return false
    const user = { name: 'alice' }
    const missing = onlineRate(null, user, 'vless', rateT)
    const unavailable = onlineRate(sampleRateSpeed({ available: false }), user, 'vless', rateT)
    const protoUnavailable = onlineRate(sampleRateSpeed({
      protocols: { vless: { available: false }, hysteria2: { available: true } },
    }), user, 'vless', rateT)
    const noEntry = onlineRate(sampleRateSpeed(), { name: 'bob' }, 'vless', rateT)
    const stale = onlineRate(sampleRateSpeed({ stale: true }), user, 'vless', rateT)
    return missing.kind === 'empty' && missing.text === '—'
      && unavailable.kind === 'unavailable' && unavailable.text === '采样不可用'
      && protoUnavailable.kind === 'unavailable' && protoUnavailable.text === '采样不可用'
      && noEntry.kind === 'empty' && noEntry.text === '—'
      && stale.kind === 'value' && stale.stale === true && stale.down === '1 Mbps'
  })()],
  ['在线明细速率 helper 按协议读取用户合计速率且不引用按 IP/实例字段', (() => {
    if (typeof onlineRate !== 'function') return false
    const user = { name: 'alice' }
    const vless = onlineRate(sampleRateSpeed(), user, 'vless', rateT)
    const hy2 = onlineRate(sampleRateSpeed(), user, 'hysteria2', rateT)
    const anytls = onlineRate(sampleRateSpeed(), user, 'anytls', rateT)
    const bpsKeys = [...onlineProtocolRateSrc.matchAll(/'([a-z0-9_]*bps[a-z0-9_]*)'/g)]
      .map((m) => m[1]).sort()
    return vless.kind === 'value' && vless.down === '1 Mbps' && vless.up === '0 bps'
      && vless.text === '↓ 1 Mbps  ↑ 0 bps'
      && hy2.kind === 'value' && hy2.down === '2 Mbps' && hy2.up === '2 Kbps'
      && anytls.kind === 'empty' && anytls.text === '—'
      && JSON.stringify(bpsKeys) === JSON.stringify([
        'hysteria2_down_bps', 'hysteria2_up_bps', 'vless_down_bps', 'vless_up_bps',
      ])
      && /function onlineProtocolRate\(speed, user, protocol, t\)/.test(src)
      && /speed\.available === false/.test(onlineProtocolRateSrc)
      && /protoRaw\.available === false/.test(onlineProtocolRateSrc)
      && /speed\.users/.test(onlineProtocolRateSrc)
      && !/entry\.bps/.test(onlineProtocolRateSrc) && !/entry\.down_bps/.test(onlineProtocolRateSrc)
      && !/entry\.up_bps/.test(onlineProtocolRateSrc)
  })()],
  ['在线明细 VLESS/HY2 表新增实时速率列并显示两行速率', (() => {
    const modal = onlineDetailModalSrc
    return (modal.match(/t\('onlineDetailRate'\)/g) || []).length === 2
      && /const rateHint = t\('onlineDetailRateHint'\)/.test(modal)
      && /onlineProtocolRate\(speed, user, 'vless', t\)/.test(modal)
      && /onlineProtocolRate\(speed, user, 'hysteria2', t\)/.test(modal)
      && /renderRateCell\(vlessRate\)/.test(modal) && /renderRateCell\(hy2Rate\)/.test(modal)
      && /t\('speedDown', \{ rate: rate\.down \}\)/.test(modal)
      && /t\('speedUp', \{ rate: rate\.up \}\)/.test(modal)
      && /style: S\.onlineDetailRate/.test(modal)
      && /onlineDetailRow: \{[\s\S]{0,180}gridTemplateColumns: 'minmax\(0, 1fr\) auto minmax\(96px, auto\)'/.test(src)
  })()],
  ['在线明细弹窗内展示实时速率过期与刷新失败提示', (() => {
    const modal = onlineDetailModalSrc
    return /if \(speed\.available === false\) rateNotices\.push\(t\('speedUnavailable'\)\)/.test(modal)
      && /if \(speed\.stale === true\) rateNotices\.push\(t\('speedStale'\)\)/.test(modal)
      && /if \(speedError\) rateNotices\.push/.test(modal)
      && /speedStalePrefix'\)\} \$\{speedError\}/.test(modal)
      && /rateNotices\.map\(\(line, i\) => h\('div', \{\s*key: `online-rate-notice-\$\{i\}`,\s*style: S\.warnNotice/.test(modal)
  })()],
  ['在线明细说明实时速率按协议合计且不按 IP 或实例拆分', (() => {
    const zhNote = zh.onlineDetailNote || ''
    const enNote = en.onlineDetailNote || ''
    return /实时速率/.test(zhNote) && /协议.*合计速率/.test(zhNote)
      && /不按 IP 或实例拆分/.test(zhNote) && /AnyTLS 不统计/.test(zhNote)
      && /live rate column/i.test(enNote) && /per-user total/i.test(enNote)
      && /not split by IP or instance/i.test(enNote) && /AnyTLS is not counted/i.test(enNote)
      && zh.onlineDetailRate === '实时速率' && en.onlineDetailRate === 'Live rate'
      && /不按 IP 或实例拆分/.test(zh.onlineDetailRateHint || '')
      && /not split by IP or instance/i.test(en.onlineDetailRateHint || '')
  })()],
]

for (const [label, ok] of checks) check(label, ok)

process.exit(failed ? 1 : 0)
