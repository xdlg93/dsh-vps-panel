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
    && /minWidth: '1240px'/.test(src)],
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
  ['不 require 宿主客户端包', !/require\(['"](?!react['"])/.test(src)],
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
]

for (const [label, ok] of checks) check(label, ok)

process.exit(failed ? 1 : 0)
