/**
 * dsh-vps-panel Client 半：侧边栏「VPS 面板」入口 + VPS 状态/用户/设置/事件看板。
 *
 * 数据来自 Host 的 /api/dsh-vps-panel/*，按服务端 refresh_seconds 轮询 summary。
 * 所有写操作都先经过页内确认弹窗；链接默认掩码，显式点击后才显示/复制。
 */
window.__ModuleLoader__.load({
  id: 'dsh-vps-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const API = '/api/dsh-vps-panel'
    const USERNAME_RE = /^[a-z][a-z0-9_-]{1,31}$/
    const GENERAL_MAX_QUOTA_GB = 1024
    const SPEED_POLL_MS = 4000
    // DSH 0.2.1 desktop (Electron 44 / Chromium 152) applies a global
    // superellipse corner-shape; the plugin's bordered cards can pick up a
    // ghost double edge there. Keep our own surfaces on standard round corners.
    const ROUND_CORNER_CSS = '[data-dsh-vps-panel], [data-dsh-vps-panel] *, [data-dsh-vps-panel] *::before, [data-dsh-vps-panel] *::after { corner-shape: round; }'
    const HOST_FIELDS_CSS = '[data-dsh-vps-panel] .dsh-vps-host-fields { grid-template-columns: repeat(4, minmax(0, 1fr)); } @media (max-width: 980px) { [data-dsh-vps-panel] .dsh-vps-host-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); } }'
    const SELECT_FOCUS_CSS = '[data-dsh-vps-panel] .dsh-vps-select-wrap:focus-within, [data-dsh-vps-panel] .dsh-vps-select-wrap[data-open="true"] { border-color: var(--dsw-alias-state-business-primary, #4a7dff) !important; }'

    // In-memory cache survives DSH panel unmount/remount, so re-entering the
    // plugin renders the last data immediately while a background refresh runs.
    const panelCache = {
      hosts: [],
      hostsLoaded: false,
      host: '',
      summaries: {},
      events: {},
      settings: {},
      targets: null,
      credentialsAvailable: false,
      hostDefaults: null,
      hostUsages: {},
    }

    const C = {
      text: 'var(--dsw-alias-label-primary, var(--dsw-alias-text-primary, inherit))',
      secondary: 'var(--dsw-alias-label-secondary, rgba(128,128,128,.6))',
      panelBg: 'var(--dsw-alias-bg-elevated, transparent)',
      modalBg: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, Canvas))',
      border: 'var(--dsw-alias-border-subtle, rgba(128,128,128,.25))',
      borderStrong: 'var(--dsw-alias-border-subtle, rgba(128,128,128,.3))',
      accent: 'var(--dsw-alias-brand-primary, #4a7dff)',
      success: 'var(--dsw-alias-state-success-primary, #22c55e)',
      warn: 'var(--dsw-alias-state-warn-primary, #c07f18)',
      error: 'var(--dsw-alias-state-error-primary, #d64545)',
      idle: 'var(--dsw-alias-state-idle-primary, #9ca3af)',
    }

    const zh = {
      nav: 'VPS',
      title: 'VPS 面板',
      loading: '加载中…',
      refreshing: '刷新中…',
      refresh: '刷新',
      reloadingSettings: '读取中…',
      reloadSettings: '重新读取设置',
      addUser: '新增用户',
      hostInfo: '主机 {host}',
      periodInfo: '周期 {period}（UTC）',
      updatedAt: '更新于 {time}',
      cached: '缓存数据',
      live: '实时数据',
      stalePrefix: '刷新失败，继续显示上次数据：',
      summaryUnavailable: 'VPS 概要暂时不可用，请点击刷新重试。',
      dismiss: '关闭',
      collapse: '收起',
      expand: '展开',
      overviewTitle: '实时概览',

      hostSectionTitle: 'VPS 主机连接',
      hostAdd: '添加主机',
      hostEdit: '编辑主机',
      hostRemove: '删除主机',
      hostRemoveConfirmTitle: '确认删除主机',
      hostRemoveConfirmLine: '删除主机 {host} 后，面板会断开连接并清除本地保存的连接信息和已保存的私钥。',
      hostLabelLabel: '主机名',
      hostAddressLabel: 'VPS 地址',
      hostAddressPlaceholder: 'IP 或域名，例如 203.0.113.10',
      hostPortLabel: 'SSH 端口',
      hostUserLabel: 'SSH 用户',
      hostAgentLabel: 'vpn-agent 路径',
      hostTrafficQuotaLabel: '全局流量配额（T）',
      hostTrafficQuotaHint: '全局流量配额按 vnstat 全部出站流量统计。',
      hostErrTrafficQuota: '全局流量配额必须是 0–100 的数字（单位 T）',
      hostAuthLabel: 'SSH 认证方式',
      authKeyPath: '本机私钥路径',
      authCredential: '粘贴私钥',
      hostKeyPathLabel: '私钥路径',
      hostKeyPathHint: '支持 ~ 展开；留空则使用 ssh 默认密钥或 ssh-agent。',
      hostKeyPathPlaceholder: '~/.ssh/id_ed25519',
      hostPrivateKeyLabel: '私钥内容',
      hostPrivateKeyHint: '只支持无口令私钥；保存在 DSH 凭据中，不写入插件数据目录或日志。',
      hostPrivateKeyExisting: '已保存私钥：{fingerprint}。留空则继续使用当前私钥。',
      hostPrivateKeyPlaceholder: '粘贴 OpenSSH / PEM 私钥',
      hostKeySetupTitle: '如何准备 SSH 密钥',
      hostSetupStep1: '1. 确认 VPS 上已安装 vpn-agent（默认 /usr/local/bin/vpn-agent）。',
      hostSetupStep2: '2. 在 DSH 主机生成 SSH 密钥，并把公钥加入 VPS：',
      hostSetupStep2Hint: '已有私钥可跳过；把命令里的 root 换成你的 SSH 用户。也可以在表单中粘贴私钥，私钥会保存到 DSH 凭据。',
      hostSetupStep3: '3. 点击“添加主机”，填写地址、端口、用户和私钥，先测试连接，再保存。',
      hostUnconfiguredTitle: '尚未连接 VPS 主机',
      hostUnconfiguredBody: '按下面三步准备 SSH 密钥并添加主机，之后面板才会读取 VPS 上的 vpn-agent。',
      hostTest: '测试连接',
      hostTesting: '测试中…',
      hostSave: '保存主机',
      hostSaving: '保存中…',
      hostTestOk: '连接成功：周期 {period}，服务 {active}/3 运行中，用户 {users} 个',
      hostErrAddress: '请填写 VPS 地址',
      hostErrPort: '端口必须是 1–65535 的整数',
      hostErrUser: '请填写 SSH 用户名',
      hostErrKey: '请粘贴 SSH 私钥',
      hostConnectionInfo: 'SSH {user}@{host}:{port} · Agent {agent} · 刷新 {sec} 秒',
      hostAuthKeyPathShort: '私钥路径：{path}',
      hostAuthDefaultKey: '使用 ssh 默认密钥或 ssh-agent',
      hostAuthCredentialShort: '已保存私钥：{fingerprint}',
      hostSourceConfig: '当前连接来自插件配置；可在上方编辑并保存到本机。',
      hostNotConfiguredShort: '尚未连接主机',
      hostCredentialsUnavailable: 'DSH 凭据服务不可用，无法保存粘贴的私钥；请改用本机私钥路径。',
      hostPrivateKeyRequired: '请粘贴 SSH 私钥',
      hostDelete: '删除主机',
      hostOverview: '主机总览',
      hostMonthUsage: '本月用量',
      vnstatUnavailable: '等待 vnstat 统计',
      hostOverviewColHost: '主机',
      hostStatus: '状态',
      hostStatusOk: '正常',
      hostStatusDown: '异常',
      hostUserShort: 'SSH 用户',
      hostAuthColumn: '认证',
      hostAuthTypeCredential: '已保存私钥',
      hostDefaultKeyShort: '默认密钥',
      hostOverviewEmpty: '还没有主机',
      hostNameLabel: '主机名',
      hostErrName: '主机名需为 1–32 位字母、数字或 - _ .，且以字母或数字开头',
      hostRemoveTitle: '确认删除 {name}？',
      hostRemoveDetail: '将删除该主机的本地连接配置、已保存的私钥和通知状态；VPS 上的 vpn-agent 和用户数据不受影响。',
      hostRemoveConfirmBtn: '确认删除',

      cardServices: '服务状态',
      cardSystem: '系统状态',
      cardUsage: '本月用量 / 全局配额',
      cardUsers: '用户 / 在线',
      svcXray: 'Xray',
      svcHysteria: 'Hysteria2',
      svcAnytls: 'AnyTLS',
      svcActive: '运行中',
      svcInactive: '未运行',
      svcUnknown: '未知',
      mem: '内存',
      memAvailTotal: '可用 {avail} / 总计 {total}',
      swapUsed: 'Swap {pct}',
      loadAvg: '负载 {load}',
      uptime: '运行时间 {uptime}',
      uptimeDhm: '{d} 天 {h} 小时 {m} 分钟',
      globalOk: '正常',
      globalWarn: '接近配额',
      globalOver: '超出配额',
      usedOfBudget: '{used} / {budget}',
      usageMeta: '周期 : {period}（UTC） · vnstat 出站',
      enforceHard: '硬限制',
      enforceWarn: '仅告警',
      usersOnline: '{total} 个用户 · 在线用户 {online} · 在线数 {sessions}',
      cardSpeed: '实时速率',
      speedTotal: '合计',
      speedCell: '↓ {down}  ↑ {up}',
      speedDown: '↓ {rate}',
      speedUp: '↑ {rate}',
      speedBreakdown: 'VLESS ↓ {vlessDown} ↑ {vlessUp} · HY2 ↓ {hy2Down} ↑ {hy2Up}',
      speedNotCounted: '不统计',
      speedUnavailable: '采样不可用',
      speedStale: '数据过期',
      speedStalePrefix: '实时速率刷新失败，继续显示上次数据：',
      speedLoading: '等待实时速率采样…',
      speedMeta: '约 {sec} 秒平均 · 更新 {time}',

      usersTitle: '用户与配额',
      hy2RestartNote: '新增、删除、修改配额、启用/停用或重置用户会重启 Hysteria2（约 1 秒），期间所有 HY2 用户会短暂断流；VLESS 不受影响。',
      usersEmpty: '还没有用户。点击「新增用户」创建。',
      colUser: '用户',
      colProtocols: '协议',
      colUsage: '本月用量',
      colQuota: '配额',
      colLimit: '限速',
      colLiveSpeed: '实时速率',
      speedUnlimited: '不限',
      speedSourceInherit: '继承默认',
      speedSourceOverride: '用户覆盖',
      speedSourceOwner: '所有者',
      speedSourceDisabled: '限速关闭',
      mbpsValue: '{n} Mbps',
      limitDescDefault: '恢复默认（{mbps} Mbps）',
      colOnline: '在线数',
      onlineOffline: '离线',
      onlineCell: '{count}（VLESS : {vless}  ·  HY : {hy2}）',
      onlineCellNoBreakdown: '{count}',
      onlineUsersLabel: '在线用户',
      onlineCountLabel: '在线数',
      offlineUsersLabel: '离线',
      onlineMetricNote: '在线数 = VLESS 在线 IP 数 + Hysteria2 客户端实例数',
      onlyOnline: '仅看在线',
      onlineFilterEmpty: '当前没有在线用户。',
      onlineDetailHint: '点击查看在线明细',
      onlineBreakdown: 'VLESS : {vless}  ·  HY : {hy2}',
      cardOnline: '在线 {count}',
      cardMonthUsage: '本月用量',
      onlineDetailTitle: '在线明细：{name}',
      onlineDetailSummary: '在线 {count}（VLESS : {vless}  ·  HY : {hy2}）',
      onlineDetailSummaryNoBreakdown: '在线 {count}',
      onlineDetailMissing: '在线明细不可用：vpn-agent 未返回分项在线数据。',
      onlineVlessTitle: 'VLESS 在线 IP（{count}）',
      onlineHy2Title: 'Hysteria2 在线实例（{count}）',
      detailAvailable: '明细可用',
      detailUnavailable: '明细不可用',
      detailComplete: '明细完整',
      detailIncomplete: '明细不完整',
      onlineVlessUnavailable: 'VLESS 在线计数为 {count}，但 IP 明细不可用（可能使用降级统计），无法显示具体 IP。',
      onlineHy2Unavailable: 'Hysteria2 在线计数为 {count}，但连接明细不可用，无法显示 IP:端口。',
      onlineHy2Incomplete: '在线计数为 {count}，但当前仅重建出 {listed} 个 Hysteria2 实例，缺失 {missing} 个，可能日志缺失或已轮转。',
      onlineHy2IncompleteGeneric: '在线计数为 {count}，当前明细列出 {listed} 个 Hysteria2 实例；明细可能不完整（日志缺失或已轮转）。',
      onlineDetailIp: 'IP',
      onlineDetailLastSeen: '最后活跃',
      onlineDetailAddr: '地址',
      onlineDetailConnectedAt: '连接时间',
      onlineDetailRate: '实时速率',
      onlineDetailRateHint: '该用户此协议的合计速率，不按 IP 或实例拆分；AnyTLS 不统计',
      onlineDetailNoList: '暂无可用明细条目。',
      onlineDetailNote: '说明：VLESS 按唯一公网 IP 计数（同一 NAT 下多设备合并）；Hysteria2 按客户端实例计数（同一设备的多个代理连接算 1）；AnyTLS 不参与在线统计。实时速率列为该用户对应协议的合计速率，不按 IP 或实例拆分；AnyTLS 不统计。',
      colStatus: '状态',
      colActions: '操作',
      roleOwner: '所有者',
      roleGeneral: '通用',
      roleUser: '普通用户',
      usersRoleNote: 'owner 是所有者账号，默认创建，不限额且不可停用或删除；general 是通用共享账号，默认创建，有独立配额，不可删除。',
      protoVless: 'VLESS',
      protoHy2: 'HY2',
      protoAnytls: 'AnyTLS',
      linkAnytls: 'AnyTLS',
      usageDetail: '↑ {up} / ↓ {down}',
      quotaUnlimited: '不限额',
      quotaGbValue: '{gb} GB',
      unitGb: 'GB',
      statusActive: '正常',
      statusDisabled: '已停用',
      statusQuotaBlocked: '配额封禁',
      statusGlobalBlocked: '全局配额限制',
      actLinks: '查看链接',
      actLinksLoading: '读取中…',
      actEdit: '编辑',
      actDisable: '停用',
      actEnable: '启用',
      actReset: '重置当月',
      actDelete: '删除',
      actSave: '保存',
      actCancel: '取消',
      editUserTitle: '编辑用户：{name}',
      quotaRangeHint: '1–{max} GB',
      errQuotaNumber: '配额必须是数字',
      errQuotaRange: '配额必须大于 0 且不超过 {max} GB',
      confirmQuotaTitle: '修改配额：{name}',
      confirmQuotaLine: '将 {name} 的配额从 {from} GB 调整为 {to} GB',
      confirmLimitTitle: '修改限速：{name}',
      confirmLimitLine: '将 {name} 的 VLESS 下载限速从 {from} 调整为 {to}',
      confirmEditTitle: '保存用户修改：{name}',
      editLimitLabel: 'VLESS 下载限速',
      editLimitInheritOpt: '恢复默认（继承 {mbps} Mbps）',
      editLimitUnlimitedOpt: '不限（0）',
      editLimitCustomOpt: '自定义 1–100',
      editLimitCustomHint: '1–100 的整数（Mbps）',
      editLimitCurrent: '当前生效：{value}（{source}）',
      editLimitOwnerNote: 'owner 不限速，且不可编辑。',
      errSpeedLimitRange: '自定义限速必须是 1–100 的整数',
      confirmSave: '确认保存',
      hy2RestartWarn: 'Hysteria2 将重启约 1 秒，所有 HY2 用户会短暂断流。',
      confirmDisableTitle: '停用用户：{name}',
      confirmDisableLine: '停用 {name} 后会断开其当前会话并从配置中移除，可随时重新启用。',
      confirmEnableTitle: '启用用户：{name}',
      confirmEnableLine: '启用 {name} 后会恢复其协议配置并立即执行一次配额检查（超额仍会被封禁）。',
      confirmResetTitle: '重置当月用量：{name}',
      confirmResetLine: '清零 {name} 在 {period}（UTC）的用量；若因配额被封禁会同时解锁。',
      confirmDeleteTitle: '删除用户：{name}',
      confirmDeleteLine: '删除 {name} 会移除其 VLESS/Hysteria2 配置、链接和当月用量记录，此操作不可恢复。',
      close: '关闭',
      confirm: '确认',
      working: '处理中…',
      cancel: '取消',

      addNameLabel: '用户名',
      addNameHint: '格式 ^[a-z][a-z0-9_-]{1,31}$（2–32 位小写字母、数字、_ 或 -，以字母开头）；不能使用 {owner} / {general}。',
      addNamePlaceholder: '例如：alice',
      addQuotaLabel: '配额（GB）',
      addQuotaHint: '默认 {def} GB，最高 {max} GB',
      addProtocolsLabel: '协议',
      addSubmit: '创建用户',
      errUserName: '用户名格式不正确：需为 2–32 位小写字母、数字、_ 或 -，且以字母开头',
      errUserNameReserved: '不能使用保留用户 {name}',
      errProtocolsRequired: '至少选择一个协议',
      addConfirmTitle: '确认新增用户',
      addConfirmUser: '用户名：{name}',
      addConfirmQuota: '配额：{quota} GB',
      addConfirmProtocols: '协议：{protocols}',
      addConfirmButton: '确认创建',
      addSuccessTitle: '已创建用户：{name}',
      addSuccessNote: '请及时保存下面的连接链接；关闭后将不再显示，需要时可在用户列表重新查看。',
      addHysteriaNote: 'Hysteria2 已按需重启（约 1 秒），所有 HY2 用户会短暂断流。',
      linksTitle: '连接链接：{name}',
      linksRole: '角色：{role}',
      linksWarning: '链接包含登录凭据，请勿分享、截图或粘贴到公开渠道。',
      linkVless: 'VLESS',
      linkHysteria: 'Hysteria2',
      linkNotConfigured: '未配置',
      linkMasked: '••••••••••••',
      revealLink: '显示链接',
      hideLink: '隐藏',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败，请手动选择链接复制',
      linksNone: '该用户没有可显示的链接。',

      settingsTitle: '配额设置',
      pluginInfo: 'SSH 主机 {host} · UI 刷新间隔 {sec} 秒',
      agentSectionTitle: 'VPS Agent 设置',
      agentGlobalSection: '全局流量配额',
      agentUserSection: '用户配额',
      agentNeedSummary: 'VPS 概要不可用，无法读取或修改 Agent 设置；请点击刷新重试。',
      agentDefaultQuota: '默认配额（GB）',
      agentMaxQuota: '最高配额（GB）',
      agentGlobalBudget: '全局配额（T）',
      agentGlobalEnforce: '全局配额硬限制',
      agentRangeHint: '1–100 的整数',
      agentBudgetHint: '',
      agentEnforceHint: '开启后达到全局配额时限制非 {owner} 用户；关闭时仅告警。',
      agentSaveNote: '保存后会立即执行一次配额检查，可能移除超额用户的 VLESS 并重启 Hysteria2（约 1 秒）。',
      agentConfirmTitle: '确认保存配额设置',
      agentConfirmRestartNote: '保存后将立即执行配额检查，并可能重启 Hysteria2（约 1 秒）。',
      errAgentDefault: '默认配额必须是 1–100 的整数',
      errAgentMax: '最高配额必须是 1–100 的整数',
      errAgentBudget: '全局配额必须是 0–100 的数值（单位 T）',
      errAgentOrder: '默认配额不能大于最高配额',
      save: '保存',
      saved: '已保存',
      on: '开启',
      off: '关闭',
      notSet: '未设置',
      changeLine: '{field}：{from} → {to}',
      noChanges: '没有变化',
      enforceAction: '立即执行配额检查',
      enforceNote: '立即按当前用量执行一次用户配额检查，可能重启 Hysteria2（约 1 秒）。',
      enforceConfirmTitle: '确认立即执行配额检查',
      enforceConfirmLine: '将立即按当前用量执行用户配额检查，可能移除超额用户并重启 Hysteria2（约 1 秒）。',
      enforceDone: '配额检查完成，变更 {n} 项',

      speedSectionTitle: '限速设置',
      speedEnabled: '限速总开关',
      speedDefaultLabel: '普通用户默认下载（Mbps）',
      speedGeneralLabel: 'general 默认下载（Mbps）',
      speedHy2Label: 'Hysteria2 协议上限（Mbps）',
      speedDefaultHint: '1–100 的整数，默认 20',
      speedGeneralHint: '1–100 的整数，默认 50',
      speedHy2Hint: '0–1000 的整数，默认 100；0 表示协议级不限',
      speedHy2Zero: '0 Mbps（不限）',
      speedDisabledNotice: '限速已关闭（不限速）',
      speedServiceLabel: '限速服务',
      speedServiceInactive: '未运行（{status}）',
      speedSave: '保存限速设置',
      speedConfirmTitle: '确认保存限速设置',
      speedNeedSummary: 'VPS 概要不可用，无法读取或修改限速设置；请点击刷新重试。',
      errSpeedEnabled: '限速总开关必须是布尔值',
      errSpeedDefault: '普通用户默认下载限速必须是 1–100 的整数',
      errSpeedGeneral: 'general 默认下载限速必须是 1–100 的整数',
      errSpeedHy2: 'Hysteria2 协议上限必须是 0–1000 的整数',
      speedNotesTitle: '限速说明',
      speedNoteDownload: '只限下载（服务器→客户端），上传不限。',
      speedNoteVless: 'VLESS 每用户下载限速：同一用户的所有连接共享该下载上限。',
      speedNoteHy2: 'Hysteria2 为协议级共享上限，所有 HY2 用户（含 owner）共享该下载上限。',
      speedNoteAnytls: 'AnyTLS 不统计速度，也不参与限速。',
      speedNoteOff: '总开关关闭时，VLESS 与 Hysteria2 均不限速；原始限速值会保留，重新开启后恢复。',
      speedNoteApply: '修改后约 2 秒生效，无需重启 Xray / Hysteria2。',

      notifySectionTitle: '推送通知',
      notifyUnavailable: '本地通知设置尚未加载，请点击刷新或「重新读取设置」重试。',
      settingsStalePrefix: '设置刷新失败，显示上次数据：',
      dshImUnavailable: 'DSH-IM 不可用，通知暂时无法发送；仍可保存配置。',
      targetsUnavailable: '未检测到可选的 DSH-IM 目标，可手动填写 botId 和 targetId。',
      notifyNotReady: '当前通知未就绪：需要启用通知、配置推送目标，并至少选择一个通知项。',
      notifyEnabled: '启用通知',
      notifyTarget: '推送目标',
      chooseTarget: '请选择推送目标',
      manualTarget: '手动输入…',
      useTargetList: '从列表选择',
      currentTargetOption: '当前：{botId} / {targetId}',
      botIdLabel: 'botId',
      targetIdLabel: 'targetId',
      notifyFormat: '消息格式',
      formatPlain: '纯文本',
      formatMarkdown: 'Markdown',
      notifyThresholds: '阈值通知',
      notifyUser80: '用户配额 ≥ 80%',
      notifyUser100: '用户配额 ≥ 100%',
      notifyGlobal80: '全局配额 ≥ 80%',
      notifyGlobal100: '全局配额 ≥ 100%',
      notifyDigests: '用量简报',
      notifyDaily: '每日简报',
      notifyMonthly: '月度简报',
      digestNote: '每日简报按服务器本地日切分；月度简报按 UTC 自然月（YYYY-MM）切分。',
      notifySave: '保存通知设置',
      notifyConfirmTitle: '确认保存通知设置',
      notifyTest: '发送测试通知',
      notifyTestBusy: '发送测试中…',
      notifyTestHint: '测试通知使用已保存的配置；修改后请先保存。',
      testSent: '测试通知已发送。',
      testQueued: '目标会话当前未激活，测试通知已入队：需要用户先给机器人发消息，消息才会送达，目前尚未送达。',
      testFailed: '测试通知发送失败。',
      testSkipped: '测试通知已跳过。',
      testReason: '原因：{reason}',

      eventsTitle: '事件记录',
      eventsNote: '最近 100 条操作与配额事件，查询更多事件：vpn-agent events --limit 500。',
      eventsEmpty: '暂无事件记录',
      colTime: '时间',
      colKind: '类型',
      colEventUser: '用户',
      colDetail: '详情',
      eventAdd: '新增',
      eventRemove: '删除',
      eventDisable: '停用',
      eventEnable: '启用',
      eventQuota: '配额',
      eventBlock: '封禁',
      eventUnblock: '解封',
      eventReset: '重置',
      eventSettings: '设置',
      eventInit: '初始化',
      eventSpeedLimit: '限速',
    }

    const en = {
      nav: 'VPS',
      title: 'VPS panel',
      loading: 'Loading…',
      refreshing: 'Refreshing…',
      refresh: 'Refresh',
      reloadingSettings: 'Loading…',
      reloadSettings: 'Reload settings',
      addUser: 'Add user',
      hostInfo: 'Host {host}',
      periodInfo: 'Period {period} (UTC)',
      updatedAt: 'Updated {time}',
      cached: 'Cached data',
      live: 'Live data',
      stalePrefix: 'Refresh failed; showing last data:',
      summaryUnavailable: 'VPS summary is unavailable. Refresh to try again.',
      dismiss: 'Dismiss',
      collapse: 'Collapse',
      expand: 'Expand',
      overviewTitle: 'Live overview',

      hostSectionTitle: 'VPS host connection',
      hostAdd: 'Add host',
      hostEdit: 'Edit host',
      hostRemove: 'Delete host',
      hostRemoveConfirmTitle: 'Delete host?',
      hostRemoveConfirmLine: 'Deleting host {host} disconnects the panel and removes the locally saved connection and stored private key.',
      hostLabelLabel: 'Host name',
      hostAddressLabel: 'VPS address',
      hostAddressPlaceholder: 'IP or domain, e.g. 203.0.113.10',
      hostPortLabel: 'SSH port',
      hostUserLabel: 'SSH user',
      hostAgentLabel: 'vpn-agent path',
      hostTrafficQuotaLabel: 'Global traffic quota (T)',
      hostTrafficQuotaHint: 'Global traffic quota uses vnstat all-outbound traffic.',
      hostErrTrafficQuota: 'Global traffic quota must be a number from 0 to 100 (T)',
      hostAuthLabel: 'SSH authentication',
      authKeyPath: 'Local private key path',
      authCredential: 'Paste private key',
      hostKeyPathLabel: 'Private key path',
      hostKeyPathHint: '~ expands to your home directory; leave empty to use the default ssh key or ssh-agent.',
      hostKeyPathPlaceholder: '~/.ssh/id_ed25519',
      hostPrivateKeyLabel: 'Private key',
      hostPrivateKeyHint: 'Passphrase-free keys only. Stored in DSH credentials, never in plugin data or logs.',
      hostPrivateKeyExisting: 'Saved key: {fingerprint}. Leave empty to keep using the current key.',
      hostPrivateKeyPlaceholder: 'Paste an OpenSSH / PEM private key',
      hostKeySetupTitle: 'How to set up the SSH key',
      hostSetupStep1: '1. Confirm vpn-agent is installed on the VPS (default /usr/local/bin/vpn-agent).',
      hostSetupStep2: '2. Generate an SSH key on the DSH host and authorize it on the VPS:',
      hostSetupStep2Hint: 'Skip if you already have a key; replace root with your SSH user. You can also paste a private key in the form; it is stored in DSH credentials.',
      hostSetupStep3: '3. Click “Add host”, fill in the address, port, user and key, test the connection, then save.',
      hostUnconfiguredTitle: 'No VPS host connected yet',
      hostUnconfiguredBody: 'Follow these three steps to prepare an SSH key and add the host; the panel reads vpn-agent on the VPS only after a host is saved.',
      hostTest: 'Test connection',
      hostTesting: 'Testing…',
      hostSave: 'Save host',
      hostSaving: 'Saving…',
      hostTestOk: 'Connected: period {period}, {active}/3 services running, {users} user(s)',
      hostErrAddress: 'Enter the VPS address',
      hostErrPort: 'Port must be an integer from 1 to 65535',
      hostErrUser: 'Enter the SSH user',
      hostErrKey: 'Paste the SSH private key',
      hostConnectionInfo: 'SSH {user}@{host}:{port} · Agent {agent} · refresh {sec}s',
      hostAuthKeyPathShort: 'Private key path: {path}',
      hostAuthDefaultKey: 'Using the default ssh key or ssh-agent',
      hostAuthCredentialShort: 'Saved key: {fingerprint}',
      hostSourceConfig: 'This connection comes from plugin config; edit it above to save it locally.',
      hostNotConfiguredShort: 'No host connected',
      hostCredentialsUnavailable: 'DSH credentials are unavailable, so a pasted private key cannot be saved; use a local key path instead.',
      hostPrivateKeyRequired: 'Paste the SSH private key',
      hostDelete: 'Delete host',
      hostOverview: 'Hosts',
      hostMonthUsage: 'Monthly usage',
      vnstatUnavailable: 'Waiting for vnstat stats',
      hostOverviewColHost: 'Host',
      hostStatus: 'Status',
      hostStatusOk: 'OK',
      hostStatusDown: 'Error',
      hostUserShort: 'SSH user',
      hostAuthColumn: 'Auth',
      hostAuthTypeCredential: 'Saved key',
      hostDefaultKeyShort: 'default key',
      hostOverviewEmpty: 'No hosts yet',
      hostNameLabel: 'Host name',
      hostErrName: 'Host name must be 1–32 letters, digits or - _ ., starting with a letter or digit',
      hostRemoveTitle: 'Delete {name}?',
      hostRemoveDetail: 'Removes this host\'s local connection config, stored private key and notification state. vpn-agent and user data on the VPS are not affected.',
      hostRemoveConfirmBtn: 'Delete',

      cardServices: 'Services',
      cardSystem: 'System',
      cardUsage: 'Monthly usage / Global quota',
      cardUsers: 'Users / Online',
      svcXray: 'Xray',
      svcHysteria: 'Hysteria2',
      svcAnytls: 'AnyTLS',
      svcActive: 'Running',
      svcInactive: 'Stopped',
      svcUnknown: 'Unknown',
      mem: 'Memory',
      memAvailTotal: '{avail} available / {total} total',
      swapUsed: 'Swap {pct}',
      loadAvg: 'Load {load}',
      uptime: 'Uptime {uptime}',
      uptimeDhm: '{d}d {h}h {m}m',
      globalOk: 'OK',
      globalWarn: 'Near quota',
      globalOver: 'Over quota',
      usedOfBudget: '{used} / {budget}',
      usageMeta: 'Period : {period} (UTC) · vnstat outbound',
      enforceHard: 'Hard limit',
      enforceWarn: 'Alert only',
      usersOnline: '{total} users · {online} online users · online count {sessions}',
      cardSpeed: 'Live rate',
      speedTotal: 'Total',
      speedCell: '↓ {down}  ↑ {up}',
      speedDown: '↓ {rate}',
      speedUp: '↑ {rate}',
      speedBreakdown: 'VLESS ↓ {vlessDown} ↑ {vlessUp} · HY2 ↓ {hy2Down} ↑ {hy2Up}',
      speedNotCounted: 'Not counted',
      speedUnavailable: 'Sampling unavailable',
      speedStale: 'Stale data',
      speedStalePrefix: 'Live rate refresh failed; showing last data:',
      speedLoading: 'Waiting for live rate samples…',
      speedMeta: 'About {sec}s average · updated {time}',

      usersTitle: 'Users and quotas',
      hy2RestartNote: 'Adding, removing, changing quota, enabling/disabling, or resetting a user restarts Hysteria2 (about 1 second); all HY2 users briefly disconnect. VLESS is unaffected.',
      usersEmpty: 'No users yet. Click "Add user" to create one.',
      colUser: 'User',
      colProtocols: 'Protocols',
      colUsage: 'Usage',
      colQuota: 'Quota',
      colLimit: 'Speed limit',
      colLiveSpeed: 'Live rate',
      speedUnlimited: 'Unlimited',
      speedSourceInherit: 'Inherits default',
      speedSourceOverride: 'User override',
      speedSourceOwner: 'Owner',
      speedSourceDisabled: 'Speed limits off',
      mbpsValue: '{n} Mbps',
      limitDescDefault: 'Restore default ({mbps} Mbps)',
      colOnline: 'Online count',
      onlineOffline: 'Offline',
      onlineCell: '{count} (VLESS : {vless}  ·  HY : {hy2})',
      onlineCellNoBreakdown: '{count}',
      onlineUsersLabel: 'Online users',
      onlineCountLabel: 'Online count',
      offlineUsersLabel: 'Offline',
      onlineMetricNote: 'Online count = unique VLESS online IPs + Hysteria2 client instances',
      onlyOnline: 'Online only',
      onlineFilterEmpty: 'No users are online.',
      onlineDetailHint: 'Click to view online details',
      onlineBreakdown: 'VLESS : {vless}  ·  HY : {hy2}',
      cardOnline: 'Online {count}',
      cardMonthUsage: 'Monthly usage',
      onlineDetailTitle: 'Online details: {name}',
      onlineDetailSummary: 'Online {count} (VLESS : {vless}  ·  HY : {hy2})',
      onlineDetailSummaryNoBreakdown: 'Online {count}',
      onlineDetailMissing: 'Online details are unavailable: vpn-agent did not return detailed online data.',
      onlineVlessTitle: 'VLESS online IPs ({count})',
      onlineHy2Title: 'Hysteria2 online instances ({count})',
      detailAvailable: 'Details available',
      detailUnavailable: 'Details unavailable',
      detailComplete: 'Details complete',
      detailIncomplete: 'Details incomplete',
      onlineVlessUnavailable: 'VLESS reports {count} online, but the IP detail API is unavailable (possibly fallback counting); specific IPs cannot be shown.',
      onlineHy2Unavailable: 'Hysteria2 reports {count} online, but connection details are unavailable; IP:port entries cannot be shown.',
      onlineHy2Incomplete: 'Online count is {count}, but only {listed} Hysteria2 instances were reconstructed ({missing} missing); logs may be missing or rotated.',
      onlineHy2IncompleteGeneric: 'Online count is {count}, but only {listed} Hysteria2 instances are listed; details may be incomplete (logs missing or rotated).',
      onlineDetailIp: 'IP',
      onlineDetailLastSeen: 'Last seen',
      onlineDetailAddr: 'Address',
      onlineDetailConnectedAt: 'Connected at',
      onlineDetailRate: 'Live rate',
      onlineDetailRateHint: 'Per-user total for this protocol, not split by IP or instance; AnyTLS is not counted',
      onlineDetailNoList: 'No detail entries available.',
      onlineDetailNote: 'Note: VLESS counts unique public IPs (multiple devices behind the same NAT count once); Hysteria2 counts client instances (multiple proxy connections from one device count once); AnyTLS is not included in online counts. The live rate column shows the per-user total for the corresponding protocol, not split by IP or instance; AnyTLS is not counted.',
      colStatus: 'Status',
      colActions: 'Actions',
      roleOwner: 'Owner',
      roleGeneral: 'General',
      roleUser: 'User',
      usersRoleNote: 'owner is the owner account, created by default, unlimited and cannot be disabled or deleted; general is a shared account, created by default, with its own quota and cannot be deleted.',
      protoVless: 'VLESS',
      protoHy2: 'HY2',
      protoAnytls: 'AnyTLS',
      linkAnytls: 'AnyTLS',
      usageDetail: '↑ {up} / ↓ {down}',
      quotaUnlimited: 'Unlimited',
      quotaGbValue: '{gb} GB',
      unitGb: 'GB',
      statusActive: 'Active',
      statusDisabled: 'Disabled',
      statusQuotaBlocked: 'Quota blocked',
      statusGlobalBlocked: 'Global quota blocked',
      actLinks: 'Links',
      actLinksLoading: 'Loading…',
      actEdit: 'Edit',
      actDisable: 'Disable',
      actEnable: 'Enable',
      actReset: 'Reset usage',
      actDelete: 'Delete',
      actSave: 'Save',
      actCancel: 'Cancel',
      editUserTitle: 'Edit user: {name}',
      quotaRangeHint: '1–{max} GB',
      errQuotaNumber: 'Quota must be a number',
      errQuotaRange: 'Quota must be greater than 0 and at most {max} GB',
      confirmQuotaTitle: 'Change quota: {name}',
      confirmQuotaLine: 'Change quota for {name} from {from} GB to {to} GB',
      confirmLimitTitle: 'Change speed limit: {name}',
      confirmLimitLine: 'Change VLESS download limit for {name} from {from} to {to}',
      confirmEditTitle: 'Save user changes: {name}',
      editLimitLabel: 'VLESS download limit',
      editLimitInheritOpt: 'Restore default (inherit {mbps} Mbps)',
      editLimitUnlimitedOpt: 'Unlimited (0)',
      editLimitCustomOpt: 'Custom 1–100',
      editLimitCustomHint: 'Integer 1–100 (Mbps)',
      editLimitCurrent: 'Current effective: {value} ({source})',
      editLimitOwnerNote: 'Owner is unlimited and cannot be edited.',
      errSpeedLimitRange: 'Custom limit must be an integer from 1 to 100',
      confirmSave: 'Save',
      hy2RestartWarn: 'Hysteria2 restarts for about 1 second; all HY2 users briefly disconnect.',
      confirmDisableTitle: 'Disable user: {name}',
      confirmDisableLine: 'Disabling {name} disconnects current sessions and removes the user from configuration; you can enable it again later.',
      confirmEnableTitle: 'Enable user: {name}',
      confirmEnableLine: 'Enabling {name} restores protocol configuration and runs an immediate quota check (an over-quota user stays blocked).',
      confirmResetTitle: 'Reset monthly usage: {name}',
      confirmResetLine: 'Reset usage for {name} in {period} (UTC); a quota-blocked user is unblocked.',
      confirmDeleteTitle: 'Delete user: {name}',
      confirmDeleteLine: 'Deleting {name} removes its VLESS/Hysteria2 configuration, links, and monthly usage record. This cannot be undone.',
      close: 'Close',
      confirm: 'Confirm',
      working: 'Working…',
      cancel: 'Cancel',

      addNameLabel: 'Username',
      addNameHint: 'Pattern ^[a-z][a-z0-9_-]{1,31}$ (2–32 lowercase letters, digits, _ or -, starting with a letter); {owner} / {general} are reserved.',
      addNamePlaceholder: 'e.g. alice',
      addQuotaLabel: 'Quota (GB)',
      addQuotaHint: 'Default {def} GB, maximum {max} GB',
      addProtocolsLabel: 'Protocols',
      addSubmit: 'Create user',
      errUserName: 'Invalid username: 2–32 lowercase letters, digits, _ or -, starting with a letter',
      errUserNameReserved: 'Reserved name cannot be used: {name}',
      errProtocolsRequired: 'Select at least one protocol',
      addConfirmTitle: 'Confirm new user',
      addConfirmUser: 'Username: {name}',
      addConfirmQuota: 'Quota: {quota} GB',
      addConfirmProtocols: 'Protocols: {protocols}',
      addConfirmButton: 'Create',
      addSuccessTitle: 'User created: {name}',
      addSuccessNote: 'Save these connection links now; they are cleared when closed and can be viewed again from the user list.',
      addHysteriaNote: 'Hysteria2 restarted as needed (about 1 second); all HY2 users briefly disconnect.',
      linksTitle: 'Connection links: {name}',
      linksRole: 'Role: {role}',
      linksWarning: 'Links contain login credentials. Do not share, screenshot, or paste them in public places.',
      linkVless: 'VLESS',
      linkHysteria: 'Hysteria2',
      linkNotConfigured: 'Not configured',
      linkMasked: '••••••••••••',
      revealLink: 'Show link',
      hideLink: 'Hide',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed; select and copy the link manually',
      linksNone: 'No links available for this user.',

      settingsTitle: 'Quota settings',
      pluginInfo: 'SSH host {host} · UI refreshes every {sec}s',
      agentSectionTitle: 'VPS Agent settings',
      agentGlobalSection: 'Global traffic quota',
      agentUserSection: 'User quotas',
      agentNeedSummary: 'VPS summary is unavailable; agent settings cannot be read or changed. Refresh to try again.',
      agentDefaultQuota: 'Default quota (GB)',
      agentMaxQuota: 'Max quota (GB)',
      agentGlobalBudget: 'Global quota (T)',
      agentGlobalEnforce: 'Enforce global quota',
      agentRangeHint: 'Integer from 1 to 100',
      agentBudgetHint: '',
      agentEnforceHint: 'When on, reaching the global quota limits non-{owner} users; when off, alerts only.',
      agentSaveNote: 'Saving runs an immediate quota check; over-quota users may lose VLESS access and Hysteria2 restarts (about 1 second).',
      agentConfirmTitle: 'Confirm quota settings',
      agentConfirmRestartNote: 'Saving runs an immediate quota check and may restart Hysteria2 (about 1 second).',
      errAgentDefault: 'Default quota must be an integer from 1 to 100',
      errAgentMax: 'Max quota must be an integer from 1 to 100',
      errAgentBudget: 'Global quota must be a number from 0 to 100 (T)',
      errAgentOrder: 'Default quota cannot exceed max quota',
      save: 'Save',
      saved: 'Saved',
      on: 'On',
      off: 'Off',
      notSet: 'Not set',
      changeLine: '{field}: {from} → {to}',
      noChanges: 'No changes',
      enforceAction: 'Run quota check now',
      enforceNote: 'Runs one user-quota check against current usage; Hysteria2 may restart (about 1 second).',
      enforceConfirmTitle: 'Confirm quota check',
      enforceConfirmLine: 'User quotas are checked against current usage immediately; over-quota users may be removed and Hysteria2 may restart (about 1 second).',
      enforceDone: 'Quota check finished with {n} change(s)',

      speedSectionTitle: 'Speed limits',
      speedEnabled: 'Speed limits switch',
      speedDefaultLabel: 'Default user download (Mbps)',
      speedGeneralLabel: 'general download (Mbps)',
      speedHy2Label: 'Hysteria2 protocol cap (Mbps)',
      speedDefaultHint: 'Integer 1–100, default 20',
      speedGeneralHint: 'Integer 1–100, default 50',
      speedHy2Hint: 'Integer 0–1000, default 100; 0 means unlimited at protocol level',
      speedHy2Zero: '0 Mbps (unlimited)',
      speedDisabledNotice: 'Speed limits are off (unlimited)',
      speedServiceLabel: 'Speed limit service',
      speedServiceInactive: 'Not running ({status})',
      speedSave: 'Save speed limits',
      speedConfirmTitle: 'Confirm speed limit settings',
      speedNeedSummary: 'VPS summary is unavailable; speed limit settings cannot be read or changed. Refresh to try again.',
      errSpeedEnabled: 'Speed limits switch must be a boolean',
      errSpeedDefault: 'Default download limit must be an integer from 1 to 100',
      errSpeedGeneral: 'general download limit must be an integer from 1 to 100',
      errSpeedHy2: 'Hysteria2 protocol cap must be an integer from 0 to 1000',
      speedNotesTitle: 'Speed limit notes',
      speedNoteDownload: 'Download only (server → client); upload is unlimited.',
      speedNoteVless: 'VLESS limits each user: all connections from the same user share the download cap.',
      speedNoteHy2: 'Hysteria2 uses one shared protocol-level cap for all HY2 users, including owner.',
      speedNoteAnytls: 'AnyTLS speed is not counted and is not limited.',
      speedNoteOff: 'When the switch is off, VLESS and Hysteria2 are both unlimited; saved values are kept and restored when re-enabled.',
      speedNoteApply: 'Changes take effect in about 2 seconds; Xray and Hysteria2 do not restart.',

      notifySectionTitle: 'Push notifications',
      notifyUnavailable: 'Local notification settings have not loaded. Refresh or use "Reload settings" to try again.',
      settingsStalePrefix: 'Settings refresh failed; showing last data:',
      dshImUnavailable: 'DSH-IM unavailable; notifications cannot be sent right now, but settings can still be saved.',
      targetsUnavailable: 'No DSH-IM targets detected; enter botId and targetId manually.',
      notifyNotReady: 'Notifications are not ready: enable notifications, set a target, and select at least one notification.',
      notifyEnabled: 'Enable notifications',
      notifyTarget: 'Delivery target',
      chooseTarget: 'Choose a target',
      manualTarget: 'Enter manually…',
      useTargetList: 'Choose from list',
      currentTargetOption: 'Current: {botId} / {targetId}',
      botIdLabel: 'botId',
      targetIdLabel: 'targetId',
      notifyFormat: 'Message format',
      formatPlain: 'Plain text',
      formatMarkdown: 'Markdown',
      notifyThresholds: 'Threshold alerts',
      notifyUser80: 'User quota ≥ 80%',
      notifyUser100: 'User quota ≥ 100%',
      notifyGlobal80: 'Global quota ≥ 80%',
      notifyGlobal100: 'Global quota ≥ 100%',
      notifyDigests: 'Usage digests',
      notifyDaily: 'Daily digest',
      notifyMonthly: 'Monthly digest',
      digestNote: 'Daily digests use the server local day; monthly digests use the UTC calendar month (YYYY-MM).',
      notifySave: 'Save notifications',
      notifyConfirmTitle: 'Confirm notification settings',
      notifyTest: 'Send test notification',
      notifyTestBusy: 'Sending test…',
      notifyTestHint: 'The test uses the saved settings; save changes first.',
      testSent: 'Test notification sent.',
      testQueued: 'The target chat is inactive, so the test notification is queued. It is not delivered until the user messages the bot.',
      testFailed: 'Test notification failed.',
      testSkipped: 'Test notification was skipped.',
      testReason: 'Reason: {reason}',

      eventsTitle: 'Events',
      eventsNote: 'Latest 100 operations and quota events; query more events: vpn-agent events --limit 500.',
      eventsEmpty: 'No events yet',
      colTime: 'Time',
      colKind: 'Kind',
      colEventUser: 'User',
      colDetail: 'Detail',
      eventAdd: 'Add',
      eventRemove: 'Remove',
      eventDisable: 'Disable',
      eventEnable: 'Enable',
      eventQuota: 'Quota',
      eventBlock: 'Block',
      eventUnblock: 'Unblock',
      eventReset: 'Reset',
      eventSettings: 'Settings',
      eventInit: 'Init',
      eventSpeedLimit: 'Speed limit',
    }

    const S = {
      wrap: {
        display: 'flex', flexDirection: 'column', gap: '18px',
        padding: '20px 24px 48px', height: '100%', overflowY: 'auto',
        fontSize: '13px', color: C.text, boxSizing: 'border-box',
        width: '100%', maxWidth: '100%',
      },
      header: { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' },
      h1: { margin: 0, fontSize: '17px', fontWeight: 600, color: C.text },
      metaRow: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center' },
      sub: { fontSize: '12px', color: C.secondary },
      small: { fontSize: '11px', color: C.secondary, marginTop: '4px', lineHeight: 1.5 },
      row: { display: 'flex', gap: '12px', flexWrap: 'wrap' },
      card: {
        flex: '1 1 200px', minWidth: '170px', maxWidth: '100%',
        border: `1px solid ${C.border}`, borderRadius: '10px', padding: '12px 14px',
        background: C.panelBg, boxSizing: 'border-box',
      },
      cardLabel: { fontSize: '12px', color: C.secondary, marginBottom: '6px' },
      cardHeader: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' },
      cardLine: { fontSize: '11px', color: C.secondary, marginTop: '4px', lineHeight: 1.5, wordBreak: 'break-word' },
      serviceRow: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, padding: '2px 0' },
      big: { fontSize: '22px', fontWeight: 600, lineHeight: 1.2, color: C.text },
      bigUnit: { fontSize: '13px', fontWeight: 400, color: C.secondary },
      panel: {
        display: 'flex', flexDirection: 'column', gap: '10px',
        border: `1px solid ${C.border}`, borderRadius: '10px', padding: '14px 16px',
        background: C.panelBg, minWidth: 0, boxSizing: 'border-box', maxWidth: '100%',
      },
      panelHeader: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', minWidth: 0 },
      sectionTitle: { fontSize: '13px', fontWeight: 600, margin: 0, color: C.text },
      subTitle: { fontSize: '12px', fontWeight: 600, color: C.secondary, marginTop: '2px' },
      divider: { height: '1px', margin: '6px 0', background: C.border },
      tableWrap: { width: '100%', minWidth: 0, overflowX: 'auto', WebkitOverflowScrolling: 'touch' },
      usersScroll: { maxHeight: 'min(460px, 60vh)', overflowY: 'auto', paddingRight: '2px' },
      codeBlock: {
        margin: 0, padding: '8px 10px', borderRadius: '6px', fontSize: '11px', lineHeight: 1.65,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        background: 'rgba(128,128,128,.12)', color: C.text,
        whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxWidth: '100%', boxSizing: 'border-box',
      },
      keyTextarea: {
        width: '100%', minHeight: '96px', resize: 'vertical', boxSizing: 'border-box',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px', lineHeight: 1.5,
      },
      details: { fontSize: '12px', color: C.secondary },
      summary: { cursor: 'pointer', fontSize: '12px', color: C.secondary, userSelect: 'none' },
      table: { width: '100%', minWidth: '640px', borderCollapse: 'collapse', fontSize: '12px' },
      th: {
        textAlign: 'left', padding: '6px 8px', color: C.secondary, fontWeight: 500,
        borderBottom: `1px solid ${C.border}`, whiteSpace: 'nowrap',
      },
      td: { padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,.12)', verticalAlign: 'middle' },
      tdWrap: {
        padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,.12)', verticalAlign: 'top',
        whiteSpace: 'normal', wordBreak: 'break-word', overflowWrap: 'anywhere', minWidth: '200px',
      },
      btn: {
        padding: '5px 12px', borderRadius: '7px', fontSize: '12px', cursor: 'pointer',
        border: `1px solid ${C.borderStrong}`, background: C.panelBg, color: 'inherit',
        fontFamily: 'inherit', lineHeight: 1.4, whiteSpace: 'nowrap',
      },
      btnSm: {
        padding: '2px 8px', borderRadius: '6px', fontSize: '11px', cursor: 'pointer',
        border: `1px solid ${C.borderStrong}`, background: 'transparent', color: 'inherit',
        fontFamily: 'inherit', lineHeight: 1.4, whiteSpace: 'nowrap',
      },
      btnPrimary: { fontWeight: 600 },
      btnDanger: { borderColor: C.error, color: C.error, fontWeight: 600 },
      btnDisabled: { opacity: 0.5, cursor: 'default' },
      btnRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      input: {
        padding: '3px 6px', borderRadius: '6px', fontSize: '12px',
        border: `1px solid ${C.borderStrong}`, background: 'transparent', color: 'inherit',
        fontFamily: 'inherit', boxSizing: 'border-box', maxWidth: '100%',
      },
      selectWrap: {
        position: 'relative', display: 'flex', alignItems: 'center',
        width: '100%', minWidth: 0, maxWidth: '100%',
        border: `1px solid ${C.borderStrong}`, borderRadius: '7px', background: 'transparent',
        boxSizing: 'border-box',
        backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23868a92' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
        backgroundRepeat: 'no-repeat',
        backgroundPosition: 'right 8px center',
        backgroundSize: '10px 6px',
      },
      select: {
        display: 'flex', alignItems: 'center', flex: '1 1 auto', width: '100%', minWidth: 0,
        padding: '3px 26px 3px 8px', fontSize: '12px', lineHeight: '14px',
        border: 'none', borderRadius: 'inherit', background: 'transparent', color: 'inherit',
        fontFamily: 'inherit', boxSizing: 'border-box', maxWidth: '100%',
        outline: 'none', userSelect: 'none', whiteSpace: 'nowrap',
      },
      selectMenu: {
        position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 60,
        display: 'flex', flexDirection: 'column', gap: '2px', padding: '4px',
        background: C.modalBg, border: `1px solid ${C.border}`, borderRadius: '8px',
        boxShadow: '0 8px 24px rgba(0,0,0,.18)', boxSizing: 'border-box', minWidth: 0,
        maxHeight: '220px', overflowY: 'auto',
      },
      selectOption: {
        display: 'flex', alignItems: 'center', width: '100%', minWidth: 0,
        padding: '5px 8px', borderRadius: '5px', fontSize: '12px', lineHeight: '16px',
        color: C.text, background: 'transparent', cursor: 'pointer', textAlign: 'left',
        whiteSpace: 'normal', overflowWrap: 'anywhere', boxSizing: 'border-box',
      },
      selectOptionActive: { background: 'rgba(128,128,128,.14)' },
      fieldLabel: { fontSize: '12px', color: C.secondary },
      fieldWrap: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '0 1 140px', minWidth: '120px' },
      fieldWrapWide: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 160px', minWidth: 0 },
      notifyColumns: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
        gap: '12px', alignItems: 'stretch', minWidth: 0,
      },
      notifyTargetField: {
        display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0,
      },
      notifyFormatField: {
        display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0,
      },
      notifyGroup: {
        display: 'flex', flexDirection: 'column', gap: '6px',
        minWidth: 0, padding: '10px 12px',
        border: `1px solid ${C.border}`, borderRadius: '8px',
        background: 'rgba(128,128,128,.04)', boxSizing: 'border-box',
      },
      notifyGroupTitle: { fontSize: '11px', fontWeight: 600, color: C.secondary, lineHeight: 1.4 },
      notifyThresholdGrid: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
        gap: '6px 14px', alignItems: 'center', minWidth: 0,
      },
      speedGrid: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
        gap: '10px 14px', alignItems: 'start', minWidth: 0,
      },
      speedField: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
      onlineUserGrid: { display: 'flex', gap: '12px', flexWrap: 'wrap', minWidth: 0 },
      onlineUserCard: {
        flex: '1 1 200px', minWidth: '170px', maxWidth: '100%',
        display: 'flex', flexDirection: 'column', gap: '6px',
        padding: '10px 12px', border: `1px solid ${C.border}`, borderRadius: '8px',
        background: 'rgba(128,128,128,.03)', boxSizing: 'border-box',
      },
      onlineUserCardOnline: { borderColor: 'rgba(34,197,94,.4)' },
      onlineUserCardHeader: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 },
      onlineUserButton: {
        display: 'inline-flex', alignItems: 'center', gap: '6px', alignSelf: 'flex-start',
        padding: 0, border: 'none', background: 'transparent', color: 'inherit',
        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
      },
      onlineUserOffline: { display: 'inline-flex', alignItems: 'center', gap: '6px', alignSelf: 'flex-start' },
      onlineUserBreakdown: { fontSize: '11px', color: C.secondary, lineHeight: 1.4 },
      onlineUserUsage: { display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '2px', minWidth: 0 },
      onlineUserUsageLabel: { fontSize: '11px', color: C.secondary },
      onlineUserUsageValue: { fontSize: '15px', fontWeight: 600, lineHeight: 1.2 },
      onlineUserUsageDetail: { fontSize: '11px', color: C.secondary },
      usersOnlineSummary: {
        display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px',
        border: `1px solid ${C.border}`, borderRadius: '8px', background: 'rgba(128,128,128,.04)',
        minWidth: 0, boxSizing: 'border-box',
      },
      usersOnlineSummaryTop: {
        display: 'flex', alignItems: 'center', gap: '8px 18px', flexWrap: 'wrap', minWidth: 0,
      },
      onlineStat: { display: 'inline-flex', alignItems: 'baseline', gap: '6px', whiteSpace: 'nowrap' },
      onlineStatLabel: { fontSize: '11px', color: C.secondary },
      onlineStatValue: { fontSize: '14px', fontWeight: 700, lineHeight: 1.1 },
      onlineLink: {
        display: 'inline-flex', alignItems: 'center', gap: '5px', padding: 0, border: 'none',
        background: 'transparent', fontFamily: 'inherit', fontSize: '12px', color: C.success,
        cursor: 'pointer', textAlign: 'left', whiteSpace: 'nowrap',
        textDecorationLine: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '3px',
      },
      onlineDetailSection: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
      onlineDetailHeader: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 },
      onlineDetailTable: {
        display: 'flex', flexDirection: 'column', border: `1px solid ${C.border}`,
        borderRadius: '8px', overflow: 'hidden', minWidth: 0,
      },
      onlineDetailRow: {
        display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(96px, auto)', gap: '8px',
        alignItems: 'center', padding: '7px 9px', fontSize: '11px',
        borderBottom: '1px solid rgba(128,128,128,.12)', minWidth: 0,
      },
      onlineDetailHeadRow: { color: C.secondary, fontWeight: 500, background: 'rgba(128,128,128,.04)' },
      onlineDetailTime: { color: C.secondary, whiteSpace: 'nowrap', fontSize: '11px' },
      onlineDetailRateHead: { textAlign: 'right', whiteSpace: 'nowrap' },
      onlineDetailRate: {
        display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '1px',
        textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
        fontSize: '11px', lineHeight: 1.35, minWidth: 0,
      },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px', wordBreak: 'break-all' },
      checkLabel: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', minWidth: 0 },
      checkRow: { display: 'flex', gap: '8px 16px', flexWrap: 'wrap', alignItems: 'center' },
      badge: (color) => ({
        display: 'inline-block', padding: '1px 7px', borderRadius: '999px', fontSize: '11px',
        lineHeight: 1.5, whiteSpace: 'nowrap',
        background: 'rgba(128,128,128,.14)', color: color || C.secondary,
      }),
      bar: {
        height: '4px', borderRadius: '2px', background: 'rgba(128,128,128,.2)',
        marginTop: '5px', overflow: 'hidden', width: '100%',
      },
      barFill: (pct, tone) => ({
        height: '100%', width: `${Math.min(100, Math.max(0, Number(pct) || 0))}%`,
        minWidth: (Number(pct) || 0) > 0 ? '2px' : '0',
        background: tone || C.accent,
      }),
      errorNotice: {
        padding: '8px 12px', borderRadius: '8px', fontSize: '12px', lineHeight: 1.5,
        background: 'rgba(214,69,69,.12)', color: C.error, border: '1px solid rgba(214,69,69,.25)',
        wordBreak: 'break-word', overflowWrap: 'anywhere', minWidth: 0,
      },
      warnNotice: {
        padding: '8px 12px', borderRadius: '8px', fontSize: '12px', lineHeight: 1.5,
        background: 'rgba(192,127,24,.12)', color: C.warn, border: '1px solid rgba(192,127,24,.25)',
        wordBreak: 'break-word', overflowWrap: 'anywhere', minWidth: 0,
      },
      successNotice: {
        padding: '8px 12px', borderRadius: '8px', fontSize: '12px', lineHeight: 1.5,
        background: 'rgba(34,197,94,.12)', color: C.success, border: '1px solid rgba(34,197,94,.25)',
        wordBreak: 'break-word', minWidth: 0,
      },
      empty: { padding: '14px 8px', textAlign: 'center', color: C.secondary, fontSize: '12px' },
      overlay: {
        position: 'fixed', top: 0, right: 0, bottom: 0, left: 0,
        background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center',
        justifyContent: 'center', padding: '16px', boxSizing: 'border-box', zIndex: 1000,
      },
      dialog: {
        width: '100%', maxWidth: '520px', maxHeight: '86vh', overflowY: 'auto',
        background: C.modalBg, color: C.text,
        border: '1px solid var(--dsw-alias-border-strong, #94a3b8)',
        borderRadius: '10px', padding: '14px 16px', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', gap: '12px',
        boxShadow: '0 12px 32px rgba(0,0,0,.28)', fontFamily: 'inherit', fontSize: '13px',
      },
      modalTitle: { fontSize: '14px', fontWeight: 600, color: C.text, margin: 0, wordBreak: 'break-word' },
      modalBody: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 },
      modalField: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
      modalActions: { display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' },
      confirmLine: { fontSize: '12px', lineHeight: 1.6, color: C.text, wordBreak: 'break-word', overflowWrap: 'anywhere' },
      linkBox: {
        padding: '7px 9px', borderRadius: '6px', fontSize: '11px', lineHeight: 1.5,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        background: 'rgba(128,128,128,.12)', color: C.text,
        wordBreak: 'break-all', overflowWrap: 'anywhere', maxWidth: '100%',
      },
      linkRow: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 },
      linkHeader: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      quotaLine: { display: 'flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap' },
      quotaBar: { width: '64px', marginTop: 0, flexShrink: 0 },
      inlineCell: { display: 'flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap' },
      rowActions: { display: 'flex', gap: '4px', flexWrap: 'nowrap', maxWidth: 'none', alignItems: 'center' },
      actionBtn: { minWidth: '76px', padding: '2px 4px', textAlign: 'center' },
    }

    function btnStyle(kind, disabled) {
      let base
      if (kind === 'sm') base = { ...S.btnSm }
      else if (kind === 'smPrimary') base = { ...S.btnSm, ...S.btnPrimary }
      else if (kind === 'smDanger') base = { ...S.btnSm, ...S.btnDanger }
      else if (kind === 'primary') base = { ...S.btn, ...S.btnPrimary }
      else if (kind === 'danger') base = { ...S.btn, ...S.btnDanger }
      else base = { ...S.btn }
      return disabled ? { ...base, ...S.btnDisabled } : base
    }

    /**
     * Use an ordinary-element dropdown instead of a native <select>: WebKit can
     * repaint a focused native select over its own border until it blurs, and
     * our border has to stay visible while the option list is open or focused.
     */
    function selectControl(props, ...children) {
      return h(SelectControl, { ...(props || {}), children })
    }

    function optionText(node) {
      if (node === null || node === undefined || typeof node === 'boolean') return ''
      if (Array.isArray(node)) return node.map(optionText).join('')
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (node.props) return optionText(node.props.children)
      return ''
    }

    function collectOptions(children, out = []) {
      for (const child of children) {
        if (child === null || child === undefined || typeof child === 'boolean') continue
        if (Array.isArray(child)) { collectOptions(child, out); continue }
        if (typeof child !== 'object') continue
        if (child.type === 'option') {
          const p = child.props || {}
          const value = p.value === undefined || p.value === null ? '' : String(p.value)
          out.push({
            value,
            label: optionText(p.children) || value,
            disabled: Boolean(p.disabled),
          })
          continue
        }
        if (child.props && child.props.children !== undefined) {
          const nested = Array.isArray(child.props.children) ? child.props.children : [child.props.children]
          collectOptions(nested, out)
        }
      }
      return out
    }

    function SelectControl(props) {
      const { style, value, disabled, onChange, children } = props || {}
      const s = style || {}
      const finalOpacity = s.opacity !== undefined ? s.opacity : (disabled === true ? 0.6 : 1)
      const options = collectOptions(Array.isArray(children) ? children : [children])
      const selectedIndex = options.findIndex((opt) => opt.value === String(value))
      const selected = selectedIndex >= 0 ? options[selectedIndex] : options[0]
      const [open, setOpen] = React.useState(false)
      const [activeIndex, setActiveIndex] = React.useState(selectedIndex >= 0 ? selectedIndex : 0)
      const rootRef = React.useRef(null)
      const triggerRef = React.useRef(null)

      React.useEffect(() => {
        if (disabled) setOpen(false)
      }, [disabled])

      React.useEffect(() => {
        if (!open) return undefined
        const outside = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
          if (triggerRef.current && triggerRef.current.focus) triggerRef.current.focus()
        }
        document.addEventListener('pointerdown', outside, true)
        document.addEventListener('focusin', outside)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', outside, true)
          document.removeEventListener('focusin', outside)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      const choose = (opt) => {
        if (!opt || opt.disabled) return
        setOpen(false)
        if (typeof onChange === 'function') onChange({ target: { value: opt.value } })
      }

      const openMenu = () => {
        if (disabled) return
        setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0)
        setOpen(true)
      }

      const onTriggerClick = () => {
        if (disabled) return
        if (open) setOpen(false)
        else openMenu()
      }

      const onTriggerKeyDown = (event) => {
        if (disabled) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!open) { openMenu(); return }
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setActiveIndex((index) => {
            if (options.length === 0) return 0
            return (index + delta + options.length) % options.length
          })
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          if (open) choose(options[activeIndex])
          else openMenu()
          return
        }
        if (event.key === 'Tab') setOpen(false)
      }

      return h('div', {
        ref: rootRef,
        className: 'dsh-vps-select-wrap',
        'data-dsh-vps-select': 'custom',
        'data-open': open ? 'true' : 'false',
        style: { ...S.selectWrap, opacity: finalOpacity },
      },
        h('div', {
          ref: triggerRef,
          role: 'button',
          tabIndex: disabled ? -1 : 0,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          'aria-disabled': disabled ? 'true' : 'false',
          className: 'dsh-vps-select-trigger',
          style: { ...S.select, cursor: disabled ? 'default' : 'pointer' },
          onClick: onTriggerClick,
          onKeyDown: onTriggerKeyDown,
        }, h('span', {
          style: { display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }, selected ? selected.label : '')),
        open ? h('div', {
          role: 'listbox',
          className: 'dsh-vps-select-menu',
          style: S.selectMenu,
        }, options.map((opt, index) => h('div', {
          key: `${opt.value}:${index}`,
          role: 'option',
          'aria-selected': opt.value === String(value) ? 'true' : 'false',
          'data-value': opt.value,
          style: {
            ...S.selectOption,
            ...(index === activeIndex ? S.selectOptionActive : {}),
            ...(opt.disabled ? { opacity: 0.5, cursor: 'default' } : {}),
          },
          onMouseEnter: () => { if (!opt.disabled) setActiveIndex(index) },
          onMouseDown: (event) => { if (event && event.preventDefault) event.preventDefault() },
          onClick: () => choose(opt),
        }, opt.label))) : null,
      )
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function errMsg(e) {
      if (e && typeof e.message === 'string' && e.message) return e.message
      return String(e)
    }

    function formatBytes(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return '—'
      const units = [['TB', 1024 ** 4], ['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024], ['B', 1]]
      for (const [label, size] of units) {
        if (n >= size || label === 'B') {
          const scaled = n / size
          const digits = label === 'B' ? 0 : 2
          return `${Number(scaled.toFixed(digits))} ${label}`
        }
      }
      return '0 B'
    }

    function usageFromSummary(data) {
      const outbound = data && typeof data.outbound_month_bytes === 'number'
        && Number.isFinite(data.outbound_month_bytes) ? data.outbound_month_bytes : null
      const budget = data && data.global && Number(data.global.budget_bytes) > 0
        && Number.isFinite(Number(data.global.budget_bytes)) ? Number(data.global.budget_bytes) : 0
      const budgetGb = data && data.global && Number(data.global.budget_gb) > 0
        && Number.isFinite(Number(data.global.budget_gb)) ? Number(data.global.budget_gb)
        : (budget > 0 ? budget / 1e9 : 0)
      const users = Array.isArray(data && data.users) ? data.users : []
      let onlineUsers = 0
      let onlineTotal = 0
      for (const user of users) {
        const count = onlineCount(user)
        if (count > 0) onlineUsers += 1
        onlineTotal += count
      }
      return {
        outbound_bytes: outbound,
        budget_bytes: budget,
        budget_gb: budgetGb,
        period: (data && data.period) || '',
        user_count: users.length,
        online_users: onlineUsers,
        online_count: onlineTotal,
      }
    }

    /** Global quota is configured in decimal GB (1T = 1000GB); show it as T. */
    function formatQuotaGb(gb) {
      const n = Number(gb)
      if (!Number.isFinite(n) || n <= 0) return '—'
      return `${Number((n / 1000).toFixed(2))}T`
    }

    function formatPercent(value) {
      if (value === null || value === undefined) return '—'
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      return `${Number(n.toFixed(1))}%`
    }

    function formatGb(value) {
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      return String(Math.round(n * 100) / 100)
    }

    /** Format a bits-per-second rate for live rate readouts. */
    function formatBps(value) {
      if (value === null || value === undefined || value === '') return '—'
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return '—'
      const units = [['Gbps', 1e9], ['Mbps', 1e6], ['Kbps', 1e3], ['bps', 1]]
      for (const [label, size] of units) {
        if (n >= size || label === 'bps') {
          const scaled = n / size
          const digits = label === 'bps' ? 0 : 2
          return `${Number(scaled.toFixed(digits))} ${label}`
        }
      }
      return `${Number(n.toFixed(0))} bps`
    }

    function speedLimitEnabled(summary) {
      const s = summary && summary.settings
      if (s && typeof s.speed_limit_enabled === 'boolean') return s.speed_limit_enabled
      const sl = summary && summary.speed_limit
      if (sl && typeof sl.enabled === 'boolean') return sl.enabled
      return true
    }

    function roleDefaultLimitMbps(user, summary) {
      const role = user && user.role
      if (role === 'owner') return 0
      const settings = (summary && summary.settings) || {}
      const speedLimit = (summary && summary.speed_limit) || {}
      const pick = (a, b, fallback) => {
        const va = numericOrNull(a)
        if (va !== null && va >= 0) return va
        const vb = numericOrNull(b)
        if (vb !== null && vb >= 0) return vb
        return fallback
      }
      if (role === 'general') {
        return pick(settings.general_download_limit_mbps, speedLimit.general_download_limit_mbps, 50)
      }
      return pick(settings.default_download_limit_mbps, speedLimit.default_download_limit_mbps, 20)
    }

    function downloadLimitInfo(user, summary, t) {
      const role = user && user.role ? user.role : 'user'
      const effective = numericOrNull(user && user.download_limit_mbps)
      const override = user && user.download_limit_override
      const hasOverride = override !== null && override !== undefined && Number.isFinite(Number(override))
      const enabled = speedLimitEnabled(summary)
      if (role === 'owner') {
        const sourceText = enabled
          ? t('speedSourceOwner')
          : `${t('speedSourceOwner')} · ${t('speedSourceDisabled')}`
        return { valueText: t('speedUnlimited'), sourceText }
      }
      if (!enabled) {
        return { valueText: t('speedUnlimited'), sourceText: t('speedSourceDisabled') }
      }
      const valueText = effective === null
        ? '—'
        : (effective > 0 ? t('mbpsValue', { n: Number(effective) }) : t('speedUnlimited'))
      return {
        valueText,
        sourceText: hasOverride ? t('speedSourceOverride') : t('speedSourceInherit'),
      }
    }

    function userLiveSpeed(speed, name, t) {
      if (!speed || typeof speed !== 'object') {
        return { text: '—', title: '', stale: false, unavailable: false, hasEntry: false }
      }
      const stale = speed.stale === true
      if (speed.available === false) {
        return { text: t('speedUnavailable'), title: '', stale, unavailable: true, hasEntry: false }
      }
      const users = speed.users && typeof speed.users === 'object' ? speed.users : null
      const entry = users && name ? users[name] : null
      if (!entry || typeof entry !== 'object') {
        return { text: '—', title: '', stale, unavailable: false, hasEntry: false }
      }
      return {
        text: t('speedCell', { down: formatBps(entry.down_bps), up: formatBps(entry.up_bps) }),
        title: t('speedBreakdown', {
          vlessDown: formatBps(entry.vless_down_bps),
          vlessUp: formatBps(entry.vless_up_bps),
          hy2Down: formatBps(entry.hysteria2_down_bps),
          hy2Up: formatBps(entry.hysteria2_up_bps),
        }),
        stale,
        unavailable: false,
        hasEntry: true,
      }
    }

    /**
     * Resolve the live rate for one user and protocol inside the online detail
     * modal. The backend only reports per-user protocol totals, so this reads
     * only the protocol columns and never invents per-IP or per-instance rates.
     */
    function onlineProtocolRate(speed, user, protocol, t) {
      const stale = Boolean(speed && typeof speed === 'object' && speed.stale === true)
      const empty = { kind: 'empty', down: null, up: null, text: '—', stale }
      if (!speed || typeof speed !== 'object') return { ...empty, stale: false }
      if (speed.available === false) {
        return { kind: 'unavailable', down: null, up: null, text: t('speedUnavailable'), stale }
      }
      const isHy2 = protocol === 'hysteria2'
      if (protocol !== 'vless' && !isHy2) return empty
      const protocols = speed.protocols && typeof speed.protocols === 'object' ? speed.protocols : null
      const protoRaw = protocols && protocols[protocol] && typeof protocols[protocol] === 'object'
        ? protocols[protocol] : null
      if (protoRaw && protoRaw.available === false) {
        return { kind: 'unavailable', down: null, up: null, text: t('speedUnavailable'), stale }
      }
      const users = speed.users && typeof speed.users === 'object' ? speed.users : null
      const name = user && typeof user === 'object' ? user.name : user
      const entry = users && name ? users[name] : null
      if (!entry || typeof entry !== 'object') return empty
      const downKey = isHy2 ? 'hysteria2_down_bps' : 'vless_down_bps'
      const upKey = isHy2 ? 'hysteria2_up_bps' : 'vless_up_bps'
      const down = formatBps(entry[downKey])
      const up = formatBps(entry[upKey])
      return {
        kind: 'value',
        down,
        up,
        text: t('speedCell', { down, up }),
        stale,
      }
    }

    function makeSpeedDraft(settings) {
      const s = settings || {}
      const numText = (value, fallback) => {
        const n = numericOrNull(value)
        return String(n === null ? fallback : n)
      }
      return {
        enabled: typeof s.speed_limit_enabled === 'boolean' ? s.speed_limit_enabled : true,
        defaultMbps: numText(s.default_download_limit_mbps, 20),
        generalMbps: numText(s.general_download_limit_mbps, 50),
        hy2Mbps: numText(s.hysteria2_download_limit_mbps, 100),
      }
    }

    function speedDraftSignature(settings) {
      const d = makeSpeedDraft(settings)
      return JSON.stringify([d.enabled ? 1 : 0, d.defaultMbps, d.generalMbps, d.hy2Mbps])
    }

    function parseLimitInput(raw, min, max, message) {
      const text = String(raw === null || raw === undefined ? '' : raw).trim()
      const n = Number(text)
      if (text === '' || !Number.isInteger(n) || n < min || n > max) {
        return { error: message, value: null }
      }
      return { error: '', value: n }
    }

    function downloadLimitText(value, roleDefault, t) {
      if (value === 'default') return t('limitDescDefault', { mbps: roleDefault })
      if (value === null || value === undefined) return '—'
      if (Number(value) === 0) return t('speedUnlimited')
      return t('mbpsValue', { n: Number(value) })
    }

    function speedChangeLines(oldSettings, next, t) {
      const old = makeSpeedDraft(oldSettings)
      const lines = []
      const onOff = (v) => (v ? t('on') : t('off'))
      const hy2Value = (v) => (Number(v) === 0 ? t('speedHy2Zero') : t('mbpsValue', { n: Number(v) }))
      if ((old.enabled === true) !== (next.speed_limit_enabled === true)) {
        lines.push(t('changeLine', {
          field: t('speedEnabled'),
          from: onOff(old.enabled === true),
          to: onOff(next.speed_limit_enabled === true),
        }))
      }
      if (String(old.defaultMbps) !== String(next.default_download_limit_mbps)) {
        lines.push(t('changeLine', {
          field: t('speedDefaultLabel'),
          from: t('mbpsValue', { n: Number(old.defaultMbps) }),
          to: t('mbpsValue', { n: Number(next.default_download_limit_mbps) }),
        }))
      }
      if (String(old.generalMbps) !== String(next.general_download_limit_mbps)) {
        lines.push(t('changeLine', {
          field: t('speedGeneralLabel'),
          from: t('mbpsValue', { n: Number(old.generalMbps) }),
          to: t('mbpsValue', { n: Number(next.general_download_limit_mbps) }),
        }))
      }
      if (String(old.hy2Mbps) !== String(next.hysteria2_download_limit_mbps)) {
        lines.push(t('changeLine', {
          field: t('speedHy2Label'),
          from: hy2Value(old.hy2Mbps),
          to: hy2Value(next.hysteria2_download_limit_mbps),
        }))
      }
      if (lines.length === 0) lines.push(t('noChanges'))
      return lines
    }

    function fmtLocalTime(value) {
      let ms = NaN
      if (typeof value === 'number') ms = value
      else if (typeof value === 'string' && value) {
        const parsed = Date.parse(value)
        ms = Number.isFinite(parsed) ? parsed : NaN
      }
      if (!Number.isFinite(ms)) return '—'
      const d = new Date(ms)
      const p = (n) => String(n).padStart(2, '0')
      return `${p(d.getMonth() + 1)}-${p(d.getDate())} `
        + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    }

    function formatUptime(seconds, t) {
      const n = Number(seconds)
      if (seconds === null || seconds === undefined || !Number.isFinite(n) || n < 0) return '—'
      const total = Math.floor(n)
      const d = Math.floor(total / 86400)
      const hr = Math.floor((total % 86400) / 3600)
      const m = Math.floor((total % 3600) / 60)
      return t('uptimeDhm', { d, h: hr, m })
    }

    function hostPath(path, hostName, extra) {
      const params = new URLSearchParams()
      if (hostName) params.set('host', hostName)
      for (const [key, value] of Object.entries(extra || {})) {
        if (value !== undefined && value !== null) params.set(key, String(value))
      }
      const qs = params.toString()
      return qs ? `${path}?${qs}` : path
    }

    async function apiFetch(path, opts = {}) {
      const init = { method: opts.method || 'GET', credentials: 'same-origin' }
      if (opts.headers) init.headers = opts.headers
      if (opts.body !== undefined) {
        init.headers = { ...(opts.headers || {}), 'content-type': 'application/json' }
        init.body = JSON.stringify(opts.body)
      }
      let res
      try {
        res = await fetch(API + path, init)
      } catch (e) {
        throw new Error(errMsg(e))
      }
      let data = null
      try {
        data = await res.json()
      } catch (e) {
        data = null
      }
      if (!res.ok) {
        const message = data && typeof data.error === 'string' && data.error
          ? data.error
          : `HTTP ${res.status}`
        throw new Error(message)
      }
      if (data === null || typeof data !== 'object') throw new Error(`HTTP ${res.status}`)
      return data
    }

    async function copyText(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard
          && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch (e) {
        // fall through to execCommand
      }
      let ta = null
      try {
        ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.top = '-1000px'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        return Boolean(document.execCommand('copy'))
      } catch (e) {
        return false
      } finally {
        if (ta && ta.parentNode) ta.parentNode.removeChild(ta)
      }
    }

    function numericOrNull(value) {
      if (value === null || value === undefined || value === '') return null
      const n = Number(value)
      return Number.isFinite(n) ? n : null
    }

    function onlineCount(user) {
      const n = numericOrNull(user && user.online)
      return n !== null && n > 0 ? n : 0
    }

    function onlineParts(user) {
      const vless = numericOrNull(user && user.online_vless)
      const hy2 = numericOrNull(user && user.online_hysteria2)
      return { vless, hy2, hasBreakdown: vless !== null && hy2 !== null }
    }

    function onlineCellLabel(user, t) {
      const count = onlineCount(user)
      if (count <= 0) return ''
      const parts = onlineParts(user)
      return parts.hasBreakdown
        ? t('onlineCell', { count, vless: parts.vless, hy2: parts.hy2 })
        : t('onlineCellNoBreakdown', { count })
    }

    function fmtOnlineTime(iso, unix) {
      if (typeof iso === 'string' && iso) return fmtLocalTime(iso)
      const n = Number(unix)
      return Number.isFinite(n) && n > 0 ? fmtLocalTime(n * 1000) : '—'
    }

    function roleLabel(role, t) {
      if (role === 'owner') return t('roleOwner')
      if (role === 'general') return t('roleGeneral')
      return t('roleUser')
    }

    function kindLabel(kind, t) {
      switch (kind) {
        case 'add': return t('eventAdd')
        case 'remove': return t('eventRemove')
        case 'disable': return t('eventDisable')
        case 'enable': return t('eventEnable')
        case 'quota': return t('eventQuota')
        case 'speed_limit': return t('eventSpeedLimit')
        case 'block': return t('eventBlock')
        case 'unblock': return t('eventUnblock')
        case 'reset': return t('eventReset')
        case 'settings': return t('eventSettings')
        case 'init': return t('eventInit')
        default: return kind || '—'
      }
    }

    function maskLink(url, masked) {
      if (typeof url !== 'string' || !url) return ''
      const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(url)
      return m ? `${m[1]}://${masked}` : masked
    }

    function makeNotifyDraft(notify) {
      const src = notify || {}
      return {
        enabled: src.enabled === true,
        botId: typeof src.botId === 'string' ? src.botId : '',
        targetId: typeof src.targetId === 'string' ? src.targetId : '',
        format: src.format === 'markdown' ? 'markdown' : 'plain',
        user80: src.user80 === true,
        user100: src.user100 === true,
        global80: src.global80 === true,
        global100: src.global100 === true,
        daily: src.daily === true,
        monthly: src.monthly === true,
      }
    }

    function notifySignature(notify) {
      const src = notify || {}
      return JSON.stringify([
        src.enabled === true ? 1 : 0,
        typeof src.botId === 'string' ? src.botId : '',
        typeof src.targetId === 'string' ? src.targetId : '',
        src.format === 'markdown' ? 'markdown' : 'plain',
        src.user80 === true ? 1 : 0,
        src.user100 === true ? 1 : 0,
        src.global80 === true ? 1 : 0,
        src.global100 === true ? 1 : 0,
        src.daily === true ? 1 : 0,
        src.monthly === true ? 1 : 0,
      ])
    }

    function notifyChangeLines(oldNotify, patch, t) {
      const old = oldNotify || {}
      const lines = []
      const onOff = (v) => (v ? t('on') : t('off'))
      const targetText = (bot, target) => {
        if (!bot && !target) return t('notSet')
        return `${bot || '—'} / ${target || '—'}`
      }
      if ((old.enabled === true) !== patch.enabled) {
        lines.push(t('changeLine', {
          field: t('notifyEnabled'),
          from: onOff(old.enabled === true),
          to: onOff(patch.enabled),
        }))
      }
      const oldBot = typeof old.botId === 'string' ? old.botId : ''
      const oldTarget = typeof old.targetId === 'string' ? old.targetId : ''
      if (oldBot !== patch.botId || oldTarget !== patch.targetId) {
        lines.push(t('changeLine', {
          field: t('notifyTarget'),
          from: targetText(oldBot, oldTarget),
          to: targetText(patch.botId, patch.targetId),
        }))
      }
      const oldFormat = old.format === 'markdown' ? 'markdown' : 'plain'
      if (oldFormat !== patch.format) {
        lines.push(t('changeLine', {
          field: t('notifyFormat'),
          from: oldFormat === 'markdown' ? t('formatMarkdown') : t('formatPlain'),
          to: patch.format === 'markdown' ? t('formatMarkdown') : t('formatPlain'),
        }))
      }
      const flagList = [
        ['user80', t('notifyUser80')],
        ['user100', t('notifyUser100')],
        ['global80', t('notifyGlobal80')],
        ['global100', t('notifyGlobal100')],
        ['daily', t('notifyDaily')],
        ['monthly', t('notifyMonthly')],
      ]
      for (const [key, label] of flagList) {
        if ((old[key] === true) !== patch[key]) {
          lines.push(t('changeLine', {
            field: label,
            from: onOff(old[key] === true),
            to: onOff(patch[key]),
          }))
        }
      }
      if (lines.length === 0) lines.push(t('noChanges'))
      return lines
    }

    function targetValue(botId, targetId) {
      return JSON.stringify([botId || '', targetId || ''])
    }

    function parseTargetValue(value) {
      try {
        const arr = JSON.parse(value)
        if (Array.isArray(arr) && arr.length === 2) {
          return [String(arr[0] || ''), String(arr[1] || '')]
        }
      } catch (e) {
        // ignore malformed option value
      }
      return null
    }

    function testStatusInfo(status, t) {
      if (status === 'sent') return { tone: 'success', text: t('testSent') }
      if (status === 'queued') return { tone: 'warn', text: t('testQueued') }
      if (status === 'skipped') return { tone: 'warn', text: t('testSkipped') }
      return { tone: 'error', text: t('testFailed') }
    }

    // ------------------------------------------------------------------
    // Components
    // ------------------------------------------------------------------

    function VpsIcon({ size } = {}) {
      const s = Number(size) === 18 ? 18 : 16
      return h('svg', {
        width: s, height: s, viewBox: '0 0 16 16',
        fill: 'none', 'aria-hidden': 'true', focusable: 'false',
        style: { display: 'block', flexShrink: 0 },
      },
        h('rect', {
          x: 1.5, y: 2.3, width: 13, height: 11.4, rx: 1.8,
          stroke: 'currentColor', strokeWidth: 1.4,
        }),
        h('path', { d: 'M1.5 6.2h13', stroke: 'currentColor', strokeWidth: 1.2, opacity: 0.7 }),
        h('circle', { cx: 4.1, cy: 4.2, r: 0.85, fill: 'currentColor' }),
        h('circle', { cx: 6.6, cy: 4.2, r: 0.85, fill: 'currentColor', opacity: 0.55 }),
        h('circle', { cx: 4.1, cy: 9, r: 0.85, fill: 'currentColor', opacity: 0.8 }),
        h('path', {
          d: 'M6.7 9h4.9M4.1 11.6h7.5',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', opacity: 0.85,
        }),
      )
    }

    function Dot({ color }) {
      return h('span', {
        style: {
          display: 'inline-block', width: '8px', height: '8px', minWidth: '8px',
          borderRadius: '50%', background: color, flexShrink: 0,
        },
      })
    }

    /** Metric card modeled on dsh-multi-server-monitor: label, big value, bar, detail lines. */
    function Card({ label, headerRight, value, unit, detail, pct, tone, lines, title, children }) {
      return h('div', { style: S.card, title: title || undefined },
        h('div', { style: S.cardHeader },
          h('div', { style: { ...S.cardLabel, marginBottom: 0 } }, label),
          headerRight || null,
        ),
        value !== undefined && value !== null
          ? h('div', { style: S.big }, value,
            unit ? h('span', { style: S.bigUnit }, ` ${unit}`) : null)
          : null,
        pct !== undefined && pct !== null
          ? h('div', { style: S.bar }, h('div', { style: S.barFill(pct, tone) }))
          : null,
        detail ? h('div', { style: S.small }, detail) : null,
        ...(Array.isArray(lines) ? lines.filter(Boolean).map((line, i) =>
          h('div', { key: i, style: S.cardLine }, line)) : []),
        children || null,
      )
    }

    /**
     * Collapsible card shell shared by Overview, Users, Settings and Events.
     * Mirrors dsh-multi-server-monitor panel open state and button placement.
     */
    function CollapsiblePanel({ id, title, t, children, extra, defaultOpen = true, actions }) {
      const storageKey = 'dsh-vps-panel.panel.' + id
      const [open, setOpen] = React.useState(() => {
        try {
          const saved = localStorage.getItem(storageKey)
          return saved === null ? defaultOpen : saved === '1'
        } catch (e) {
          return defaultOpen
        }
      })
      const toggle = () => {
        setOpen((v) => {
          const next = !v
          try { localStorage.setItem(storageKey, next ? '1' : '0') } catch (e) { /* ignore */ }
          return next
        })
      }
      return h('div', { style: S.panel },
        h('div', {
          style: { ...S.panelHeader, cursor: 'pointer', flexWrap: open && actions ? 'wrap' : 'nowrap' },
          onClick: toggle,
        },
          h('div', { style: S.sectionTitle }, title),
          open && actions
            ? h('div', {
              style: { marginLeft: 'auto', display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' },
              onClick: (e) => e.stopPropagation(),
            }, actions)
            : null,
          h('button', {
            type: 'button',
            style: {
              ...S.btn, marginLeft: open && actions ? '8px' : 'auto', padding: '2px 10px',
              fontSize: '11px', flexShrink: 0, display: 'inline-flex', alignItems: 'center', lineHeight: 1,
            },
            onClick: (e) => { e.stopPropagation(); toggle() },
            title: open ? t('collapse') : t('expand'),
            'aria-expanded': open,
          },
            h('span', {
              style: {
                display: 'inline-block', width: '7px', height: '7px',
                borderRadius: '50%', marginRight: '5px', flexShrink: 0,
                background: open ? 'currentColor' : 'transparent',
                border: open ? 'none' : '1.5px solid currentColor',
                opacity: open ? 0.85 : 0.55,
                verticalAlign: 'middle',
              },
            }),
            open ? t('collapse') : t('expand')),
        ),
        open
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 } },
            extra ? h('div', { style: { ...S.small, marginTop: 0 } }, extra) : null,
            children,
          )
          : null,
      )
    }

    function Modal({ t, title, onClose, children, zIndex, maxWidth }) {
      return h('div', {
        style: zIndex ? { ...S.overlay, zIndex } : S.overlay,
        role: 'dialog',
        'aria-modal': 'true',
        onMouseDown: (e) => {
          if (e.target === e.currentTarget && onClose) onClose()
        },
      },
        h('div', { style: maxWidth ? { ...S.dialog, maxWidth } : S.dialog },
          h('div', { style: S.panelHeader },
            h('div', { style: { ...S.sectionTitle, wordBreak: 'break-word' } }, title),
          ),
          children,
        ),
      )
    }

    function ConfirmDialog({ t, state, busy, error, onCancel, onConfirm }) {
      if (!state) return null
      const lines = Array.isArray(state.lines) ? state.lines : (state.line ? [state.line] : [])
      return h(Modal, {
        t,
        title: state.title,
        onClose: busy ? null : onCancel,
        zIndex: 1100,
      },
        h('div', { style: S.modalBody },
          lines.map((line, i) => h('div', { key: i, style: S.confirmLine }, line)),
          error ? h('div', { style: S.errorNotice }, error) : null,
        ),
        h('div', { style: S.modalActions },
          h('button', {
            type: 'button',
            style: btnStyle('', busy),
            disabled: busy,
            onClick: onCancel,
          }, t('cancel')),
          h('button', {
            type: 'button',
            style: btnStyle(state.danger ? 'danger' : 'primary', busy),
            disabled: busy,
            onClick: onConfirm,
          }, busy ? t('working') : (state.confirmLabel || t('confirm'))),
        ),
      )
    }

    function LinkDialog({ t, data, onClose }) {
      const [revealed, setRevealed] = React.useState({ vless: false, hysteria2: false, anytls: false })
      const [copied, setCopied] = React.useState('')
      const [copyErr, setCopyErr] = React.useState('')
      const timerRef = React.useRef(null)

      React.useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
      }, [])

      if (!data) return null
      const success = data.success === true
      const vless = typeof data.vless === 'string' && data.vless ? data.vless : null
      const hysteria2 = typeof data.hysteria2 === 'string' && data.hysteria2 ? data.hysteria2 : null
      const anytls = typeof data.anytls === 'string' && data.anytls ? data.anytls : null
      const count = (vless ? 1 : 0) + (hysteria2 ? 1 : 0) + (anytls ? 1 : 0)

      const doCopy = async (proto, url) => {
        const ok = await copyText(url)
        if (timerRef.current) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
        if (!ok) {
          setCopied('')
          setCopyErr(t('copyFailed'))
        } else {
          setCopyErr('')
          setCopied(proto)
        }
        timerRef.current = setTimeout(() => {
          setCopied('')
          setCopyErr('')
          timerRef.current = null
        }, 2000)
      }

      const linkRow = (proto, label, url) => h('div', { key: proto, style: S.linkRow },
        h('div', { style: S.linkHeader },
          h('span', { style: { fontSize: '12px', fontWeight: 600 } }, label),
        ),
        !url
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('linkNotConfigured'))
          : revealed[proto]
            ? h('div', { style: S.modalBody },
              h('div', { style: S.linkBox }, url),
              h('div', { style: S.btnRow },
                h('button', {
                  type: 'button',
                  style: btnStyle('sm', copied === proto),
                  disabled: copied === proto,
                  onClick: () => { doCopy(proto, url) },
                }, copied === proto ? t('copied') : t('copy')),
                h('button', {
                  type: 'button',
                  style: btnStyle('sm', false),
                  onClick: () => setRevealed((r) => ({ ...r, [proto]: false })),
                }, t('hideLink')),
              ),
            )
            : h('div', { style: S.modalBody },
              h('div', { style: S.linkBox }, maskLink(url, t('linkMasked'))),
              h('div', { style: S.btnRow },
                h('button', {
                  type: 'button',
                  style: btnStyle('sm', false),
                  onClick: () => setRevealed((r) => ({ ...r, [proto]: true })),
                }, t('revealLink')),
              ),
            ),
      )

      return h(Modal, {
        t,
        title: success ? t('addSuccessTitle', { name: data.name || '—' }) : t('linksTitle', { name: data.name || '—' }),
        onClose,
      },
        success ? h('div', { style: S.successNotice }, t('addSuccessNote')) : null,
        success && data.hysteriaRestart ? h('div', { style: S.warnNotice }, t('addHysteriaNote')) : null,
        h('div', { style: { ...S.small, marginTop: 0 } }, t('linksRole', { role: roleLabel(data.role, t) })),
        h('div', { style: S.warnNotice }, t('linksWarning')),
        count === 0
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('linksNone'))
          : h('div', { style: S.modalBody },
            linkRow('vless', t('linkVless'), vless),
            linkRow('hysteria2', t('linkHysteria'), hysteria2),
            linkRow('anytls', t('linkAnytls'), anytls),
          ),
        copyErr ? h('div', { style: S.errorNotice }, copyErr) : null,
        h('div', { style: S.modalActions },
          h('button', {
            type: 'button',
            style: btnStyle('primary', false),
            onClick: onClose,
          }, t('close')),
        ),
      )
    }

    function OnlineDetailModal({ t, user, speed, speedError, onClose }) {
      if (!user) return null
      const total = onlineCount(user)
      const parts = onlineParts(user)
      const all = Array.isArray(user.online_ips) ? user.online_ips : []
      const vlessEntries = all.filter((entry) => entry && entry.protocol === 'vless')
      const hy2Entries = all.filter((entry) => entry && entry.protocol === 'hysteria2')
      const rawDetail = user.online_detail && typeof user.online_detail === 'object' ? user.online_detail : null
      const vd = rawDetail && rawDetail.vless && typeof rawDetail.vless === 'object' ? rawDetail.vless : null
      const hd = rawDetail && rawDetail.hysteria2 && typeof rawDetail.hysteria2 === 'object' ? rawDetail.hysteria2 : null
      const vlessCount = parts.vless !== null ? parts.vless : (numericOrNull(vd && vd.online) ?? vlessEntries.length)
      const hy2Count = parts.hy2 !== null ? parts.hy2 : (numericOrNull(hd && hd.online) ?? hy2Entries.length)
      const vlessAvailable = Boolean(vd && vd.available === true)
      const hy2Available = Boolean(hd && hd.available === true)
      const hy2Complete = Boolean(hd && hd.complete === true)
      const rateNotices = []
      if (speed && typeof speed === 'object') {
        if (speed.available === false) rateNotices.push(t('speedUnavailable'))
        if (speed.stale === true) rateNotices.push(t('speedStale'))
      }
      if (speedError) rateNotices.push(`${t('speedStalePrefix')} ${speedError}`)
      const rateHint = t('onlineDetailRateHint')
      const vlessRate = onlineProtocolRate(speed, user, 'vless', t)
      const hy2Rate = onlineProtocolRate(speed, user, 'hysteria2', t)
      const renderRateCell = (rate) => {
        const lines = rate.kind === 'value'
          ? [
            h('span', { key: 'down' }, t('speedDown', { rate: rate.down })),
            h('span', { key: 'up' }, t('speedUp', { rate: rate.up })),
          ]
          : [h('span', {
            key: 'text',
            style: { color: rate.kind === 'unavailable' ? C.warn : C.secondary },
          }, rate.text)]
        return h('span', { style: S.onlineDetailRate, title: rateHint }, ...lines)
      }
      const hasDetailData = Boolean(rawDetail && (
        (vd && (vd.online !== null && vd.online !== undefined
          || vd.available === true || (Array.isArray(vd.ips) && vd.ips.length > 0)))
        || (hd && (hd.online !== null && hd.online !== undefined
          || hd.available === true || hd.complete === true
          || (Array.isArray(hd.instances) && hd.instances.length > 0)))
      ))
      const sections = []

      if (vlessCount > 0 || vlessEntries.length > 0) {
        sections.push(h('div', { key: 'vless', style: S.onlineDetailSection },
          h('div', { style: S.onlineDetailHeader },
            h('span', { style: { fontSize: '12px', fontWeight: 600 } },
              t('onlineVlessTitle', { count: vlessCount })),
            h('span', { style: S.badge(vlessAvailable ? C.success : C.warn) },
              vlessAvailable ? t('detailAvailable') : t('detailUnavailable')),
          ),
          !vlessAvailable
            ? h('div', { style: S.warnNotice }, t('onlineVlessUnavailable', { count: vlessCount }))
            : null,
          vlessAvailable && vlessEntries.length > 0
            ? h('div', { style: S.onlineDetailTable },
              h('div', { style: { ...S.onlineDetailRow, ...S.onlineDetailHeadRow } },
                h('span', null, t('onlineDetailIp')),
                h('span', null, t('onlineDetailLastSeen')),
                h('span', { style: S.onlineDetailRateHead, title: rateHint }, t('onlineDetailRate')),
              ),
              vlessEntries.map((entry, i) => h('div', {
                key: `v-${i}`,
                style: i === vlessEntries.length - 1
                  ? { ...S.onlineDetailRow, borderBottom: 'none' }
                  : S.onlineDetailRow,
              },
                h('span', { style: S.mono }, entry.ip || '—'),
                h('span', { style: S.onlineDetailTime },
                  fmtOnlineTime(entry.last_seen_at, entry.last_seen)),
                renderRateCell(vlessRate),
              )),
            )
            : (vlessAvailable ? h('div', { style: { ...S.small, marginTop: 0 } }, t('onlineDetailNoList')) : null),
        ))
      }

      if (hy2Count > 0 || hy2Entries.length > 0) {
        const listed = hy2Entries.length
        const missing = Math.max(0, hy2Count - listed)
        const hy2Badge = !hy2Available
          ? h('span', { style: S.badge(C.warn) }, t('detailUnavailable'))
          : (!hy2Complete
            ? h('span', { style: S.badge(C.warn) }, t('detailIncomplete'))
            : h('span', { style: S.badge(C.success) }, t('detailComplete')))
        const hy2Warning = !hy2Available
          ? t('onlineHy2Unavailable', { count: hy2Count })
          : (!hy2Complete
            ? (missing > 0
              ? t('onlineHy2Incomplete', { count: hy2Count, listed, missing })
              : t('onlineHy2IncompleteGeneric', { count: hy2Count, listed }))
            : '')
        sections.push(h('div', { key: 'hysteria2', style: S.onlineDetailSection },
          h('div', { style: S.onlineDetailHeader },
            h('span', { style: { fontSize: '12px', fontWeight: 600 } },
              t('onlineHy2Title', { count: hy2Count })),
            hy2Badge,
          ),
          hy2Warning ? h('div', { style: S.warnNotice }, hy2Warning) : null,
          hy2Available && hy2Entries.length > 0
            ? h('div', { style: S.onlineDetailTable },
              h('div', { style: { ...S.onlineDetailRow, ...S.onlineDetailHeadRow } },
                h('span', null, t('onlineDetailAddr')),
                h('span', null, t('onlineDetailConnectedAt')),
                h('span', { style: S.onlineDetailRateHead, title: rateHint }, t('onlineDetailRate')),
              ),
              hy2Entries.map((entry, i) => h('div', {
                key: `h-${i}`,
                style: i === hy2Entries.length - 1
                  ? { ...S.onlineDetailRow, borderBottom: 'none' }
                  : S.onlineDetailRow,
              },
                h('span', { style: S.mono }, entry.addr || entry.ip || '—'),
                h('span', { style: S.onlineDetailTime },
                  fmtOnlineTime(entry.connected_at, entry.connected_at_ts)),
                renderRateCell(hy2Rate),
              )),
            )
            : (hy2Available ? h('div', { style: { ...S.small, marginTop: 0 } }, t('onlineDetailNoList')) : null),
        ))
      }

      const summaryText = parts.hasBreakdown
        ? t('onlineDetailSummary', { count: total, vless: parts.vless, hy2: parts.hy2 })
        : t('onlineDetailSummaryNoBreakdown', { count: total })

      return h(Modal, {
        t,
        title: t('onlineDetailTitle', { name: user.name || '—' }),
        onClose,
      },
        h('div', { style: S.modalBody },
          h('div', { style: { fontSize: '12px', fontWeight: 600 } }, summaryText),
          rateNotices.length > 0
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
              rateNotices.map((line, i) => h('div', {
                key: `online-rate-notice-${i}`,
                style: S.warnNotice,
              }, line)))
            : null,
          !hasDetailData
            ? h('div', { style: S.warnNotice }, t('onlineDetailMissing'))
            : null,
          ...sections,
          hasDetailData && sections.length === 0
            ? h('div', { style: { ...S.small, marginTop: 0 } }, t('onlineDetailNoList'))
            : null,
          h('div', { style: { ...S.small, marginTop: 0, lineHeight: 1.5 } }, t('onlineDetailNote')),
        ),
        h('div', { style: S.modalActions },
          h('button', {
            type: 'button',
            style: btnStyle('primary', false),
            onClick: onClose,
          }, t('close')),
        ),
      )
    }

    function UserForm({ t, summary, onClose, onReview }) {
      const settings = (summary && summary.settings) || {}
      const ownerName = (summary && summary.owner_name) || 'owner'
      const generalName = (summary && summary.general_name) || 'general'
      const defaultQuota = Number(settings.default_quota_gb) > 0 && Number.isFinite(Number(settings.default_quota_gb))
        ? Number(settings.default_quota_gb) : 100
      const maxQuota = Number(settings.max_quota_gb) > 0 && Number.isFinite(Number(settings.max_quota_gb))
        ? Number(settings.max_quota_gb) : 100

      const [name, setName] = React.useState('')
      const [quota, setQuota] = React.useState(String(defaultQuota))
      const [useVless, setUseVless] = React.useState(true)
      const [useHy2, setUseHy2] = React.useState(true)
      const [errors, setErrors] = React.useState({})

      const clearError = (key) => {
        setErrors((prev) => (prev && prev[key] ? { ...prev, [key]: '' } : prev))
      }

      const submit = (e) => {
        if (e && e.preventDefault) e.preventDefault()
        const errs = {}
        const trimmed = name.trim()
        if (!USERNAME_RE.test(trimmed)) errs.name = t('errUserName')
        else if (trimmed === ownerName || trimmed === generalName) {
          errs.name = t('errUserNameReserved', { name: trimmed })
        }
        const rawQuota = String(quota).trim()
        const q = Number(rawQuota)
        if (rawQuota === '' || !Number.isFinite(q)) errs.quota = t('errQuotaNumber')
        else if (!(q > 0) || q > maxQuota) errs.quota = t('errQuotaRange', { max: maxQuota })
        if (!useVless && !useHy2) errs.protocols = t('errProtocolsRequired')
        setErrors(errs)
        if (Object.keys(errs).length > 0) return
        const rounded = Math.round(q * 100) / 100
        const protocols = []
        if (useVless) protocols.push('vless')
        if (useHy2) protocols.push('hy2')
        const payload = { name: trimmed, quota_gb: rounded, protocols }
        const protoLabels = protocols
          .map((p) => (p === 'vless' ? t('protoVless') : t('protoHy2')))
          .join(' + ')
        const lines = [
          t('addConfirmUser', { name: trimmed }),
          t('addConfirmQuota', { quota: formatGb(rounded) }),
          t('addConfirmProtocols', { protocols: protoLabels }),
        ]
        if (useHy2) lines.push(t('hy2RestartWarn'))
        onReview(payload, lines)
      }

      return h(Modal, { t, title: t('addUser'), onClose, maxWidth: '340px' },
        h('form', {
          onSubmit: submit,
          style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 },
        },
          h('label', { style: S.modalField },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('addNameLabel')),
            h('input', {
              type: 'text',
              value: name,
              autoComplete: 'off',
              spellCheck: false,
              placeholder: t('addNamePlaceholder'),
              style: { ...S.input, width: '100%' },
              onChange: (e) => { setName(e.target.value); clearError('name') },
            }),
            h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } },
              t('addNameHint', { owner: ownerName, general: generalName })),
            errors.name ? h('span', { style: { fontSize: '11px', color: C.error } }, errors.name) : null,
          ),
          h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start', minWidth: 0 } },
            h('label', { style: { ...S.modalField, flex: '0 1 140px', minWidth: '120px' } },
              h('span', { style: { ...S.small, marginTop: 0 } }, t('addQuotaLabel')),
              h('input', {
                type: 'number',
                min: 1,
                max: maxQuota,
                step: 1,
                value: quota,
                style: { ...S.input, width: '100%' },
                onChange: (e) => { setQuota(e.target.value); clearError('quota') },
              }),
              h('span', { style: { fontSize: '11px', color: C.secondary } },
                t('addQuotaHint', { def: formatGb(defaultQuota), max: formatGb(maxQuota) })),
              errors.quota ? h('span', { style: { fontSize: '11px', color: C.error } }, errors.quota) : null,
            ),
            h('div', { style: { ...S.modalField, flex: '1 1 130px', minWidth: 0 } },
              h('span', { style: { ...S.small, marginTop: 0 } }, t('addProtocolsLabel')),
              h('div', { style: S.checkRow },
                h('label', { style: S.checkLabel },
                  h('input', {
                    type: 'checkbox',
                    checked: useVless,
                    onChange: (e) => { setUseVless(e.target.checked); clearError('protocols') },
                  }),
                  t('protoVless'),
                ),
                h('label', { style: S.checkLabel },
                  h('input', {
                    type: 'checkbox',
                    checked: useHy2,
                    onChange: (e) => { setUseHy2(e.target.checked); clearError('protocols') },
                  }),
                  t('protoHy2'),
                ),
              ),
              errors.protocols ? h('span', { style: { fontSize: '11px', color: C.error } }, errors.protocols) : null,
            ),
          ),
          useHy2 ? h('div', { style: { ...S.small, marginTop: 0 } }, t('hy2RestartWarn')) : null,
          h('div', { style: S.modalActions },
            h('button', { type: 'button', style: btnStyle('', false), onClick: onClose }, t('cancel')),
            h('button', { type: 'submit', style: btnStyle('primary', false) }, t('addSubmit')),
          ),
        ),
      )
    }

    function UserEditForm({ t, user, maxQuota, summary, onClose, onSave }) {
      const isOwner = user.role === 'owner'
      const roleDefault = roleDefaultLimitMbps(user, summary)
      const override = user.download_limit_override
      const hasOverride = override !== null && override !== undefined && Number.isFinite(Number(override))
      const [draft, setDraft] = React.useState(() => formatGb(user.quota_gb))
      const [limitMode, setLimitMode] = React.useState(() => {
        if (isOwner) return 'unlimited'
        if (!hasOverride) return 'default'
        return Number(override) === 0 ? 'unlimited' : 'custom'
      })
      const [customLimit, setCustomLimit] = React.useState(() => (
        !isOwner && hasOverride && Number(override) > 0 ? String(Number(override)) : String(roleDefault || 20)
      ))
      const [error, setError] = React.useState('')
      const [limitError, setLimitError] = React.useState('')
      const [notice, setNotice] = React.useState('')

      const limitInfo = downloadLimitInfo(user, summary, t)
      const quotaDraftNumber = Number(String(draft).trim())
      const quotaPreviewChanged = !isOwner && Number.isFinite(quotaDraftNumber)
        && quotaDraftNumber !== Number(user.quota_gb)
      const limitPreviewChanged = (() => {
        if (isOwner) return false
        if (limitMode === 'default') return hasOverride
        if (limitMode === 'unlimited') return !hasOverride || Number(override) !== 0
        const parsed = parseLimitInput(customLimit, 1, 100, '')
        return parsed.value !== null && (!hasOverride || Number(override) !== parsed.value)
      })()

      const submit = (e) => {
        if (e && e.preventDefault) e.preventDefault()
        setNotice('')
        if (isOwner) {
          setError('')
          setLimitError('')
          setNotice(t('editLimitOwnerNote'))
          return
        }
        let quotaError = ''
        let roundedQuota = null
        const raw = String(draft).trim()
        const n = Number(raw)
        if (raw === '' || !Number.isFinite(n)) {
          quotaError = t('errQuotaNumber')
        } else {
          roundedQuota = Math.round(n * 100) / 100
          if (!(n > 0) || !(roundedQuota > 0) || n > maxQuota) {
            quotaError = t('errQuotaRange', { max: maxQuota })
          }
        }
        let limitTarget = null
        let nextLimitError = ''
        if (limitMode === 'default') limitTarget = 'default'
        else if (limitMode === 'unlimited') limitTarget = 0
        else {
          const parsed = parseLimitInput(customLimit, 1, 100, t('errSpeedLimitRange'))
          if (parsed.error) nextLimitError = parsed.error
          else limitTarget = parsed.value
        }
        setError(quotaError)
        setLimitError(nextLimitError)
        if (quotaError || nextLimitError) return
        const oldQuota = Number(user.quota_gb)
        const quotaChanged = !Number.isFinite(oldQuota) || roundedQuota !== oldQuota
        let limitChanged = false
        if (limitTarget === 'default') limitChanged = hasOverride
        else if (limitTarget === 0) limitChanged = !hasOverride || Number(override) !== 0
        else limitChanged = !hasOverride || Number(override) !== limitTarget
        if (!quotaChanged && !limitChanged) {
          setNotice(t('noChanges'))
          return
        }
        onSave({
          quotaGb: quotaChanged ? roundedQuota : null,
          downloadLimit: limitChanged ? limitTarget : null,
        })
      }

      return h(Modal, {
        t,
        title: t('editUserTitle', { name: user.name }),
        onClose,
        maxWidth: '340px',
      },
        h('form', {
          onSubmit: submit,
          style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 },
        },
          h('div', { style: { ...S.small, marginTop: 0 } },
            t('linksRole', { role: roleLabel(user.role, t) })),
          h('label', { style: S.modalField },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('addQuotaLabel')),
            h('input', {
              type: 'number',
              min: 1,
              max: maxQuota,
              step: 1,
              value: draft,
              autoFocus: !isOwner,
              disabled: isOwner,
              style: { ...S.input, width: '100%' },
              onChange: (e) => { setDraft(e.target.value); setError(''); setNotice('') },
            }),
            h('span', { style: { fontSize: '11px', color: C.secondary } },
              t('quotaRangeHint', { max: maxQuota })),
            error ? h('span', { style: { fontSize: '11px', color: C.error } }, error) : null,
          ),
          isOwner
            ? h('div', { style: S.modalField },
              h('span', { style: { ...S.small, marginTop: 0 } }, t('editLimitLabel')),
              selectControl({
                style: { ...S.select, width: '100%' },
                value: 'unlimited',
                disabled: true,
                onChange: () => {},
              },
                h('option', { value: 'unlimited' }, t('speedUnlimited')),
              ),
              h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } },
                t('editLimitOwnerNote')),
            )
            : h('div', { style: S.modalField },
              h('span', { style: { ...S.small, marginTop: 0 } }, t('editLimitLabel')),
              selectControl({
                style: { ...S.select, width: '100%' },
                value: limitMode,
                onChange: (e) => {
                  setLimitMode(e.target.value)
                  setLimitError('')
                  setNotice('')
                },
              },
                h('option', { value: 'default' },
                  t('editLimitInheritOpt', { mbps: roleDefault })),
                h('option', { value: 'unlimited' }, t('editLimitUnlimitedOpt')),
                h('option', { value: 'custom' }, t('editLimitCustomOpt')),
              ),
              limitMode === 'custom'
                ? h('input', {
                  type: 'number',
                  min: 1,
                  max: 100,
                  step: 1,
                  value: customLimit,
                  style: { ...S.input, width: '100%' },
                  onChange: (e) => {
                    setCustomLimit(e.target.value)
                    setLimitError('')
                    setNotice('')
                  },
                })
                : null,
              limitMode === 'custom'
                ? h('span', { style: { fontSize: '11px', color: C.secondary } },
                  t('editLimitCustomHint'))
                : null,
              h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } },
                t('editLimitCurrent', { value: limitInfo.valueText, source: limitInfo.sourceText })),
              limitError ? h('span', { style: { fontSize: '11px', color: C.error } }, limitError) : null,
            ),
          notice ? h('div', { style: { ...S.small, marginTop: 0 } }, notice) : null,
          quotaPreviewChanged
            ? h('div', { style: { ...S.small, marginTop: 0 } }, t('hy2RestartWarn'))
            : null,
          limitPreviewChanged
            ? h('div', { style: { ...S.small, marginTop: 0 } }, t('speedNoteApply'))
            : null,
          h('div', { style: S.modalActions },
            h('button', { type: 'button', style: btnStyle('', false), onClick: onClose }, t('cancel')),
            h('button', { type: 'submit', style: btnStyle('primary', false) }, t('actSave')),
          ),
        ),
      )
    }

    function HostSwitcher({ hosts, current, onSelect, onAdd, t }) {
      return h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
        (hosts || []).map((host) => {
          const active = host.name === current
          const down = host.status === 'down'
          return h('button', {
            key: host.name,
            type: 'button',
            style: {
              ...S.btn,
              display: 'inline-flex', alignItems: 'center', gap: '6px',
              whiteSpace: 'nowrap', flexWrap: 'nowrap', lineHeight: 1, padding: '6px 12px',
              background: active ? 'var(--dsw-alias-bg-inverse, #1f2937)' : 'transparent',
              color: active ? '#fff' : 'inherit',
              borderColor: active ? 'transparent' : 'var(--dsw-alias-border-subtle, rgba(128,128,128,.3))',
              fontWeight: active ? 600 : 400,
              cursor: 'pointer',
            },
            onClick: () => onSelect(host.name),
            title: host.error || '',
            'aria-pressed': active ? 'true' : 'false',
          },
            h('span', {
              style: {
                width: '8px', height: '8px', borderRadius: '50%',
                background: down ? C.error : C.success, flexShrink: 0, display: 'inline-block',
              },
            }),
            h('span', { style: { whiteSpace: 'nowrap', lineHeight: 1 } }, host.label || host.name),
            h('span', {
              style: {
                fontSize: '11px', lineHeight: 1, padding: '1px 5px', borderRadius: '4px',
                background: active ? 'rgba(255,255,255,.22)' : 'rgba(128,128,128,.16)',
                whiteSpace: 'nowrap', display: 'inline-block',
              },
            }, 'SSH'),
          )
        }),
        h('span', {
          style: {
            width: '1px', height: '20px', margin: '0 4px', flexShrink: 0,
            background: 'var(--dsw-alias-border-subtle, rgba(128,128,128,.3))',
          },
        }),
        h('button', {
          type: 'button',
          style: { ...S.btn, lineHeight: 1, padding: '6px 12px', whiteSpace: 'nowrap' },
          onClick: onAdd,
        }, t('hostAdd')),
      )
    }

    function HostRemoveConfirm({ host, onCancel, onConfirm, t }) {
      return h('div', {
        style: {
          display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center',
          marginTop: '8px', padding: '8px 10px', borderRadius: '6px',
          border: '1px solid #d64545', background: 'rgba(214,69,69,.08)',
        },
      },
        h('div', { style: { flex: '1 1 260px', fontSize: '12px', lineHeight: 1.5 } },
          h('strong', null, t('hostRemoveTitle', { name: host.label || host.name })),
          h('div', { style: { ...S.small, marginTop: 0 } }, t('hostRemoveDetail'))),
        h('button', {
          type: 'button',
          style: { ...S.btn, borderColor: '#d64545', color: '#d64545', fontWeight: 600 },
          onClick: onConfirm,
        }, t('hostRemoveConfirmBtn')),
        h('button', { type: 'button', style: S.btn, onClick: onCancel }, t('cancel')),
      )
    }

    function HostOverview({
      t, hosts, current, usages, onSelect, onEdit, pendingRemove,
      onRequestRemove, onCancelRemove, onConfirmRemove,
    }) {
      const rows = hosts || []
      const usageOf = (name) => {
        const u = usages && usages[name] ? usages[name] : null
        const used = u && typeof u.outbound_bytes === 'number' && Number.isFinite(u.outbound_bytes)
          ? u.outbound_bytes : null
        const host = rows.find((h) => h.name === name) || null
        const quota = host && Number(host.trafficQuotaGB) > 0 && Number.isFinite(Number(host.trafficQuotaGB))
          ? Number(host.trafficQuotaGB) : 0
        let text = '—'
        let title = t('vnstatUnavailable')
        if (used !== null) {
          text = formatBytes(used)
          if (quota > 0) {
            const budgetBytes = Math.round(quota * 1e9)
            const pct = Math.round((used * 1000) / budgetBytes) / 10
            text = `${text} / ${formatQuotaGb(quota)} (${formatPercent(pct)})`
          }
          title = `${t('hostMonthUsage')} · vnstat · ${t('cardUsage')}`
        }
        const usersText = u && typeof u.user_count === 'number'
          ? t('usersOnline', {
            total: u.user_count,
            online: Number(u.online_users) || 0,
            sessions: Number(u.online_count) || 0,
          })
          : '—'
        return { text, title, usersText }
      }
      const thCompact = { ...S.th, padding: '4px 6px' }
      const tdCompact = { ...S.td, padding: '4px 6px' }
      return h(CollapsiblePanel, { id: 'hosts', title: t('hostOverview'), t },
        rows.length === 0
          ? h('div', { style: S.empty }, t('hostOverviewEmpty'))
          : h('div', { style: S.tableWrap }, h('table', { style: { ...S.table, minWidth: '600px' } },
            h('thead', null, h('tr', null,
              h('th', { style: thCompact }, t('hostOverviewColHost')),
              h('th', { style: thCompact }, t('hostStatus')),
              h('th', { style: thCompact }, t('hostMonthUsage')),
              h('th', { style: thCompact }, t('cardUsers')),
              h('th', { style: { ...thCompact, textAlign: 'center', width: '104px', boxSizing: 'border-box' } }, t('colActions')),
            )),
            h('tbody', null, rows.map((host) => {
              const down = host.status === 'down'
              const usage = usageOf(host.name)
              return h('tr', {
                key: host.name,
                style: {
                  cursor: 'pointer',
                  background: host.name === current ? 'rgba(128,128,128,.14)' : undefined,
                },
                onClick: () => onSelect(host.name),
              },
                h('td', { style: { ...tdCompact, whiteSpace: 'nowrap', fontWeight: 500 } }, host.label || host.name),
                h('td', { style: { ...tdCompact, whiteSpace: 'nowrap' } },
                  h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                    h('span', {
                      style: {
                        width: '8px', height: '8px', minWidth: '8px', minHeight: '8px',
                        borderRadius: '50%', background: down ? C.error : C.success,
                        flexShrink: 0, display: 'inline-block',
                      },
                    }),
                    down ? t('hostStatusDown') : t('hostStatusOk'),
                    down && host.error
                      ? h('span', { style: S.small, title: host.error }, ` · ${String(host.error).slice(0, 40)}`)
                      : null,
                  )),
                h('td', { style: { ...tdCompact, whiteSpace: 'nowrap' }, title: usage.title }, usage.text),
                h('td', { style: { ...tdCompact, whiteSpace: 'nowrap' } }, usage.usersText),
                h('td', { style: { ...tdCompact, textAlign: 'center', whiteSpace: 'nowrap' } },
                  h('span', { style: { display: 'inline-flex', gap: '3px', justifyContent: 'center' } },
                    h('button', {
                      type: 'button',
                      style: { ...S.btn, padding: '2px 6px', fontSize: '12px' },
                      onClick: (e) => { e.stopPropagation(); onEdit(host) },
                    }, t('actEdit')),
                    h('button', {
                      type: 'button',
                      style: { ...S.btn, padding: '2px 6px', fontSize: '12px' },
                      onClick: (e) => { e.stopPropagation(); onRequestRemove(host) },
                    }, t('actDelete')),
                  )),
              )
            })),
          )),
        pendingRemove
          ? h(HostRemoveConfirm, {
            host: pendingRemove,
            onCancel: onCancelRemove,
            onConfirm: () => onConfirmRemove(pendingRemove.name),
            t,
          })
          : null,
      )
    }

    function HostOnboarding({ t, onAdd }) {
      const generate = 'ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_vps -C "vps"'
      const copy = 'ssh-copy-id -i ~/.ssh/id_ed25519_vps.pub root@VPS_ADDRESS'
      return h('div', { style: S.panel },
        h('div', { style: S.sectionTitle }, t('hostUnconfiguredTitle')),
        h('div', { style: { ...S.small, marginTop: 0 } }, t('hostUnconfiguredBody')),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep1')),
          h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep2')),
          h('pre', { style: S.codeBlock }, `${generate}\n${copy}`),
          h('div', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } }, t('hostSetupStep2Hint')),
          h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep3')),
        ),
        h('div', { style: S.btnRow },
          h('button', {
            type: 'button',
            style: btnStyle('primary', false),
            onClick: onAdd,
          }, t('hostAdd')),
        ),
      )
    }

    function HostForm({ t, host, defaults, credentialsAvailable, onClose, onSaved }) {
      const isEdit = Boolean(host)
      const hasStoredKey = Boolean(host && host.authType === 'credential' && host.keyMeta)
      const [form, setForm] = React.useState(() => ({
        name: host?.name || '',
        label: host?.label || '',
        host: host?.host || '',
        port: String(host?.port || 22),
        user: host?.user || (defaults && defaults.user) || 'root',
        authType: host?.authType === 'credential' ? 'credential' : 'keyPath',
        keyPath: host?.authType === 'credential' ? '' : (host?.keyPath || (isEdit ? '' : '~/.ssh/id_ed25519')),
        privateKey: '',
        agentPath: host?.agentPath || (defaults && defaults.agentPath) || '/usr/local/bin/vpn-agent',
        trafficQuotaT: (() => {
          const gb = host && Number.isFinite(Number(host.trafficQuotaGB))
            ? Number(host.trafficQuotaGB)
            : (defaults && Number.isFinite(Number(defaults.trafficQuotaGB)) ? Number(defaults.trafficQuotaGB) : 2000)
          return String(Math.round((gb / 1000) * 1000) / 1000)
        })(),
      }))
      const [busy, setBusy] = React.useState('')
      const [msg, setMsg] = React.useState(null)

      const setField = (key, value) => {
        setForm((prev) => ({ ...prev, [key]: value }))
        if (msg && msg.ok === false) setMsg(null)
      }

      const payload = () => {
        const body = {
          name: isEdit ? host.name : form.name.trim(),
          host: form.host.trim(),
          port: Number(String(form.port).trim()),
          user: form.user.trim(),
          authType: form.authType,
          keyPath: form.authType === 'keyPath' ? form.keyPath.trim() : '',
          agentPath: form.agentPath.trim(),
          trafficQuotaGB: Math.round(Number(String(form.trafficQuotaT).trim()) * 1000),
        }
        if (isEdit) body.label = form.label.trim()
        if (form.authType === 'credential' && form.privateKey.trim()) {
          body.privateKey = form.privateKey.trim()
        }
        return body
      }

      const validate = () => {
        if (!isEdit) {
          if (!form.name.trim()) return t('hostErrName')
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(form.name.trim())) return t('hostErrName')
        }
        if (!form.host.trim()) return t('hostErrAddress')
        const portText = String(form.port).trim()
        const port = Number(portText)
        if (portText === '' || !Number.isInteger(port) || port < 1 || port > 65535) return t('hostErrPort')
        if (!form.user.trim()) return t('hostErrUser')
        const quotaText = String(form.trafficQuotaT).trim()
        const quotaT = Number(quotaText)
        if (quotaText === '' || !Number.isFinite(quotaT) || quotaT < 0 || quotaT > 100) {
          return t('hostErrTrafficQuota')
        }
        if (form.authType === 'credential' && !form.privateKey.trim() && !hasStoredKey) return t('hostErrKey')
        return ''
      }

      const inputField = (label, key, extra = {}, wrapStyle = {}) => h('label', {
        style: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 160px', minWidth: 0, ...wrapStyle },
      },
        h('span', { style: { ...S.small, marginTop: 0 } }, label),
        h('input', {
          style: { ...S.input, width: '100%' },
          value: form[key],
          onChange: (e) => setField(key, e.target.value),
          ...extra,
        }),
      )

      const runTest = async () => {
        const error = validate()
        if (error) {
          setMsg({ ok: false, text: error })
          return
        }
        setBusy('test')
        setMsg(null)
        try {
          const data = await apiFetch('/hosts/test', { method: 'POST', body: payload() })
          const detail = data && data.detail ? data.detail : {}
          let text = t('hostTestOk', {
            period: detail.period || '—',
            active: Number(detail.services_active) || 0,
            users: Number(detail.users) || 0,
          })
          if (data && data.key_meta && data.key_meta.fingerprint) text = `${text} · ${data.key_meta.fingerprint}`
          setMsg({ ok: true, text })
        } catch (e) {
          setMsg({ ok: false, text: errMsg(e) })
        } finally {
          setBusy('')
        }
      }

      const runSave = async () => {
        const error = validate()
        if (error) {
          setMsg({ ok: false, text: error })
          return
        }
        setBusy('save')
        setMsg(null)
        try {
          const data = await apiFetch(isEdit ? '/hosts/update' : '/hosts/add', { method: 'POST', body: payload() })
          if (typeof onSaved === 'function') onSaved(data)
        } catch (e) {
          setMsg({ ok: false, text: errMsg(e) })
          setBusy('')
        }
      }

      return h('div', {
        style: { ...S.panel, gap: '12px', borderColor: 'var(--dsw-alias-border-strong, #94a3b8)' },
      },
        h('div', { style: S.panelHeader },
          h('div', { style: S.sectionTitle },
            isEdit ? `${t('hostEdit')}：${host.label || host.name}` : t('hostAdd')),
        ),
        h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', minWidth: 0 } },
          isEdit
            ? inputField(t('hostLabelLabel'), 'label', { placeholder: host.name })
            : inputField(t('hostNameLabel'), 'name', { placeholder: 'edge' }),
          inputField(t('hostAddressLabel'), 'host', { placeholder: t('hostAddressPlaceholder') }),
          inputField(t('hostPortLabel'), 'port', { type: 'number', min: 1, max: 65535 }),
          inputField(t('hostUserLabel'), 'user', { placeholder: 'root' }),
        ),
        h('div', {
          className: 'dsh-vps-host-fields',
          style: { display: 'grid', gap: '10px', minWidth: 0 },
        },
          inputField(t('hostTrafficQuotaLabel'), 'trafficQuotaT', {
            type: 'number', min: 0, max: 100, step: 0.1, placeholder: '2',
          }),
          h('div', {
            style: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 160px', minWidth: 0 },
          },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('hostAuthLabel')),
            selectControl({
              style: { ...S.select, width: '100%' },
              value: form.authType,
              onChange: (e) => setField('authType', e.target.value),
            },
              h('option', { value: 'keyPath' }, t('authKeyPath')),
              h('option', { value: 'credential' }, t('authCredential')),
            ),
          ),
          form.authType === 'keyPath'
            ? h('label', {
              style: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 220px', minWidth: 0 },
            },
              h('span', { style: { ...S.small, marginTop: 0 } }, t('hostKeyPathLabel')),
              h('input', {
                type: 'text',
                style: { ...S.input, width: '100%' },
                value: form.keyPath,
                autoComplete: 'off',
                spellCheck: false,
                placeholder: t('hostKeyPathPlaceholder'),
                onChange: (e) => setField('keyPath', e.target.value),
              }),
            )
            : null,
          inputField(t('hostAgentLabel'), 'agentPath', { placeholder: '/usr/local/bin/vpn-agent' },
            form.authType === 'credential' ? { gridColumn: 'span 2' } : {}),
        ),
        h('div', { style: { ...S.small, marginTop: 0, lineHeight: 1.5 } }, t('hostTrafficQuotaHint')),
        form.authType === 'keyPath'
          ? h('div', { style: { ...S.small, marginTop: 0, lineHeight: 1.5 } }, t('hostKeyPathHint'))
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 } },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('hostPrivateKeyLabel')),
            hasStoredKey
              ? h('div', { style: { ...S.small, marginTop: 0 } },
                t('hostPrivateKeyExisting', { fingerprint: (host.keyMeta && host.keyMeta.fingerprint) || '—' }))
              : null,
            !credentialsAvailable
              ? h('div', { style: S.warnNotice }, t('hostCredentialsUnavailable'))
              : h('textarea', {
                style: { ...S.input, ...S.keyTextarea },
                value: form.privateKey,
                autoComplete: 'off',
                spellCheck: false,
                placeholder: t('hostPrivateKeyPlaceholder'),
                onChange: (e) => setField('privateKey', e.target.value),
              }),
            h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } },
              t('hostPrivateKeyHint')),
          ),
        h('details', { style: S.details },
          h('summary', { style: S.summary }, t('hostKeySetupTitle')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' } },
            h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep1')),
            h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep2')),
            h('pre', { style: S.codeBlock },
              `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_vps -C "vps"\n`
              + `ssh-copy-id -i ~/.ssh/id_ed25519_vps.pub ${form.user.trim() || 'root'}@${form.host.trim() || 'VPS_ADDRESS'}`),
            h('div', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } },
              t('hostSetupStep2Hint')),
            h('div', { style: { fontSize: '12px', lineHeight: 1.6 } }, t('hostSetupStep3')),
          ),
        ),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            style: btnStyle('', busy !== ''),
            disabled: busy !== '',
            onClick: runTest,
          }, busy === 'test' ? t('hostTesting') : t('hostTest')),
          h('button', {
            type: 'button',
            style: btnStyle('primary', busy !== ''),
            disabled: busy !== '',
            onClick: runSave,
          }, busy === 'save' ? t('hostSaving') : t('hostSave')),
          h('button', {
            type: 'button',
            style: btnStyle('', busy !== ''),
            disabled: busy !== '',
            onClick: onClose,
          }, t('cancel')),
        ),
        msg ? h('div', { style: msg.ok ? S.successNotice : S.errorNotice }, msg.text) : null,
      )
    }

    function OverviewUserCard({ t, user, onRequestOnline }) {
      const online = onlineCount(user)
      const parts = onlineParts(user)
      const usedBytes = Number(user.used_bytes) || 0
      const upBytes = Number(user.uplink_bytes) || 0
      const downBytes = Number(user.downlink_bytes) || 0
      return h('div', {
        style: { ...S.onlineUserCard, ...(online > 0 ? S.onlineUserCardOnline : null) },
      },
        h('div', { style: S.onlineUserCardHeader },
          h('span', {
            style: { fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          }, user.name || '—'),
          h('span', { style: S.badge() }, roleLabel(user.role || 'user', t)),
        ),
        online > 0
          ? h('button', {
            type: 'button',
            style: S.onlineUserButton,
            title: t('onlineDetailHint'),
            onClick: () => onRequestOnline && onRequestOnline(user),
          },
            h(Dot, { color: C.success }),
            h('span', {
              style: {
                fontSize: '15px', fontWeight: 600, lineHeight: 1.1, color: C.success,
                textDecorationLine: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '3px',
              },
            }, t('cardOnline', { count: online })),
          )
          : h('div', { style: S.onlineUserOffline },
            h(Dot, { color: C.idle }),
            h('span', {
              style: { fontSize: '15px', fontWeight: 600, lineHeight: 1.1, color: C.secondary },
            }, t('onlineOffline')),
          ),
        parts.hasBreakdown
          ? h('div', { style: S.onlineUserBreakdown },
            t('onlineBreakdown', { vless: parts.vless, hy2: parts.hy2 }))
          : null,
        h('div', { style: S.onlineUserUsage },
          h('span', { style: S.onlineUserUsageLabel }, t('cardMonthUsage')),
          h('span', { style: S.onlineUserUsageValue }, formatBytes(usedBytes)),
          h('span', { style: S.onlineUserUsageDetail }, t('usageDetail', {
            up: formatBytes(upBytes),
            down: formatBytes(downBytes),
          })),
        ),
      )
    }

    function SummaryCards({ t, data, speed, speedError, quotaGb, onRequestOnline }) {
      const services = data.services || {}
      const svcDefs = [
        { key: 'xray', label: t('svcXray') },
        { key: 'hysteria-server', label: t('svcHysteria') },
        { key: 'anytls-server', label: t('svcAnytls') },
      ]
      const users = Array.isArray(data.users) ? data.users : []
      const online = users.filter((u) => onlineCount(u) > 0).length
      const totalOnline = users.reduce((sum, u) => sum + onlineCount(u), 0)
      const rolePriority = (u) => (u && u.role === 'owner' ? 0 : u && u.role === 'general' ? 1 : 2)
      const orderedUsers = users.slice().sort((a, b) => {
        const pa = rolePriority(a)
        const pb = rolePriority(b)
        if (pa !== pb) return pa - pb
        if (pa < 2) return 0
        return (onlineCount(b) > 0 ? 1 : 0) - (onlineCount(a) > 0 ? 1 : 0)
      })
      const activeServices = svcDefs.filter((svc) => services[svc.key] === 'active').length

      const outbound = typeof data.outbound_month_bytes === 'number' && Number.isFinite(data.outbound_month_bytes)
        ? data.outbound_month_bytes : null
      const quota = Number(quotaGb) > 0 && Number.isFinite(Number(quotaGb)) ? Number(quotaGb) : 0
      const budgetBytes = quota > 0 ? Math.round(quota * 1e9) : 0
      const gPct = outbound !== null && budgetBytes > 0
        ? Math.round((outbound * 1000) / budgetBytes) / 10 : null
      const usageAmount = outbound === null
        ? t('vnstatUnavailable')
        : (quota > 0
          ? t('usedOfBudget', { used: formatBytes(outbound), budget: formatQuotaGb(quota) })
          : formatBytes(outbound))
      let barTone = C.accent
      if (gPct !== null && gPct >= 100) barTone = C.error
      else if (gPct !== null && gPct >= 80) barTone = C.warn

      // Live rate comes from the dedicated /speed poll, falling back to
      // summary.speed only before the first /speed response arrives.
      const liveSpeed = speed || (data && data.speed) || null
      const speedStale = Boolean(liveSpeed && liveSpeed.stale === true)
      const speedUnavailable = Boolean(liveSpeed && liveSpeed.available === false)
      const protocols = liveSpeed && liveSpeed.protocols && typeof liveSpeed.protocols === 'object'
        ? liveSpeed.protocols : {}
      const protocolSpeedText = (protoRaw) => {
        if (speedUnavailable) return t('speedUnavailable')
        if (!protoRaw || typeof protoRaw !== 'object') return '—'
        if (protoRaw.available === false) return t('speedUnavailable')
        return t('speedCell', {
          down: formatBps(protoRaw.down_bps),
          up: formatBps(protoRaw.up_bps),
        })
      }
      const speedTotalText = speedUnavailable
        ? t('speedUnavailable')
        : (liveSpeed && liveSpeed.total && typeof liveSpeed.total === 'object'
          ? t('speedCell', {
            down: formatBps(liveSpeed.total.down_bps),
            up: formatBps(liveSpeed.total.up_bps),
          })
          : '—')
      const speedSampleSec = (() => {
        if (!liveSpeed) return 2
        const raw = liveSpeed.interval_seconds !== undefined && liveSpeed.interval_seconds !== null
          ? liveSpeed.interval_seconds : liveSpeed.sample_seconds
        const n = numericOrNull(raw)
        return n !== null && n > 0 ? Number(n.toFixed(1)) : 2
      })()
      const speedUpdatedAt = (() => {
        if (!liveSpeed) return '—'
        if (typeof liveSpeed.ts === 'string' && liveSpeed.ts) return fmtLocalTime(liveSpeed.ts)
        const epoch = numericOrNull(liveSpeed.ts_epoch)
        return epoch !== null ? fmtLocalTime(epoch * 1000) : '—'
      })()
      const speedStatusLines = []
      if (speedUnavailable) speedStatusLines.push(t('speedUnavailable'))
      if (speedStale) speedStatusLines.push(t('speedStale'))
      if (speedError) speedStatusLines.push(`${t('speedStalePrefix')} ${speedError}`)
      let speedBadge = null
      if (speedUnavailable) speedBadge = { text: t('speedUnavailable'), color: C.warn }
      else if (speedStale) speedBadge = { text: t('speedStale'), color: C.warn }
      else if (liveSpeed) speedBadge = { text: t('live'), color: C.success }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 } },
        h('div', { style: S.row },
          h(Card, {
            label: t('cardServices'),
            headerRight: h('span', {
              style: { marginLeft: 'auto', fontSize: '11px', color: C.secondary, whiteSpace: 'nowrap' },
            }, `${activeServices}/${svcDefs.length}`),
          },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
              svcDefs.map((svc) => {
                const raw = services[svc.key]
                let dot = C.idle
                let txt = t('svcUnknown')
                let color = C.secondary
                if (raw === 'active') { dot = C.success; txt = t('svcActive'); color = C.success }
                else if (raw === 'inactive' || raw === 'failed') { dot = C.error; txt = t('svcInactive'); color = C.error }
                return h('div', { key: svc.key, style: S.serviceRow },
                  h(Dot, { color: dot }),
                  h('span', { style: { fontWeight: 500, whiteSpace: 'nowrap' } }, svc.label),
                  h('span', { style: { marginLeft: 'auto', fontSize: '11px', color, whiteSpace: 'nowrap' } }, txt),
                )
              }),
            ),
          ),
          h(Card, {
            label: t('cardUsage'),
            value: gPct === null ? '—' : formatPercent(gPct),
            pct: gPct,
            tone: barTone,
            detail: `${usageAmount} · ${t('usageMeta', { period: data.period || '—' })}`,
          }),
          h(Card, {
            label: t('cardUsers'),
            value: String(users.length),
            detail: t('usersOnline', { total: users.length, online, sessions: totalOnline }),
          }),
          h(Card, {
            label: t('cardSpeed'),
            headerRight: speedBadge
              ? h('span', { style: { ...S.badge(speedBadge.color), marginLeft: 'auto' } }, speedBadge.text)
              : null,
            detail: liveSpeed
              ? t('speedMeta', { sec: speedSampleSec, time: speedUpdatedAt })
              : t('speedLoading'),
            lines: speedStatusLines,
          },
            liveSpeed
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                h('div', { style: S.serviceRow },
                  h('span', { style: { fontWeight: 500, whiteSpace: 'nowrap' } }, t('protoVless')),
                  h('span', {
                    style: {
                      marginLeft: 'auto', fontSize: '11px', color: C.secondary,
                      whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
                    },
                  }, protocolSpeedText(protocols.vless)),
                ),
                h('div', { style: S.serviceRow },
                  h('span', { style: { fontWeight: 500, whiteSpace: 'nowrap' } }, t('svcHysteria')),
                  h('span', {
                    style: {
                      marginLeft: 'auto', fontSize: '11px', color: C.secondary,
                      whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
                    },
                  }, protocolSpeedText(protocols.hysteria2)),
                ),
                h('div', { style: S.serviceRow },
                  h('span', { style: { fontWeight: 500, whiteSpace: 'nowrap' } }, t('protoAnytls')),
                  h('span', {
                    style: {
                      marginLeft: 'auto', fontSize: '11px', color: C.secondary, whiteSpace: 'nowrap',
                    },
                  }, t('speedNotCounted')),
                ),
                h('div', { style: { ...S.divider, margin: '3px 0' } }),
                h('div', { style: S.serviceRow },
                  h('span', { style: { fontWeight: 500, whiteSpace: 'nowrap' } }, t('speedTotal')),
                  h('span', {
                    style: {
                      marginLeft: 'auto', fontSize: '11px', color: C.text,
                      whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
                    },
                  }, speedTotalText),
                ),
              )
              : null,
          ),
        ),
        users.length > 0
          ? h('div', { style: S.onlineUserGrid },
            orderedUsers.map((user) => h(OverviewUserCard, {
              key: user.name || 'user',
              t,
              user,
              onRequestOnline,
            })),
          )
          : null,
      )
    }

    function UsersPanel({
      t, summary, speed, speedError, onRequestAdd, addDisabled, onRequestLinks, onRequestEdit,
      onRequestToggle, onRequestReset, onRequestDelete, onRequestOnline,
      linkBusyName, busy,
    }) {
      const users = Array.isArray(summary.users) ? summary.users : []
      const [onlyOnline, setOnlyOnline] = React.useState(false)
      const onlineUserCount = users.filter((u) => onlineCount(u) > 0).length
      const totalOnline = users.reduce((sum, u) => sum + onlineCount(u), 0)
      const offlineUserCount = users.length - onlineUserCount
      const visibleUsers = onlyOnline ? users.filter((u) => onlineCount(u) > 0) : users
      const actionStyle = (kind, disabled) => ({ ...btnStyle(kind, disabled), ...S.actionBtn })
      const speedNotices = []
      if (speed && speed.available === false) speedNotices.push(t('speedUnavailable'))
      if (speed && speed.stale === true) speedNotices.push(t('speedStale'))
      if (speedError) speedNotices.push(`${t('speedStalePrefix')} ${speedError}`)

      const th = (label, key) => h('th', { key, style: S.th }, label)

      const addButton = h('button', {
        type: 'button',
        style: btnStyle('smPrimary', addDisabled),
        disabled: addDisabled,
        onClick: onRequestAdd,
      }, t('addUser'))

      const onlineSummary = h('div', { style: S.usersOnlineSummary },
        h('div', { style: S.usersOnlineSummaryTop },
          h('div', { style: S.onlineStat },
            h('span', { style: S.onlineStatLabel }, t('onlineUsersLabel')),
            h('span', {
              style: { ...S.onlineStatValue, color: onlineUserCount > 0 ? C.success : C.text },
            }, `${onlineUserCount}/${users.length}`),
          ),
          h('div', { style: S.onlineStat },
            h('span', { style: S.onlineStatLabel }, t('onlineCountLabel')),
            h('span', {
              style: { ...S.onlineStatValue, color: totalOnline > 0 ? C.success : C.text },
            }, String(totalOnline)),
          ),
          h('div', { style: S.onlineStat },
            h('span', { style: S.onlineStatLabel }, t('offlineUsersLabel')),
            h('span', { style: { ...S.onlineStatValue, color: C.secondary } }, String(offlineUserCount)),
          ),
          h('label', { style: { ...S.checkLabel, marginLeft: 'auto' } },
            h('input', {
              type: 'checkbox',
              checked: onlyOnline,
              onChange: (e) => setOnlyOnline(e.target.checked),
            }),
            h('span', null, t('onlyOnline')),
          ),
        ),
        h('div', { style: { ...S.small, marginTop: 0 } }, t('onlineMetricNote')),
      )

      return h(CollapsiblePanel, {
        id: 'users',
        title: t('usersTitle'),
        t,
        actions: addButton,
        extra: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } }, t('usersRoleNote')),
          h('div', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.5 } }, t('hy2RestartNote')),
        ),
      },
        users.length === 0
          ? h('div', { style: S.empty }, t('usersEmpty'))
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 } },
            onlineSummary,
            speedNotices.length > 0
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                speedNotices.map((line, i) => h('div', {
                  key: `speed-status-${i}`,
                  style: S.warnNotice,
                }, line)))
              : null,
            visibleUsers.length === 0
              ? h('div', { style: S.empty }, t('onlineFilterEmpty'))
              : h('div', { style: { ...S.tableWrap, ...S.usersScroll } },
                h('table', { style: { ...S.table, minWidth: '1600px' } },
                  h('thead', null, h('tr', null,
                    th(t('colUser'), 'user'),
                    th(t('colOnline'), 'online'),
                    th(t('colProtocols'), 'protocols'),
                    th(t('colLiveSpeed'), 'liveSpeed'),
                    th(t('colUsage'), 'usage'),
                    th(t('colQuota'), 'quota'),
                    th(t('colLimit'), 'limit'),
                    th(t('colStatus'), 'status'),
                    th(t('colActions'), 'actions'),
                  )),
                  h('tbody', null, visibleUsers.map((user) => {
                    const role = user.role || 'user'
                    const proto = user.protocols || {}
                    const quotaBytes = Number(user.quota_bytes) || 0
                    const usedBytes = Number(user.used_bytes) || 0
                    const unlimited = role === 'owner' || !(quotaBytes > 0)
                    let pct = typeof user.percent === 'number' && Number.isFinite(user.percent)
                      ? user.percent : null
                    if (pct === null && quotaBytes > 0) {
                      pct = Math.round((usedBytes * 10000) / quotaBytes) / 100
                    }
                    const tone = pct !== null && pct >= 100
                      ? C.error : pct !== null && pct >= 80 ? C.warn : C.accent
                    let statusText = t('statusActive')
                    let statusColor = C.success
                    if (user.enabled === false) {
                      statusText = t('statusDisabled')
                      statusColor = C.idle
                    } else if (user.blocked_reason === 'quota') {
                      statusText = t('statusQuotaBlocked')
                      statusColor = C.error
                    } else if (user.blocked_reason === 'global') {
                      statusText = t('statusGlobalBlocked')
                      statusColor = C.warn
                    }
                    const linkBusy = linkBusyName === user.name
                    const online = onlineCount(user)
                    const limitInfo = downloadLimitInfo(user, summary, t)
                    const liveSpeedInfo = userLiveSpeed(speed, user.name, t)
                    const rowBusy = busy || Boolean(linkBusyName)
                    const actions = []
                    actions.push(h('button', {
                      key: 'links',
                      type: 'button',
                      style: actionStyle('sm', rowBusy),
                      disabled: rowBusy,
                      onClick: () => onRequestLinks(user),
                    }, linkBusy ? t('actLinksLoading') : t('actLinks')))
                    if (role !== 'owner') {
                      actions.push(h('button', {
                        key: 'edit',
                        type: 'button',
                        style: actionStyle('sm', rowBusy),
                        disabled: rowBusy,
                        onClick: () => onRequestEdit(user),
                      }, t('actEdit')))
                    }
                    if (role !== 'owner') {
                      actions.push(h('button', {
                        key: 'toggle',
                        type: 'button',
                        style: actionStyle('sm', rowBusy),
                        disabled: rowBusy,
                        onClick: () => onRequestToggle(user),
                      }, user.enabled === false ? t('actEnable') : t('actDisable')))
                    }
                    actions.push(h('button', {
                      key: 'reset',
                      type: 'button',
                      style: actionStyle('sm', rowBusy),
                      disabled: rowBusy,
                      onClick: () => onRequestReset(user),
                    }, t('actReset')))
                    if (role !== 'owner' && role !== 'general') {
                      actions.push(h('button', {
                        key: 'delete',
                        type: 'button',
                        style: actionStyle('smDanger', rowBusy),
                        disabled: rowBusy,
                        onClick: () => onRequestDelete(user),
                      }, t('actDelete')))
                    }
                    return h('tr', { key: user.name || role },
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        h('div', { style: S.inlineCell },
                          h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap' } }, user.name || '—'),
                          h('span', { style: S.badge() }, roleLabel(role, t)),
                        )),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        online > 0
                          ? h('button', {
                            type: 'button',
                            style: S.onlineLink,
                            title: t('onlineDetailHint'),
                            onClick: () => onRequestOnline && onRequestOnline(user),
                          },
                            h(Dot, { color: C.success }),
                            h('span', null, onlineCellLabel(user, t)),
                          )
                          : h('span', {
                            style: { display: 'inline-flex', alignItems: 'center', gap: '5px', color: C.secondary },
                          },
                            h(Dot, { color: C.idle }),
                            t('onlineOffline'),
                          ),
                      ),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'nowrap', alignItems: 'center' } },
                          proto.vless ? h('span', { key: 'v', style: S.badge(C.accent) }, t('protoVless')) : null,
                          proto.hysteria2 ? h('span', { key: 'h', style: S.badge(C.accent) }, t('protoHy2')) : null,
                          proto.anytls ? h('span', { key: 'a', style: S.badge(C.accent) }, t('protoAnytls')) : null,
                          (!proto.vless && !proto.hysteria2 && !proto.anytls) ? '—' : null,
                        )),
                      h('td', {
                        style: { ...S.td, whiteSpace: 'nowrap' },
                        title: liveSpeedInfo.title || undefined,
                      },
                        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
                          h('span', {
                            style: {
                              fontVariantNumeric: 'tabular-nums',
                              color: liveSpeedInfo.unavailable
                                ? C.warn : (liveSpeedInfo.hasEntry ? C.text : C.secondary),
                            },
                          }, liveSpeedInfo.text),
                          liveSpeedInfo.stale
                            ? h('span', { style: { fontSize: '11px', color: C.warn } }, t('speedStale'))
                            : null,
                        )),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        h('div', { style: S.inlineCell },
                          h('span', { style: { fontWeight: 500 } }, formatBytes(usedBytes)),
                          h('span', {
                            style: { fontSize: '11px', color: C.secondary },
                          }, t('usageDetail', {
                            up: formatBytes(user.uplink_bytes),
                            down: formatBytes(user.downlink_bytes),
                          })),
                        ),
                      ),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        unlimited
                          ? h('span', { style: { color: C.secondary, whiteSpace: 'nowrap' } }, t('quotaUnlimited'))
                          : h('div', { style: S.quotaLine },
                            h('span', { style: { minWidth: '64px' } },
                              t('quotaGbValue', { gb: formatGb(user.quota_gb) })),
                            h('div', { style: { ...S.bar, ...S.quotaBar } },
                              h('div', { style: S.barFill(pct || 0, tone) })),
                            h('span', {
                              style: { fontSize: '11px', color: tone, minWidth: '44px', textAlign: 'right' },
                            }, formatPercent(pct)),
                          ),
                      ),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
                          h('span', { style: { fontWeight: 500 } }, limitInfo.valueText),
                          h('span', { style: { fontSize: '11px', color: C.secondary } }, limitInfo.sourceText),
                        )),
                      h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', color: statusColor } },
                          h(Dot, { color: statusColor }),
                          h('span', null, statusText),
                        )),
                      h('td', { style: S.td }, h('div', { style: S.rowActions }, actions)),
                    )
                  })),
                ))
          )
      )
    }

    function SpeedLimitPanel({ t, summary, requestConfirm, saveSpeedLimit }) {
      const agentSettings = summary && summary.settings ? summary.settings : null
      const speedLimit = summary && summary.speed_limit ? summary.speed_limit : null
      const [draft, setDraft] = React.useState(() => makeSpeedDraft(agentSettings))
      const [errors, setErrors] = React.useState({})
      const [status, setStatus] = React.useState('')
      const speedLimitDirtyRef = React.useRef(false)
      const speedLimitSyncedRef = React.useRef(speedDraftSignature(agentSettings))
      const service = speedLimit && typeof speedLimit.service === 'string' ? speedLimit.service : ''
      const serviceActive = service === 'active'
      const unavailable = !agentSettings

      React.useEffect(() => {
        if (!agentSettings) return
        const sig = speedDraftSignature(agentSettings)
        if (speedLimitDirtyRef.current) return
        if (sig !== speedLimitSyncedRef.current) {
          speedLimitSyncedRef.current = sig
          setDraft(makeSpeedDraft(agentSettings))
        }
      }, [summary, agentSettings])

      const setField = (key, value) => {
        speedLimitDirtyRef.current = true
        setDraft((d) => ({ ...d, [key]: value }))
        setStatus('')
        setErrors((prev) => (prev && prev[key] ? { ...prev, [key]: '' } : prev))
      }

      const onSaveClick = () => {
        if (!agentSettings) return
        const errs = {}
        if (typeof draft.enabled !== 'boolean') errs.enabled = t('errSpeedEnabled')
        const defaultParsed = parseLimitInput(draft.defaultMbps, 1, 100, t('errSpeedDefault'))
        const generalParsed = parseLimitInput(draft.generalMbps, 1, 100, t('errSpeedGeneral'))
        const hy2Parsed = parseLimitInput(draft.hy2Mbps, 0, 1000, t('errSpeedHy2'))
        if (defaultParsed.error) errs.defaultMbps = defaultParsed.error
        if (generalParsed.error) errs.generalMbps = generalParsed.error
        if (hy2Parsed.error) errs.hy2Mbps = hy2Parsed.error
        setErrors(errs)
        if (Object.keys(errs).length > 0) return
        const values = {
          speed_limit_enabled: draft.enabled === true,
          default_download_limit_mbps: defaultParsed.value,
          general_download_limit_mbps: generalParsed.value,
          hysteria2_download_limit_mbps: hy2Parsed.value,
        }
        const lines = speedChangeLines(agentSettings, values, t)
        requestConfirm({
          title: t('speedConfirmTitle'),
          lines,
          confirmLabel: t('save'),
          run: async () => {
            const res = await saveSpeedLimit(values)
            const savedSettings = res && res.settings && typeof res.settings === 'object'
              ? { ...agentSettings, ...res.settings }
              : { ...agentSettings, ...values }
            speedLimitDirtyRef.current = false
            speedLimitSyncedRef.current = speedDraftSignature(savedSettings)
            setDraft(makeSpeedDraft(savedSettings))
            setStatus(t('saved'))
          },
        })
      }

      const field = (label, key, hint, min, max) => h('label', { style: S.speedField },
        h('span', { style: { ...S.small, marginTop: 0 } }, label),
        h('input', {
          type: 'number',
          min,
          max,
          step: 1,
          value: draft[key],
          disabled: unavailable,
          style: { ...S.input, width: '100%' },
          onChange: (e) => setField(key, e.target.value),
        }),
        h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.4 } }, hint),
        errors[key] ? h('span', { style: { fontSize: '11px', color: C.error } }, errors[key]) : null,
      )

      return h(CollapsiblePanel, {
        id: 'speed',
        title: t('speedSectionTitle'),
        t,
      },
        unavailable
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('speedNeedSummary'))
          : h('div', { style: S.serviceRow },
            h(Dot, { color: serviceActive ? C.success : C.warn }),
            h('span', { style: { fontWeight: 500 } }, t('speedServiceLabel')),
            h('span', {
              style: {
                marginLeft: 'auto', fontSize: '11px', whiteSpace: 'nowrap',
                color: serviceActive ? C.success : C.warn,
              },
            }, serviceActive
              ? t('svcActive')
              : t('speedServiceInactive', { status: service || t('svcUnknown') })),
          ),
        h('div', { style: S.checkRow },
          h('label', { style: S.checkLabel },
            h('input', {
              type: 'checkbox',
              checked: draft.enabled === true,
              disabled: unavailable,
              onChange: (e) => setField('enabled', e.target.checked),
            }),
            h('span', null, t('speedEnabled')),
          ),
        ),
        errors.enabled
          ? h('span', { style: { fontSize: '11px', color: C.error } }, errors.enabled)
          : null,
        draft.enabled === false
          ? h('div', { style: S.warnNotice }, t('speedDisabledNotice'))
          : null,
        h('div', { style: S.speedGrid },
          field(t('speedDefaultLabel'), 'defaultMbps', t('speedDefaultHint'), 1, 100),
          field(t('speedGeneralLabel'), 'generalMbps', t('speedGeneralHint'), 1, 100),
          field(t('speedHy2Label'), 'hy2Mbps', t('speedHy2Hint'), 0, 1000),
        ),
        h('div', { style: S.notifyGroup },
          h('span', { style: S.notifyGroupTitle }, t('speedNotesTitle')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteDownload')),
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteVless')),
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteHy2')),
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteAnytls')),
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteOff')),
            h('span', { style: { fontSize: '12px', color: C.secondary, lineHeight: 1.5 } }, t('speedNoteApply')),
          ),
        ),
        h('div', { style: S.btnRow },
          h('button', {
            type: 'button',
            style: btnStyle('smPrimary', unavailable),
            disabled: unavailable,
            onClick: onSaveClick,
          }, t('speedSave')),
          status
            ? h('span', { style: { ...S.small, marginTop: 0, color: C.success } }, status)
            : null,
        ),
      )
    }

    function NotifyPanel({
      t, settings, settingsError, targets, targetsError,
      requestConfirm, saveNotify, onReloadSettings, reloadingSettings, hostName,
    }) {
      const [notifyDraft, setNotifyDraft] = React.useState(() => makeNotifyDraft(settings && settings.notify))
      const [notifyStatus, setNotifyStatus] = React.useState('')
      const notifyDirtyRef = React.useRef(false)
      const notifySyncedRef = React.useRef(settings && settings.notify ? notifySignature(settings.notify) : '')
      const [manualTarget, setManualTarget] = React.useState(false)
      const [testBusy, setTestBusy] = React.useState(false)
      const [testResult, setTestResult] = React.useState(null)

      React.useEffect(() => {
        if (!settings || !settings.notify) return
        const sig = notifySignature(settings.notify)
        if (notifyDirtyRef.current) return
        if (sig !== notifySyncedRef.current) {
          notifySyncedRef.current = sig
          setNotifyDraft(makeNotifyDraft(settings.notify))
        }
      }, [settings])

      const notifyLoaded = Boolean(settings && settings.notify)
      const notifyDisabled = !notifyLoaded

      const setNotifyField = (key, value) => {
        notifyDirtyRef.current = true
        setNotifyDraft((d) => ({ ...d, [key]: value }))
        setNotifyStatus('')
      }
      const setTargetFields = (botId, targetId) => {
        notifyDirtyRef.current = true
        setNotifyDraft((d) => ({ ...d, botId, targetId }))
        setNotifyStatus('')
      }

      const onSaveNotifyClick = () => {
        if (!notifyLoaded) return
        const payload = {
          enabled: notifyDraft.enabled === true,
          botId: String(notifyDraft.botId || '').trim(),
          targetId: String(notifyDraft.targetId || '').trim(),
          format: notifyDraft.format === 'markdown' ? 'markdown' : 'plain',
          user80: notifyDraft.user80 === true,
          user100: notifyDraft.user100 === true,
          global80: notifyDraft.global80 === true,
          global100: notifyDraft.global100 === true,
          daily: notifyDraft.daily === true,
          monthly: notifyDraft.monthly === true,
        }
        const lines = notifyChangeLines(settings.notify, payload, t)
        requestConfirm({
          title: t('notifyConfirmTitle'),
          lines,
          confirmLabel: t('save'),
          run: async () => {
            const res = await saveNotify(payload)
            const savedNotify = res && res.notify ? res.notify : payload
            notifyDirtyRef.current = false
            notifySyncedRef.current = notifySignature(savedNotify)
            setNotifyDraft(makeNotifyDraft(savedNotify))
            setNotifyStatus(t('saved'))
          },
        })
      }

      const onTestClick = async () => {
        if (testBusy) return
        setTestBusy(true)
        setTestResult(null)
        try {
          const d = await apiFetch(hostPath('/notify/test', hostName), { method: 'POST', body: {} })
          const delivery = d && typeof d.delivery === 'object' && d.delivery ? d.delivery : null
          const status = delivery && typeof delivery.status === 'string' ? delivery.status : 'failed'
          const reason = delivery && delivery.reason ? String(delivery.reason) : ''
          setTestResult({ status, reason })
        } catch (e) {
          setTestResult({ error: errMsg(e) })
        } finally {
          setTestBusy(false)
        }
      }

      const targetsPayload = targets || null
      const targetList = targetsPayload && Array.isArray(targetsPayload.targets) ? targetsPayload.targets : []
      const targetsAvailable = Boolean(targetsPayload && targetsPayload.available)
      const selectable = targetsAvailable && targetList.length > 0
      const showSelect = selectable && !manualTarget
      const currentBotId = String(notifyDraft.botId || '')
      const currentTargetId = String(notifyDraft.targetId || '')
      const hasCurrent = Boolean(currentBotId || currentTargetId)
      const currentValue = targetValue(currentBotId, currentTargetId)
      const currentInList = targetList.some((x) => x && x.botId === currentBotId && x.targetId === currentTargetId)
      const seenTargets = new Set()
      const targetOptions = []
      for (const x of targetList) {
        if (!x || typeof x.targetId !== 'string') continue
        const val = targetValue(x.botId, x.targetId)
        if (seenTargets.has(val)) continue
        seenTargets.add(val)
        const displayName = x.name || x.targetId
        const channel = x.channel ? ` · ${x.channel}` : ''
        const kind = x.kind ? ` (${x.kind})` : ''
        targetOptions.push(h('option', { key: `t-${val}`, value: val }, `${displayName}${channel}${kind}`))
      }

      const check = (label, checked, disabled, onChange) => h('label', {
        style: { ...S.checkLabel, opacity: disabled ? 0.6 : 1 },
      },
        h('input', {
          type: 'checkbox',
          checked: Boolean(checked),
          disabled: Boolean(disabled),
          onChange: (e) => onChange(e.target.checked),
        }),
        h('span', null, label),
      )

      const reloadButton = h('button', {
        type: 'button',
        style: btnStyle('sm', Boolean(reloadingSettings)),
        disabled: Boolean(reloadingSettings),
        onClick: onReloadSettings,
      }, reloadingSettings ? t('reloadingSettings') : t('reloadSettings'))

      return h(CollapsiblePanel, {
        id: 'notify',
        title: t('notifySectionTitle'),
        t,
        actions: reloadButton,
      },
        settingsError
          ? h('div', { style: S.errorNotice },
            settings ? `${t('settingsStalePrefix')} ${settingsError}` : settingsError)
          : null,
        !settings
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('notifyUnavailable'))
          : null,
        settings && settings.dsh_im_available === false
          ? h('div', { style: S.warnNotice }, t('dshImUnavailable'))
          : null,
        targetsError ? h('div', { style: S.errorNotice }, targetsError) : null,
        targetsPayload && targetsPayload.error
          ? h('div', { style: S.warnNotice }, targetsPayload.error)
          : null,
        settings && !settings.notify_ready
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('notifyNotReady'))
          : null,

        h('div', { style: S.checkRow },
          check(t('notifyEnabled'), notifyDraft.enabled, notifyDisabled,
            (checked) => setNotifyField('enabled', checked)),
        ),

        h('div', { style: S.notifyColumns },
          h('div', { style: S.notifyTargetField },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('notifyTarget')),
            showSelect
              ? selectControl({
                style: { ...S.select, width: '100%', minWidth: 0, opacity: notifyDisabled ? 0.6 : 1 },
                value: hasCurrent ? currentValue : '',
                disabled: notifyDisabled,
                onChange: (e) => {
                  const val = e.target.value
                  if (val === '__manual__') {
                    setManualTarget(true)
                    return
                  }
                  if (!val) {
                    setTargetFields('', '')
                    return
                  }
                  const pair = parseTargetValue(val)
                  if (pair) setTargetFields(pair[0], pair[1])
                },
              },
                h('option', { key: 'empty', value: '' }, t('chooseTarget')),
                hasCurrent && !currentInList
                  ? h('option', { key: 'current', value: currentValue },
                    t('currentTargetOption', { botId: currentBotId || '—', targetId: currentTargetId || '—' }))
                  : null,
                targetOptions,
                h('option', { key: 'manual', value: '__manual__' }, t('manualTarget')),
              )
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
                h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', minWidth: 0 } },
                  h('label', { style: S.fieldWrapWide },
                    h('span', { style: { fontSize: '11px', color: C.secondary } }, t('botIdLabel')),
                    h('input', {
                      type: 'text',
                      value: notifyDraft.botId || '',
                      disabled: notifyDisabled,
                      autoComplete: 'off',
                      spellCheck: false,
                      style: { ...S.input, width: '100%', opacity: notifyDisabled ? 0.6 : 1 },
                      onChange: (e) => setTargetFields(e.target.value, notifyDraft.targetId || ''),
                    }),
                  ),
                  h('label', { style: S.fieldWrapWide },
                    h('span', { style: { fontSize: '11px', color: C.secondary } }, t('targetIdLabel')),
                    h('input', {
                      type: 'text',
                      value: notifyDraft.targetId || '',
                      disabled: notifyDisabled,
                      autoComplete: 'off',
                      spellCheck: false,
                      style: { ...S.input, width: '100%', opacity: notifyDisabled ? 0.6 : 1 },
                      onChange: (e) => setTargetFields(notifyDraft.botId || '', e.target.value),
                    }),
                  ),
                ),
                selectable
                  ? h('div', null,
                    h('button', {
                      type: 'button',
                      style: btnStyle('sm', notifyDisabled),
                      disabled: notifyDisabled,
                      onClick: () => setManualTarget(false),
                    }, t('useTargetList')))
                  : (notifyLoaded ? h('div', { style: { ...S.small, marginTop: 0 } }, t('targetsUnavailable')) : null),
              ),
          ),
          h('div', { style: S.notifyFormatField },
            h('span', { style: { ...S.small, marginTop: 0 } }, t('notifyFormat')),
            selectControl({
              value: notifyDraft.format,
              disabled: notifyDisabled,
              style: { ...S.select, width: '100%', minWidth: 0, opacity: notifyDisabled ? 0.6 : 1 },
              onChange: (e) => setNotifyField('format', e.target.value),
            },
              h('option', { key: 'plain', value: 'plain' }, t('formatPlain')),
              h('option', { key: 'markdown', value: 'markdown' }, t('formatMarkdown')),
            ),
          ),
        ),

        h('div', { style: S.notifyColumns },
          h('div', { style: S.notifyGroup },
            h('span', { style: S.notifyGroupTitle }, t('notifyThresholds')),
            h('div', { style: S.notifyThresholdGrid },
              check(t('notifyUser80'), notifyDraft.user80, notifyDisabled, (v) => setNotifyField('user80', v)),
              check(t('notifyUser100'), notifyDraft.user100, notifyDisabled, (v) => setNotifyField('user100', v)),
              check(t('notifyGlobal80'), notifyDraft.global80, notifyDisabled, (v) => setNotifyField('global80', v)),
              check(t('notifyGlobal100'), notifyDraft.global100, notifyDisabled, (v) => setNotifyField('global100', v)),
            ),
          ),
          h('div', { style: S.notifyGroup },
            h('span', { style: S.notifyGroupTitle }, t('notifyDigests')),
            h('div', { style: S.checkRow },
              check(t('notifyDaily'), notifyDraft.daily, notifyDisabled, (v) => setNotifyField('daily', v)),
              check(t('notifyMonthly'), notifyDraft.monthly, notifyDisabled, (v) => setNotifyField('monthly', v)),
            ),
            h('span', { style: { fontSize: '11px', color: C.secondary, lineHeight: 1.45 } }, t('digestNote')),
          ),
        ),

        h('div', {
          style: {
            display: 'flex', gap: '8px 16px', flexWrap: 'wrap', alignItems: 'center',
            justifyContent: 'space-between', minWidth: 0,
          },
        },
          h('div', { style: S.btnRow },
            h('button', {
              type: 'button',
              style: btnStyle('smPrimary', notifyDisabled),
              disabled: notifyDisabled,
              onClick: onSaveNotifyClick,
            }, t('notifySave')),
            h('button', {
              type: 'button',
              style: btnStyle('sm', testBusy || notifyDisabled),
              disabled: testBusy || notifyDisabled,
              onClick: onTestClick,
            }, testBusy ? t('notifyTestBusy') : t('notifyTest')),
            notifyStatus
              ? h('span', { style: { ...S.small, marginTop: 0, color: C.success } }, notifyStatus)
              : null,
          ),
          h('span', { style: { ...S.small, marginTop: 0 } }, t('notifyTestHint')),
        ),
        testResult
          ? (testResult.error
            ? h('div', { style: S.errorNotice }, testResult.error)
            : (() => {
              const info = testStatusInfo(testResult.status, t)
              const noticeStyle = info.tone === 'success'
                ? S.successNotice : info.tone === 'error' ? S.errorNotice : S.warnNotice
              return h('div', { style: noticeStyle },
                info.text,
                testResult.reason
                  ? h('div', { style: { marginTop: '4px' } }, t('testReason', { reason: testResult.reason }))
                  : null,
              )
            })())
          : null,
      )
    }

    function EventsPanel({ t, events, error, loading }) {
      const list = Array.isArray(events) ? events : []
      return h(CollapsiblePanel, {
        id: 'events',
        title: t('eventsTitle'),
        t,
        extra: t('eventsNote'),
      },
        error ? h('div', { style: S.errorNotice }, error) : null,
        loading && list.length === 0
          ? h('div', { style: { ...S.small, marginTop: 0 } }, t('loading'))
          : list.length === 0
            ? (error ? null : h('div', { style: S.empty }, t('eventsEmpty')))
            : h('div', { style: S.tableWrap },
              h('table', { style: { ...S.table, minWidth: '560px' } },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th }, t('colTime')),
                  h('th', { style: S.th }, t('colKind')),
                  h('th', { style: S.th }, t('colEventUser')),
                  h('th', { style: S.th }, t('colDetail')),
                )),
                h('tbody', null, list.map((ev, i) => h('tr', {
                  key: ev && ev.id !== undefined ? `${ev.id}-${i}` : `ev-${i}`,
                },
                  h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, fmtLocalTime(ev && ev.ts)),
                  h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, kindLabel(ev && ev.kind, t)),
                  h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, (ev && ev.name) || '—'),
                  h('td', { style: S.tdWrap }, (ev && ev.detail) || '—'),
                ))),
              ))
      )
    }

    function Panel({ t }) {
      const cachedHosts = Array.isArray(panelCache.hosts) ? panelCache.hosts : []
      const cachedHostName = panelCache.host && cachedHosts.some((item) => item.name === panelCache.host)
        ? panelCache.host
        : ((cachedHosts[0] && cachedHosts[0].name) || '')
      const cachedHostSummary = cachedHostName && panelCache.summaries[cachedHostName]
        ? { ...panelCache.summaries[cachedHostName], cached: true }
        : null
      const cachedHostEvents = cachedHostName && Array.isArray(panelCache.events[cachedHostName])
        ? panelCache.events[cachedHostName]
        : null
      const cachedHostSettings = cachedHostName && panelCache.settings[cachedHostName]
        ? panelCache.settings[cachedHostName]
        : null

      const [hosts, setHosts] = React.useState(() => cachedHosts)
      const [hostsLoaded, setHostsLoaded] = React.useState(() => panelCache.hostsLoaded === true)
      const [host, setHost] = React.useState(() => cachedHostName)
      const [showForm, setShowForm] = React.useState(false)
      const [editingHost, setEditingHost] = React.useState(null)
      const [pendingRemove, setPendingRemove] = React.useState(null)
      const [credentialsAvailable, setCredentialsAvailable] = React.useState(() => panelCache.credentialsAvailable === true)
      const [hostDefaults, setHostDefaults] = React.useState(() => panelCache.hostDefaults || null)

      const [summary, setSummary] = React.useState(() => cachedHostSummary)
      const [initialLoading, setInitialLoading] = React.useState(() => Boolean(cachedHostName && !cachedHostSummary))
      const [summaryError, setSummaryError] = React.useState('')
      const [speed, setSpeed] = React.useState(null)
      const [speedError, setSpeedError] = React.useState('')
      const [refreshing, setRefreshing] = React.useState(false)
      const [events, setEvents] = React.useState(() => cachedHostEvents || [])
      const [eventsError, setEventsError] = React.useState('')
      const [eventsLoading, setEventsLoading] = React.useState(() => Boolean(cachedHostName && !cachedHostEvents))
      const [settings, setSettings] = React.useState(() => cachedHostSettings)
      const [settingsError, setSettingsError] = React.useState('')
      const [targets, setTargets] = React.useState(() => panelCache.targets || null)
      const [targetsError, setTargetsError] = React.useState('')
      const [reloadingSettings, setReloadingSettings] = React.useState(false)
      const [actionError, setActionError] = React.useState('')
      const [confirmState, setConfirmState] = React.useState(null)
      const [confirmBusy, setConfirmBusy] = React.useState(false)
      const [confirmError, setConfirmError] = React.useState('')
      const [addOpen, setAddOpen] = React.useState(false)
      const [editUser, setEditUser] = React.useState(null)
      const [linkDialog, setLinkDialog] = React.useState(null)
      const [onlineDetailName, setOnlineDetailName] = React.useState('')
      const [linksBusyName, setLinksBusyName] = React.useState('')
      const [hostUsages, setHostUsages] = React.useState(() => ({ ...panelCache.hostUsages }))
      const [hostUsageTick, setHostUsageTick] = React.useState(0)

      const mountedRef = React.useRef(false)
      const retryTimerRef = React.useRef(null)
      const hostRef = React.useRef('')
      hostRef.current = host
      const refreshingRef = React.useRef(false)
      const summaryBusyRef = React.useRef(false)
      const summaryInFlightRef = React.useRef(null)
      const speedBusyRef = React.useRef(false)
      const speedInFlightRef = React.useRef(null)
      const eventsBusyRef = React.useRef(false)
      const eventsInFlightRef = React.useRef(null)
      const linksBusyRef = React.useRef(false)
      const settingsSeqRef = React.useRef(0)
      const targetsSeqRef = React.useRef(0)

      React.useEffect(() => {
        panelCache.hosts = hosts
        panelCache.hostsLoaded = hostsLoaded
        panelCache.credentialsAvailable = credentialsAvailable
        panelCache.hostDefaults = hostDefaults
      }, [hosts, hostsLoaded, credentialsAvailable, hostDefaults])

      React.useEffect(() => {
        panelCache.host = host
      }, [host])

      React.useEffect(() => {
        if (targets) panelCache.targets = targets
      }, [targets])

      React.useEffect(() => {
        panelCache.hostUsages = { ...hostUsages }
      }, [hostUsages])

      const loadHosts = React.useCallback(async () => {
        if (!mountedRef.current) return null
        try {
          const d = await apiFetch('/hosts')
          if (!mountedRef.current) return null
          const list = Array.isArray(d && d.hosts) ? d.hosts : []
          setHosts(list)
          setCredentialsAvailable(Boolean(d && d.credentials_available))
          setHostDefaults(d && d.defaults ? d.defaults : null)
          setHostsLoaded(true)
          setHost((cur) => (cur && list.some((h) => h.name === cur) ? cur : (list[0]?.name || '')))
          return list
        } catch (e) {
          if (mountedRef.current) {
            setActionError(errMsg(e))
            setHostsLoaded(true)
          }
          return null
        }
      }, [])

      const loadSummary = React.useCallback(async (hostName, { fresh = false, wait = false } = {}) => {
        if (!mountedRef.current || !hostName || hostName !== hostRef.current) return false
        if (summaryBusyRef.current) {
          if (!fresh && !wait) return false
          try {
            await summaryInFlightRef.current
          } catch (e) {
            // ignore; the request below will report its own error
          }
          if (summaryBusyRef.current || !mountedRef.current || hostName !== hostRef.current) return false
        }
        summaryBusyRef.current = true
        const job = apiFetch(hostPath('/summary', hostName, fresh ? { fresh: 1 } : {}))
        summaryInFlightRef.current = job
        try {
          const d = await job
          if (mountedRef.current && hostName === hostRef.current) {
            panelCache.summaries[hostName] = d
            setSummary(d)
            setSummaryError('')
            setHostUsages((prev) => ({ ...prev, [hostName]: usageFromSummary(d) }))
            if (Array.isArray(d && d.hosts)) setHosts(d.hosts)
          }
          return true
        } catch (e) {
          if (mountedRef.current && hostName === hostRef.current) setSummaryError(errMsg(e))
          return false
        } finally {
          if (summaryInFlightRef.current === job) {
            summaryInFlightRef.current = null
            summaryBusyRef.current = false
          }
          if (mountedRef.current && hostName === hostRef.current) setInitialLoading(false)
        }
      }, [])

      const loadSpeed = React.useCallback(async (hostName, { wait = false } = {}) => {
        if (!mountedRef.current || !hostName || hostName !== hostRef.current) return false
        if (speedBusyRef.current) {
          if (!wait) return false
          try {
            await speedInFlightRef.current
          } catch (e) {
            // ignore; the request below will report its own error
          }
          if (speedBusyRef.current || !mountedRef.current || hostName !== hostRef.current) return false
        }
        speedBusyRef.current = true
        const job = apiFetch(hostPath('/speed', hostName))
        speedInFlightRef.current = job
        try {
          const d = await job
          if (mountedRef.current && hostName === hostRef.current) {
            setSpeed(d)
            setSpeedError('')
          }
          return true
        } catch (e) {
          if (mountedRef.current && hostName === hostRef.current) setSpeedError(errMsg(e))
          return false
        } finally {
          if (speedInFlightRef.current === job) {
            speedInFlightRef.current = null
            speedBusyRef.current = false
          }
        }
      }, [])

      const loadEvents = React.useCallback(async (hostName, { wait = false } = {}) => {
        if (!mountedRef.current || !hostName || hostName !== hostRef.current) return
        if (eventsBusyRef.current) {
          if (!wait) return
          try {
            await eventsInFlightRef.current
          } catch (e) {
            // ignore; the request below will report its own error
          }
          if (eventsBusyRef.current || !mountedRef.current || hostName !== hostRef.current) return
        }
        eventsBusyRef.current = true
        const job = apiFetch(hostPath('/events', hostName, { limit: 100 }))
        eventsInFlightRef.current = job
        try {
          const d = await job
          if (!mountedRef.current || hostName !== hostRef.current) return
          const list = Array.isArray(d && d.events) ? d.events : []
          panelCache.events[hostName] = list
          setEvents(list)
          setEventsError('')
        } catch (e) {
          if (mountedRef.current && hostName === hostRef.current) setEventsError(errMsg(e))
        } finally {
          if (eventsInFlightRef.current === job) {
            eventsInFlightRef.current = null
            eventsBusyRef.current = false
          }
          if (mountedRef.current && hostName === hostRef.current) setEventsLoading(false)
        }
      }, [])

      const loadSettings = React.useCallback(async (hostName) => {
        if (!mountedRef.current || !hostName) return
        const seq = ++settingsSeqRef.current
        try {
          const d = await apiFetch(hostPath('/settings', hostName))
          if (!mountedRef.current || seq !== settingsSeqRef.current || hostName !== hostRef.current) return
          panelCache.settings[hostName] = d
          setSettings(d)
          setSettingsError('')
        } catch (e) {
          if (mountedRef.current && seq === settingsSeqRef.current && hostName === hostRef.current) {
            setSettingsError(errMsg(e))
          }
        }
      }, [])

      const loadTargets = React.useCallback(async () => {
        if (!mountedRef.current) return
        const seq = ++targetsSeqRef.current
        try {
          const d = await apiFetch('/targets')
          if (!mountedRef.current || seq !== targetsSeqRef.current) return
          panelCache.targets = d
          setTargets(d)
          setTargetsError('')
        } catch (e) {
          if (mountedRef.current && seq === targetsSeqRef.current) setTargetsError(errMsg(e))
        }
      }, [])

      const refreshAfterMutation = React.useCallback(async (hostName, { settings: withSettings = false, speed: withSpeed = false } = {}) => {
        if (!hostName) return
        const jobs = [loadSummary(hostName, { wait: true }), loadEvents(hostName, { wait: true })]
        if (withSettings) {
          jobs.push(loadSettings(hostName), loadTargets())
        }
        if (withSpeed) {
          jobs.push(loadSpeed(hostName, { wait: true }))
        }
        await Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => undefined)))
      }, [loadSummary, loadEvents, loadSettings, loadTargets, loadSpeed])

      React.useEffect(() => {
        mountedRef.current = true
        let cancelled = false
        ;(async () => {
          await loadHosts()
          if (!mountedRef.current || cancelled) return
          loadTargets()
        })()
        return () => {
          cancelled = true
          mountedRef.current = false
        }
      }, [loadHosts, loadTargets])

      React.useEffect(() => {
        if (!hostsLoaded) return undefined
        const clearRetry = () => {
          if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current)
            retryTimerRef.current = null
          }
        }
        clearRetry()
        hostRef.current = host
        const cachedHostSummary = host ? panelCache.summaries[host] : null
        const cachedHostEvents = host && Array.isArray(panelCache.events[host]) ? panelCache.events[host] : null
        const cachedHostSettings = host ? panelCache.settings[host] : null
        setSummary(cachedHostSummary ? { ...cachedHostSummary, cached: true } : null)
        setSummaryError('')
        setEvents(cachedHostEvents || [])
        setEventsError('')
        setEventsLoading(Boolean(host && !cachedHostEvents))
        setSettings(cachedHostSettings || null)
        setSettingsError('')
        setSpeed(null)
        setSpeedError('')
        setActionError('')
        setEditUser(null)
        setAddOpen(false)
        setLinkDialog(null)
        setOnlineDetailName('')
        setLinksBusyName('')
        setInitialLoading(Boolean(host && !cachedHostSummary))
        if (!host) {
          setInitialLoading(false)
          setEventsLoading(false)
          return clearRetry
        }
        loadSummary(host, { wait: true }).then((ok) => {
          if (!ok && mountedRef.current && hostRef.current === host) {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null
              if (mountedRef.current && hostRef.current === host) {
                loadSummary(host, { fresh: true, wait: true })
              }
            }, 1200)
          }
        })
        loadEvents(host, { wait: true })
        loadSettings(host)
        return clearRetry
      }, [host, hostsLoaded, loadSummary, loadEvents, loadSettings])

      const hostNamesKey = hosts.map((h) => h.name).join('\u0000')
      React.useEffect(() => {
        if (!hostsLoaded || hosts.length === 0) return undefined
        let cancelled = false
        for (const h of hosts) {
          apiFetch(hostPath('/summary', h.name)).then((d) => {
            if (cancelled || !mountedRef.current) return
            setHostUsages((prev) => ({ ...prev, [h.name]: usageFromSummary(d) }))
          }).catch(() => {})
        }
        return () => { cancelled = true }
      }, [hostsLoaded, hostNamesKey, hostUsageTick])

      const refreshSecNum = Number((summary && summary.refresh_seconds) || (settings && settings.refresh_seconds))
      const refreshSec = Number.isFinite(refreshSecNum) && refreshSecNum > 0 ? Math.max(1, refreshSecNum) : 60
      React.useEffect(() => {
        if (!host) return undefined
        const id = setInterval(() => { loadSummary(hostRef.current) }, refreshSec * 1000)
        return () => { clearInterval(id) }
      }, [host, refreshSec, loadSummary])

      // Live rate has its own 4-second poll and never accelerates summary.
      React.useEffect(() => {
        if (!hostsLoaded || !host) return undefined
        loadSpeed(host, { wait: true })
        const id = setInterval(() => {
          if (mountedRef.current && hostRef.current) loadSpeed(hostRef.current)
        }, SPEED_POLL_MS)
        return () => { clearInterval(id) }
      }, [host, hostsLoaded, loadSpeed])

      const onRefresh = async () => {
        if (refreshingRef.current) return
        refreshingRef.current = true
        setRefreshing(true)
        setActionError('')
        try {
          const d = await apiFetch('/hosts')
          if (!mountedRef.current) return
          const list = Array.isArray(d && d.hosts) ? d.hosts : []
          setHosts(list)
          setCredentialsAvailable(Boolean(d && d.credentials_available))
          setHostDefaults(d && d.defaults ? d.defaults : null)
          const current = hostRef.current && list.some((h) => h.name === hostRef.current)
            ? hostRef.current
            : (list[0]?.name || '')
          if (current !== hostRef.current) {
            setHost(current)
            loadTargets()
          } else if (current) {
            await Promise.all([
              loadSummary(current, { fresh: true, wait: true }),
              loadEvents(current, { wait: true }),
              loadSettings(current),
              loadSpeed(current, { wait: true }),
              loadTargets(),
            ])
          } else {
            await loadTargets()
          }
        } catch (e) {
          if (mountedRef.current) setActionError(errMsg(e))
        } finally {
          refreshingRef.current = false
          if (mountedRef.current) {
            setRefreshing(false)
            setHostUsageTick((x) => x + 1)
          }
        }
      }

      const onReloadSettings = async () => {
        if (reloadingSettings) return
        setReloadingSettings(true)
        try {
          await Promise.all([
            hostRef.current ? loadSettings(hostRef.current) : Promise.resolve(),
            loadTargets(),
          ])
        } finally {
          if (mountedRef.current) setReloadingSettings(false)
        }
      }

      const onRetryInitial = async () => {
        if (initialLoading) return
        if (hostRef.current) {
          setInitialLoading(true)
          await loadSummary(hostRef.current, { fresh: true, wait: true })
        } else {
          await loadHosts()
        }
      }

      const requestConfirm = (config) => {
        setConfirmError('')
        setConfirmState(config)
      }
      const closeConfirm = () => {
        if (confirmBusy) return
        setConfirmState(null)
        setConfirmError('')
      }
      const runConfirm = async () => {
        if (!confirmState || confirmBusy) return
        setConfirmBusy(true)
        setConfirmError('')
        setActionError('')
        try {
          await confirmState.run()
          if (mountedRef.current) {
            setConfirmState(null)
            setConfirmBusy(false)
          }
        } catch (e) {
          if (mountedRef.current) {
            setConfirmError(errMsg(e))
            setConfirmBusy(false)
          }
        }
      }

      const openLinks = async (user) => {
        const hostName = hostRef.current
        if (!hostName || linksBusyRef.current) return
        linksBusyRef.current = true
        setActionError('')
        setLinksBusyName(user.name)
        try {
          const d = await apiFetch(hostPath('/users/' + encodeURIComponent(user.name) + '/links', hostName))
          if (!mountedRef.current || hostName !== hostRef.current) return
          setLinkDialog({
            name: typeof d.name === 'string' && d.name ? d.name : user.name,
            role: typeof d.role === 'string' && d.role ? d.role : user.role,
            vless: typeof d.vless === 'string' && d.vless ? d.vless : null,
            hysteria2: typeof d.hysteria2 === 'string' && d.hysteria2 ? d.hysteria2 : null,
            anytls: typeof d.anytls === 'string' && d.anytls ? d.anytls : null,
            success: false,
          })
        } catch (e) {
          if (mountedRef.current) setActionError(errMsg(e))
        } finally {
          linksBusyRef.current = false
          if (mountedRef.current) setLinksBusyName('')
        }
      }

      const openOnlineDetail = (user) => {
        if (!user || onlineCount(user) <= 0) return
        setActionError('')
        setOnlineDetailName(user.name || '')
      }

      const requestQuota = (user, change, closeEditor) => {
        const hostName = hostRef.current
        if (!hostName || !user) return
        const quotaGb = change && change.quotaGb !== undefined && change.quotaGb !== null
          ? change.quotaGb : null
        const downloadLimit = change && change.downloadLimit !== undefined && change.downloadLimit !== null
          ? change.downloadLimit : null
        if (quotaGb === null && downloadLimit === null) return
        const roleDefault = roleDefaultLimitMbps(user, summary)
        const override = user.download_limit_override
        const hasOverride = override !== null && override !== undefined && Number.isFinite(Number(override))
        const oldLimitText = downloadLimitText(
          hasOverride ? Number(override) : 'default', roleDefault, t)
        const newLimitText = downloadLimit !== null
          ? downloadLimitText(downloadLimit, roleDefault, t) : ''
        const lines = []
        if (quotaGb !== null) {
          lines.push(t('confirmQuotaLine', {
            name: user.name,
            from: formatGb(user.quota_gb),
            to: formatGb(quotaGb),
          }))
        }
        if (downloadLimit !== null) {
          lines.push(t('confirmLimitLine', {
            name: user.name,
            from: oldLimitText,
            to: newLimitText,
          }))
        }
        if (quotaGb !== null) lines.push(t('hy2RestartWarn'))
        const title = quotaGb !== null && downloadLimit !== null
          ? t('confirmEditTitle', { name: user.name })
          : (quotaGb !== null
            ? t('confirmQuotaTitle', { name: user.name })
            : t('confirmLimitTitle', { name: user.name }))
        requestConfirm({
          title,
          lines,
          confirmLabel: t('confirmSave'),
          run: async () => {
            let quotaApplied = false
            try {
              if (quotaGb !== null) {
                await apiFetch(hostPath('/users/' + encodeURIComponent(user.name), hostName), {
                  method: 'PATCH',
                  body: { quota_gb: quotaGb },
                })
                quotaApplied = true
              }
              if (downloadLimit !== null) {
                await apiFetch(hostPath('/users/' + encodeURIComponent(user.name), hostName), {
                  method: 'PATCH',
                  body: { download_limit_mbps: downloadLimit },
                })
              }
            } catch (e) {
              if (quotaApplied) {
                await refreshAfterMutation(hostName, { speed: true })
              }
              throw e
            }
            await refreshAfterMutation(hostName, { speed: true })
            if (typeof closeEditor === 'function') closeEditor()
          },
        })
      }

      const requestToggle = (user) => {
        const hostName = hostRef.current
        if (!hostName) return
        const enabling = user.enabled === false
        requestConfirm({
          title: enabling
            ? t('confirmEnableTitle', { name: user.name })
            : t('confirmDisableTitle', { name: user.name }),
          lines: [
            enabling
              ? t('confirmEnableLine', { name: user.name })
              : t('confirmDisableLine', { name: user.name }),
            t('hy2RestartWarn'),
          ],
          confirmLabel: enabling ? t('actEnable') : t('actDisable'),
          danger: !enabling,
          run: async () => {
            await apiFetch(hostPath('/users/' + encodeURIComponent(user.name), hostName), {
              method: 'PATCH',
              body: { enabled: enabling },
            })
            await refreshAfterMutation(hostName)
          },
        })
      }

      const requestReset = (user) => {
        const hostName = hostRef.current
        if (!hostName) return
        requestConfirm({
          title: t('confirmResetTitle', { name: user.name }),
          lines: [
            t('confirmResetLine', {
              name: user.name,
              period: (summary && summary.period) || '—',
            }),
            t('hy2RestartWarn'),
          ],
          confirmLabel: t('actReset'),
          danger: true,
          run: async () => {
            await apiFetch(hostPath('/users/' + encodeURIComponent(user.name) + '/reset', hostName), {
              method: 'POST',
              body: {},
            })
            await refreshAfterMutation(hostName)
          },
        })
      }

      const requestDelete = (user) => {
        const hostName = hostRef.current
        if (!hostName) return
        requestConfirm({
          title: t('confirmDeleteTitle', { name: user.name }),
          lines: [
            t('confirmDeleteLine', { name: user.name }),
            t('hy2RestartWarn'),
          ],
          confirmLabel: t('actDelete'),
          danger: true,
          run: async () => {
            await apiFetch(hostPath('/users/' + encodeURIComponent(user.name), hostName), { method: 'DELETE' })
            await refreshAfterMutation(hostName)
          },
        })
      }

      const requestAddUser = (payload, lines) => {
        const hostName = hostRef.current
        if (!hostName) return
        requestConfirm({
          title: t('addConfirmTitle'),
          lines,
          confirmLabel: t('addConfirmButton'),
          run: async () => {
            const res = await apiFetch(hostPath('/users', hostName), { method: 'POST', body: payload })
            const links = res && res.links && typeof res.links === 'object' ? res.links : {}
            const user = res && res.user && typeof res.user === 'object' ? res.user : {}
            await refreshAfterMutation(hostName)
            if (!mountedRef.current || hostName !== hostRef.current) return
            setAddOpen(false)
            setLinkDialog({
              name: typeof user.name === 'string' && user.name ? user.name : payload.name,
              role: typeof user.role === 'string' && user.role ? user.role : 'user',
              vless: typeof links.vless === 'string' && links.vless ? links.vless : null,
              hysteria2: typeof links.hysteria2 === 'string' && links.hysteria2 ? links.hysteria2 : null,
              anytls: typeof links.anytls === 'string' && links.anytls ? links.anytls : null,
              success: true,
              hysteriaRestart: res && res.hysteria_restart === true,
            })
          },
        })
      }

      const selectHost = (name) => {
        if (!name) return
        setShowForm(false)
        setEditingHost(null)
        setPendingRemove(null)
        setConfirmState(null)
        setConfirmError('')
        setHost(name)
      }

      const openAddHost = () => {
        setActionError('')
        setEditingHost(null)
        setShowForm(true)
        setPendingRemove(null)
      }

      const openEditHost = (h) => {
        setActionError('')
        setEditingHost(h)
        setShowForm(true)
        setPendingRemove(null)
      }

      const closeHostForm = () => {
        setShowForm(false)
        setEditingHost(null)
      }

      const onHostSaved = async (data) => {
        setActionError('')
        setShowForm(false)
        setEditingHost(null)
        setPendingRemove(null)
        const list = Array.isArray(data && data.hosts) ? data.hosts : null
        if (list) setHosts(list)
        else await loadHosts()
        const added = data && typeof data.added === 'string' && data.added ? data.added : ''
        if (added) {
          setHost(added)
          return
        }
        const edited = data && typeof data.name === 'string' ? data.name : ''
        const current = hostRef.current
        if (current && (!edited || edited === current)) {
          await Promise.all([
            loadSummary(current, { fresh: true, wait: true }),
            loadEvents(current, { wait: true }),
            loadSettings(current),
            loadSpeed(current, { wait: true }),
          ])
        }
      }

      const confirmRemoveHost = async (name) => {
        try {
          const res = await apiFetch('/hosts/remove', { method: 'POST', body: { name } })
          setPendingRemove(null)
          setActionError('')
          delete panelCache.summaries[name]
          delete panelCache.events[name]
          delete panelCache.settings[name]
          delete panelCache.hostUsages[name]
          const list = Array.isArray(res && res.hosts) ? res.hosts : []
          setHosts(list)
          if (hostRef.current === name) {
            const next = list[0]?.name || ''
            if (next) {
              setHost(next)
            } else {
              setHost('')
              setSummary(null)
              setEvents([])
              setOnlineDetailName('')
              setSettings(null)
              setSpeed(null)
              setSpeedError('')
              setInitialLoading(false)
              setEventsLoading(false)
            }
          }
        } catch (e) {
          setPendingRemove(null)
          if (mountedRef.current) setActionError(errMsg(e))
        }
      }

      const saveNotify = async (notify) => {
        const hostName = hostRef.current
        const res = await apiFetch(hostPath('/settings', hostName), { method: 'POST', body: { notify } })
        await refreshAfterMutation(hostName, { settings: true })
        return res
      }

      const saveSpeedLimit = async (agent) => {
        const hostName = hostRef.current
        const res = await apiFetch(hostPath('/settings', hostName), { method: 'POST', body: { agent } })
        await refreshAfterMutation(hostName, { speed: true })
        return res
      }

      if (!hostsLoaded) {
        return h('div', { style: S.wrap, 'data-dsh-vps-panel': '' },
          h('div', { style: S.header }, h('div', { style: S.h1 }, t('title'))),
          h('div', { style: { ...S.small, marginTop: 0 } }, t('loading')),
        )
      }

      const currentHost = hosts.find((h) => h.name === host) || null
      const onlineDetailUser = onlineDetailName && summary && Array.isArray(summary.users)
        ? summary.users.find((u) => u.name === onlineDetailName) || null
        : null
      const hostForHeader = currentHost ? (currentHost.label || currentHost.host) : ''
      const hostUnconfigured = hosts.length === 0
      const periodForHeader = (summary && summary.period) || '—'
      const fetchedLabel = summary && summary.fetched_at ? fmtLocalTime(summary.fetched_at) : '—'
      const cacheLabel = summary ? (summary.cached ? t('cached') : t('live')) : ''

      const userBusy = confirmBusy || Boolean(linksBusyName)
      const headerBusy = refreshing || confirmBusy
      const addDisabled = !summary || headerBusy
      const maxQuota = Number(summary && summary.settings && summary.settings.max_quota_gb) > 0
        && Number.isFinite(Number(summary.settings.max_quota_gb))
        ? Number(summary.settings.max_quota_gb) : 100

      const banners = []
      if (summary && summaryError) {
        banners.push(h('div', { key: 'summary-stale', style: S.errorNotice },
          `${t('stalePrefix')} ${summaryError}`))
      }
      if (!summary && summaryError) {
        banners.push(h('div', { key: 'summary-initial', style: S.errorNotice }, summaryError))
        banners.push(h('div', { key: 'summary-retry', style: S.btnRow },
          h('button', {
            type: 'button',
            style: btnStyle('', initialLoading),
            disabled: initialLoading,
            onClick: onRetryInitial,
          }, initialLoading ? t('loading') : t('refresh')),
        ))
      }
      if (actionError) {
        banners.push(h('div', {
          key: 'action-error',
          style: { ...S.errorNotice, display: 'flex', gap: '8px', alignItems: 'flex-start' },
        },
          h('div', { style: { flex: 1, minWidth: 0, wordBreak: 'break-word' } }, actionError),
          h('button', {
            type: 'button',
            style: btnStyle('sm', false),
            onClick: () => setActionError(''),
          }, t('dismiss')),
        ))
      }

      // summary.speed is only the first-paint fallback; live polling uses /speed.
      const liveSpeed = speed || (summary && summary.speed) || null

      const overviewSection = host
        ? (summary
          ? h(CollapsiblePanel, {
            id: 'overview',
            title: t('overviewTitle'),
            t,
          }, h(SummaryCards, {
            t,
            data: summary,
            speed: liveSpeed,
            speedError,
            quotaGb: currentHost ? currentHost.trafficQuotaGB : 0,
            onRequestOnline: openOnlineDetail,
          }))
          : h('div', { style: S.panel },
            h('div', { style: { ...S.small, marginTop: 0 } },
              initialLoading ? t('loading') : t('summaryUnavailable'))))
        : null

      const usersSection = host && summary
        ? h(UsersPanel, {
          key: `users:${host}`,
          t,
          summary,
          speed: liveSpeed,
          speedError,
          onRequestAdd: () => { setActionError(''); setAddOpen(true) },
          addDisabled,
          onRequestLinks: openLinks,
          onRequestEdit: (user) => { setActionError(''); setEditUser(user) },
          onRequestToggle: requestToggle,
          onRequestReset: requestReset,
          onRequestDelete: requestDelete,
          onRequestOnline: openOnlineDetail,
          linkBusyName: linksBusyName,
          busy: userBusy,
        })
        : null

      const speedLimitSection = host
        ? h(SpeedLimitPanel, {
          key: `speed:${host}`,
          t,
          summary,
          requestConfirm,
          saveSpeedLimit,
        })
        : null

      const notifySection = host
        ? h(NotifyPanel, {
          t,
          settings,
          settingsError,
          targets,
          targetsError,
          requestConfirm,
          saveNotify,
          onReloadSettings,
          reloadingSettings,
          hostName: host,
        })
        : null

      const eventsSection = host
        ? h(EventsPanel, {
          t,
          events,
          error: eventsError,
          loading: eventsLoading,
        })
        : null

      return h('div', { style: S.wrap, 'data-dsh-vps-panel': '' },
        h('div', { style: S.header },
          h('div', { style: S.h1 }, t('title')),
          hostForHeader
            ? h('span', { style: S.sub }, t('hostInfo', { host: hostForHeader }))
            : h('span', { style: S.sub }, t('hostNotConfiguredShort')),
          summary ? h('span', { style: S.sub }, t('periodInfo', { period: periodForHeader })) : null,
          summary ? h('span', { style: S.sub }, t('updatedAt', { time: fetchedLabel })) : null,
          cacheLabel ? h('span', { style: S.sub }, cacheLabel) : null,
          h('button', {
            type: 'button',
            style: { ...btnStyle('', refreshing), marginLeft: 'auto' },
            disabled: refreshing,
            onClick: onRefresh,
          }, refreshing ? t('refreshing') : t('refresh')),
        ),
        ...banners,
        hosts.length > 0
          ? h(HostSwitcher, {
            hosts,
            current: host,
            onSelect: selectHost,
            onAdd: openAddHost,
            t,
          })
          : null,
        showForm
          ? h(HostForm, {
            key: editingHost ? `edit:${editingHost.name}` : 'add',
            t,
            host: editingHost,
            defaults: hostDefaults,
            credentialsAvailable,
            onClose: closeHostForm,
            onSaved: onHostSaved,
          })
          : null,
        hosts.length > 0
          ? h(HostOverview, {
            t,
            hosts,
            current: host,
            usages: hostUsages,
            onSelect: selectHost,
            onEdit: openEditHost,
            pendingRemove,
            onRequestRemove: (h1) => setPendingRemove(h1),
            onCancelRemove: () => setPendingRemove(null),
            onConfirmRemove: confirmRemoveHost,
          })
          : null,
        hostsLoaded && hostUnconfigured && !showForm
          ? h(HostOnboarding, {
            t,
            onAdd: openAddHost,
          })
          : null,
        overviewSection,
        usersSection,
        speedLimitSection,
        notifySection,
        eventsSection,
        addOpen
          ? h(UserForm, {
            t,
            summary,
            onClose: () => setAddOpen(false),
            onReview: requestAddUser,
          })
          : null,
        editUser
          ? h(UserEditForm, {
            t,
            user: editUser,
            summary,
            maxQuota: editUser.role === 'general' ? GENERAL_MAX_QUOTA_GB : maxQuota,
            onClose: () => setEditUser(null),
            onSave: (change) => requestQuota(editUser, change, () => setEditUser(null)),
          })
          : null,
        linkDialog
          ? h(LinkDialog, {
            t,
            data: linkDialog,
            onClose: () => setLinkDialog(null),
          })
          : null,
        onlineDetailUser && onlineCount(onlineDetailUser) > 0
          ? h(OnlineDetailModal, {
            t,
            user: onlineDetailUser,
            speed: liveSpeed,
            speedError,
            onClose: () => setOnlineDetailName(''),
          })
          : null,
        h(ConfirmDialog, {
          t,
          state: confirmState,
          busy: confirmBusy,
          error: confirmError,
          onCancel: closeConfirm,
          onConfirm: runConfirm,
        }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('vps-panel', { zh, en }), 'dsh-vps-panel: locale')
        ctx.effect(() => {
          if (typeof document === 'undefined' || !document.head) return () => {}
          const style = document.createElement('style')
          style.dataset.plugin = 'dsh-vps-panel'
          style.textContent = `${ROUND_CORNER_CSS} ${HOST_FIELDS_CSS} ${SELECT_FOCUS_CSS}`
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'dsh-vps-panel: round corner compatibility')
        const t = ctx.locale.bind('vps-panel')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'dsh-vps-panel',
          order: 61,
          label: () => t('nav'),
        }, VpsIcon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'dsh-vps-panel',
          inject: () => ({ t }),
        }, Panel))
      },
    }
  },
})
