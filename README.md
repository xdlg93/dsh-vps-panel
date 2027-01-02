# dsh-vps-panel

这是一个用于 DeepSeek Harness 的 VPS 面板插件。它通过 SSH 调用 VPS 上的 `vpn-agent`，在 DSH 中显示 VLESS（Xray）与 Hysteria2 的用户用量、配额和实时速率，并提供用户管理、连接链接、限速设置、事件记录和 DSH-IM 配额通知。

插件不新增 VPS 端口，不直接修改 Xray 或 Hysteria2 配置。所有状态和变更都由 `vpn-agent` 管理。

## 功能

- 多主机：hosts.json 保存多台 VPS；顶部主机切换器、主机总览和添加/编辑表单与 dsh-multi-server-monitor 主机样式一致。主机按钮和主机总览只显示主机名（如 `edge`），不显示地址；主机总览显示状态、本月用量（vnstat 全部出站/全局配额）、用户 / 在线（用户数、在线用户数、在线数）和操作。每台主机有独立的概览、用户、设置、事件、推送通知和通知状态。
- 主机连接：添加主机时测试连接；支持本机 SSH 私钥路径或粘贴私钥到 DSH 凭据。
- 实时概览：Xray、Hysteria2、AnyTLS 服务状态，VLESS/Hysteria2 协议实时下载/上传速度（约 2 秒平均，AnyTLS 显示“不统计”），当月用量（vnstat 全部出站）与全局配额进度，当前 UTC 周期；下方按多列用户卡片展示在线状态、在线数（含分项）和本月用量/上传下载，不含配额和操作。卡片和区块支持展开/收起。收起后只保留标题和收起/展开按钮。
- 用户：按用户显示角色、协议配置（含 owner/general 的 AnyTLS）、上传和下载、配额进度、在线数和封禁状态，以及生效的 VLESS 下载限速（继承默认/用户覆盖/不限）和实时下载/上传速率；在线列显示 `2（VLESS : 1  ·  HY : 1）`，点击打开在线明细（VLESS 在线 IP、最后活跃时间与实时速率，Hysteria2 `IP:端口`、连接时间与实时速率），并标记明细不可用/不完整。在线明细的实时速率列为该用户对应协议的合计速率，不按 IP 或客户端实例拆分。速率采样过期显示“数据过期”，采样不可用显示“采样不可用”。
- 管理：新增用户、编辑配额与 VLESS 下载限速（0–100 Mbps 或恢复默认）、启用或停用、重置当月用量、删除用户、查看连接链接。
- 配额：用户默认配额和最高配额由主机上的 `vpn-agent` 配置，插件只读取并用于新增/编辑用户的校验；不提供配额设置表单。用户与配额卡片可逐个修改用户配额。
- 限速：独立的“限速设置”卡片配置 VLESS/Hysteria2 限速总开关、普通用户默认下载（默认 20 Mbps）、general 默认下载（默认 50 Mbps）和 Hysteria2 协议共享下载上限（默认 100 Mbps，0 表示不限）；只限下载，上传不限。VLESS 按用户限制（同一用户所有连接共享），Hysteria2 为协议级共享上限并包含 owner，AnyTLS 不统计也不限速。总开关关闭后全部不限速但继续采样；修改约 2 秒生效，不需要重启服务。设置以主机 `vpn-agent` 的 `summary.settings` 为准，插件不保存本地限速配置。
- 推送通知：DSH-IM 通知目标、阈值、日报/月报和测试通知在独立的“推送通知”卡片中配置。
- 通知：用户配额和全局配额达到 80% 或 100% 时推送一次，并可选每日简报和月度简报。
- 事件：显示 `vpn-agent` 记录的最近 100 条操作、配额、限速、封禁和恢复事件；卡片说明为一行“最近 100 条操作与配额事件，查询更多事件：vpn-agent events --limit 500。”。

## 前提

- VPS 已安装 `vpn-agent`，命令位于配置的 `agentPath`（默认 `/usr/local/bin/vpn-agent`）。
- 运行 DSH 的机器可以用 SSH 免密登录 VPS，具备以下任一条件：
  - 本机已有 SSH 私钥文件，在面板中填写私钥路径，例如 `~/.ssh/id_ed25519_vps`。
  - 在面板中粘贴无口令的 OpenSSH / PEM 私钥；私钥保存到 DSH 凭据，不写入插件数据目录或日志。
- 如需通知，已安装并启用 DSH-IM 插件，且至少有一个可用推送目标。
- DSH `>=0.2.1-rc.1 <0.5.0`，Node.js 22 或更高版本，本机有 `ssh` 与 `ssh-keygen` 命令。

## 安装

在 DSH 的插件管理页面（Plugins）中添加这个插件目录或安装包，启用后刷新 DSH Web 页面。侧边栏会出现 **VPS** 入口。

首次打开面板时还没有连接主机，页面会显示添加主机的三步说明。按下面的“主机连接”步骤填写并测试后保存，面板才会读取 VPS 上的 `vpn-agent`。首次打开时插件会在 `$DSH_HOME/dsh-vps-panel/` 下创建本地数据文件和 `hosts.json`。

## 主机连接

其他机器安装插件后，需要自己准备 SSH 密钥并添加 VPS 主机。主机入口在面板顶部的 **添加主机**、**主机切换器** 和 **主机总览** 中；通知在独立的“推送通知”卡片中配置。

1. 在 VPS 上确认已安装 `vpn-agent`：`/usr/local/bin/vpn-agent summary` 能返回 JSON。
2. 在运行 DSH 的机器生成 SSH 密钥（已有可跳过），并把公钥加入 VPS：

   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_vps -C "vps"
   ssh-copy-id -i ~/.ssh/id_ed25519_vps.pub root@VPS_ADDRESS
   ```

   把 `root` 换成 VPS 的 SSH 用户，把 `VPS_ADDRESS` 换成地址。也可以手动把 `.pub` 内容追加到 VPS 的 `~/.ssh/authorized_keys`。
3. 在面板点击 **添加主机**，填写：
   - **主机名**：1–32 位字母、数字或 `- _ .`，用作内部标识和界面显示名，添加后内部标识不可修改；编辑时可修改显示名。
   - VPS 地址、SSH 端口（默认 22）、SSH 用户（默认 `root`）。
   - SSH 认证方式：
     - **本机私钥路径**：例如 `~/.ssh/id_ed25519_vps`，支持 `~` 展开；留空时使用 ssh 默认密钥或 ssh-agent。
     - **粘贴私钥**：粘贴无口令私钥内容，保存到 DSH 凭据；只显示公钥指纹，不回显私钥。
   - `vpn-agent` 路径，默认 `/usr/local/bin/vpn-agent`。
4. 点击 **测试连接**。测试会通过 SSH 执行一次只读 `summary`，成功后显示周期、运行中的服务数和用户数。
5. 点击 **保存主机**。服务端会再次测试连接，通过后保存到本机 `hosts.json` 并切换到该主机。

之后可在 **主机总览** 中切换主机、点击行或 **编辑** 修改连接参数/主机名，或在确认后删除主机。主机总览只列主机名、状态、本月用量、用户 / 在线和操作。每台主机的实时概览、用户、限速设置、推送通知和事件独立加载；通知状态按主机保存在 `hosts/<主机名>/`。编辑或删除主机会重置该主机的已发送通知状态，不影响其他主机。

## 用户角色

`owner` 和 `general` 由 `vpn-agent init` 默认创建，不能新增同名用户，也不能删除：

- `owner`：所有者账号，默认不限额（配额只能为 0），VLESS 下载不限，不参与配额通知，不能停用；Hysteria2 下载仍受协议级共享上限约束；可使用 AnyTLS。
- `general`：通用共享账号，有独立配额（上限 1TiB = 1024GB，可调整；当前生效值由主机 `vpn-agent` 设置），参与配额和通知，可停用、重置，但不能删除；同样可使用 AnyTLS。多人共用一个 `general` 链接时只能看到汇总用量。普通用户配额上限仍受主机 `max_quota_gb`（默认 100GB）限制。

普通用户的增删、配额和启停与 `general` 类似，但可以删除。

## 配置

插件配置位于 `cordis.patch.yml` 的 `config` 段。修改配置文件后需要重新加载插件。主机连接以面板保存的 `hosts.json` 为准；`host`、`port`、`user`、`keyPath` 仅在首次启动且没有 `hosts.json` 时用于生成第一台主机。旧版单主机 `host.json` 和 `notify-state.json` 会自动迁移到 `hosts.json` 与 `hosts/<主机名>/notify-state.json`。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `dataDir` | 空 | 本地数据目录。留空时使用 `$DSH_HOME/dsh-vps-panel`。 |
| `host` | 空 | 可选初始 VPS 地址；仅在首次启动且没有 `hosts.json` 时使用。 |
| `port` | `22` | 可选初始 SSH 端口。 |
| `user` | `root` | 可选初始 SSH 用户。 |
| `keyPath` | 空 | 可选初始 SSH 私钥路径，支持 `~`。 |
| `agentPath` | `/usr/local/bin/vpn-agent` | 远端 agent 可执行文件路径。 |
| `refreshSeconds` | `60` | 面板完整概要轮询和通知检查间隔，范围 10 到 3600 秒。实时速率不受该值影响，页面打开时每 4 秒单独请求 `/speed`。 |
| `defaultQuotaGB` | `20` | 兼容默认值；实际用户默认配额由主机 `vpn-agent` 配置，插件不改写。 |
| `maxQuotaGB` | `100` | 兼容默认值；实际用户最高配额由主机 `vpn-agent` 配置，插件不改写。 |
| `globalBudgetGB` | `2000` | 新建主机的默认全局流量配额（GB），即 2T；在添加/编辑主机时以 T（1T=1000GB）显示和编辑。 |
| `globalEnforce` | `false` | 兼容旧配置字段；插件不再设置或检查全局硬限制。 |
| `ownerName` | `owner` | owner 角色用户名，用于面板校验。 |
| `generalName` | `general` | general 角色用户名。 |
| `notify.enabled` | `true` | 是否启用通知。关闭后后台检查不调用 VPS。 |
| `notify.botId` | 空 | DSH-IM 机器人 ID。 |
| `notify.targetId` | 空 | DSH-IM 推送目标 ID。 |
| `notify.format` | `plain` | 消息格式，`plain` 或 `markdown`。 |
| `notify.user80` | `true` | 用户配额达到 80% 时通知。 |
| `notify.user100` | `true` | 用户配额达到 100% 时通知。 |
| `notify.global80` | `true` | 全局配额达到 80% 时通知。 |
| `notify.global100` | `true` | 全局配额达到 100% 时通知。 |
| `notify.daily` | `false` | 每日简报。按 DSH 服务所在机器的本地日期，每天发送一次。 |
| `notify.monthly` | `false` | 月度简报。按 UTC 自然月，每月发送一次。 |

限速设置保存在主机 `vpn-agent` 中，不由插件本地配置决定；面板从 `summary.settings` 读取并在保存时调用 `vpn-agent set-settings`。实时速率来自 `vpn-agent speed`，不读取 summary 缓存。

`owner` 用户始终不限额，也不参与配额通知。普通用户的默认配额和最高配额由主机上的 `vpn-agent` 设置决定，插件只读取并在新增/编辑用户时校验，不再修改 Agent 配额设置。全局流量配额按主机保存在 `hosts.json` 的 `trafficQuotaGB` 中，默认 2T（2000 GB），在添加/编辑主机时修改；它只用于 vnstat 全部出站用量的对比展示和全局用量通知，不参与 VPS agent 的配额检查。

## 配额与通知

当月用量按 UTC 自然月统计。每个用户的用量是 VLESS 上下行与 Hysteria2 收发字节之和。`general` 是独立统计桶，有独立配额。

通知由插件根据 `summary` 计算，通过 DSH-IM 发送：

- 用户达到 80% 或 100% 配额时，每个 UTC 周期每个阈值发送一次。
- 全局配额达到 80% 或 100% 时，每个 UTC 周期每个阈值发送一次；全局用量取 vnstat 全部出站，配额取该主机的全局流量配额，通知中的全局配额与界面一致按十进制 T 显示（2000GB / 2T）。
- 80% 通知已发送后，用户达到 100% 时再发送一次 100% 通知。
- 用户用量降到 80% 以下、配额上调导致比例回落，或进入新的 UTC 周期后，通知状态会清除。
- 重置用量、删除用户和新增用户后，该用户的已发送记录会立即清除，同一周期内重新达到阈值会再次通知。
- 推送失败或 DSH-IM 暂时不可用时，不记录为已发送，下一轮检查会重试。
- 未配置 `botId` 和 `targetId`，或没有启用的事件类型时，通知检查直接跳过，不连接 VPS。
- DSH-IM 返回 `queued` 只表示消息已入队，目标会话恢复后才会送达。

通知状态按主机保存在 `$DSH_HOME/dsh-vps-panel/hosts/<主机名>/notify-state.json`；后台检查会遍历所有主机。通知目标和阈值设置是插件级全局设置。修改通知目标不会清除已发送状态；编辑或删除主机只重置该主机的已发送状态。

## 限速与实时速率

- VLESS 按用户限制下载带宽（1–100 Mbps；0 表示该用户不限），同一用户的所有 VLESS 连接共享该上限；上传不限。
- Hysteria2 使用协议级共享下载上限（0–1000 Mbps，0 表示协议级不限），所有 Hysteria2 用户共享，包含 owner；上传不限。
- AnyTLS 不参与限速、配额和速度统计；实时速率中固定显示“不统计”，不显示为 0。
- 限速总开关关闭时 VLESS 与 Hysteria2 全部不限速；`vpn-agent` 仍继续采样实时速率，原有数值保留，重新开启后恢复。
- 每个用户可设置自己的 VLESS 下载上限（0–100 Mbps），或恢复默认以继承角色默认值（普通用户使用默认下载，general 使用 general 默认下载）；owner 固定不限且不可编辑。修改后约 2 秒生效，不重启 Xray/Hysteria2，也不改变配额或连接链接。
- 速度采样周期约 2 秒，界面显示最近 2 秒平均速率，单位由 bps 换算为 Kbps/Mbps。速度数据带有 `available` 和 `stale` 标记：`available=false` 显示“采样不可用”，`stale=true` 显示“数据过期”（保留上次数值）。
- 打开面板时，实时速率通过 `GET /speed` 每 4 秒独立轮询，不缩短完整 `summary` 的轮询间隔；`summary.speed` 仅用于首屏回退或缓存显示。
- 在线明细弹窗的 VLESS 与 Hysteria2 表格各增加“实时速率”列，分别显示该用户在 `speed.users[name]` 中的对应协议合计下载/上传速率（VLESS 使用 `vless_down_bps/vless_up_bps`，Hysteria2 使用 `hysteria2_down_bps/hysteria2_up_bps`）；`vpn-agent` 不提供按 IP 或实例拆分的速率，同一协议下多行显示相同的协议合计值。采样不可用时显示“采样不可用”，过期时显示“数据过期”，缺失条目显示 `—`。

## vnstat 用量口径

实时概览和主机总览的“本月用量”使用 vnstat 统计的整机全部出站流量（tx），并与该主机在“编辑主机”中设置的全局流量配额比较。插件从 `vpn-agent summary` 读取 `vnstat.month_tx_bytes`（也兼容 `summary.outbound_month_bytes`、`vnstat.month.tx` 等字段）；`vpn-agent` 未返回这些字段时显示“等待 vnstat 统计”，不会用按用户双向合计的 `total_bytes` 冒充 vnstat 出站量。

用户表/用户卡片中的“本月用量”是 `vpn-agent` 按用户统计的 `uplink_bytes + downlink_bytes`：`↑` 为上传（客户端→服务器），`↓` 为下载（服务器→客户端）；包含 VLESS 与 Hysteria2，不含 AnyTLS 和非 VPN 流量。它与 vnstat 整机出站口径不同：vnstat `tx` 只统计服务器默认网卡的全部出站，包含协议开销、其他服务等，因此两者通常不相等。

## AnyTLS 链接

`summary.users[].protocols.anytls` 和 `GET /users/:name/links` 的 `anytls` 字段由 `vpn-agent` 提供。插件按返回结果显示 AnyTLS 协议标签和链接：`owner` 与 `general` 均可使用 AnyTLS，需要 VPS 上的 `vpn-agent` 为对应角色返回 `anytls` 字段；普通用户不返回。AnyTLS 不纳入用户用量统计和配额。如果 `vpn-agent` 未返回 `anytls`，链接显示为“未配置”。

## 写操作与安全

- 所有路由注册在 `/api/dsh-vps-panel`，使用 DSH 的认证路由（`auth: 'required'`）。插件不监听新的端口。
- 除主机配置保存外，所有 VPS 写操作都要求界面显式点击并在确认框中确认。修改配额、启停、新增、删除和重置会触发 Hysteria2 配置更新，Hysteria2 服务可能重启约 1 秒，其他 Hysteria2 用户会短暂断流；修改限速设置或用户 VLESS 下载限速约 2 秒生效，不重启服务。
- 主机配置保存前会先执行 SSH 只读测试；保存后写入 `hosts.json`，必要时把粘贴的私钥写入 DSH 凭据。
- 粘贴的私钥按主机存在 DSH 凭据记录 `dsh-vps-panel/h-...` 中，不写入 `hosts.json`、`settings.json`、审计或日志。每次需要该私钥的 SSH 调用会把它写入权限 `0600` 的临时文件，命令结束后立即删除临时目录。只支持无口令私钥；改回私钥路径或删除主机时会删除对应凭据记录。旧版单主机凭据记录 `dsh-vps-panel/host` 会在迁移时沿用。
- HTTP API 的 `PATCH /users/:name` 每次只接受配额或启停中的一项，避免两个远端命令只成功一个时留下部分修改。owner 的配额只接受 `0`，且不能停用。
- 数值参数只接受 JSON 数字，不把布尔值、数组或字符串隐式转成数字。
- 连接链接含登录凭据。界面默认掩码，用户确认显示后才能复制。服务端只在 `GET /users/:name/links` 请求时返回链接，不在日志、事件或通知中写入链接。
- 本地 `audit.log` 只记录时间、操作类型和简短详情（用户名、字段名、主机地址或投递状态），不记录链接、密码或私钥。文件权限为 `0600`。
- 面板不直接编辑 Xray 配置、Hysteria2 配置或 SQLite 数据库。

## 本地数据

本地数据目录默认为 `$DSH_HOME/dsh-vps-panel/`：

| 文件 | 内容 |
|---|---|
| `hosts.json` | 多台 VPS 的非敏感连接字段：主机名、显示名、地址、端口、用户、私钥路径或公钥指纹、`vpn-agent` 路径。 |
| `hosts/<主机名>/notify-state.json` | 该主机已发送的阈值通知、每日简报和月度简报标记。 |
| `settings.json` | 界面保存的通知设置覆盖值。不保存 SSH 密钥或链接。 |
| `audit.log` | 链接访问、主机变更和写操作审计，每行一条 TSV。 |

新建文件使用 `0600` 权限。粘贴的私钥保存在 DSH 凭据中，不在上述目录。

## 开发与检查

```sh
npm test
npm run check
```

`npm test` 运行 agent 校验、通知规划与 HTTP 路由测试。`npm run check` 还运行客户端静态检查和 Host 插件路由冒烟检查。路由冒烟检查默认从 `$HOME/DSH/deepseek-harness/vendor/schemastery` 加载依赖；其他环境可以用 `DSH_HARNESS_ROOT` 指向 DSH 源码目录。

HTTP API、数据形状和通知状态的详细说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 已知限制

- `vpn-agent summary` 不提供磁盘容量，面板不显示磁盘。
- 线上部署的 `vpn-agent` CLI 没有 `settings` 子命令，插件改为读取 `summary.settings` 获取当前配额和全局设置。
- AnyTLS 不纳入用量统计、配额和通知；owner 和 general 的 AnyTLS 协议与链接需要 VPS 上的 `vpn-agent` 返回对应字段。
- 概览与主机总览的 vnstat 本月用量需要 `vpn-agent summary` 返回 `vnstat.month_tx_bytes`；当前尚未提供时界面显示“等待 vnstat 统计”。
- 在线数由 `vpn-agent` 汇总：VLESS 为唯一在线 IP 数，Hysteria2 为客户端实例数，AnyTLS 不计入；同一设备同时使用 VLESS 和 Hysteria2 可能显示为 2，`general` 共享账号会汇总所有使用者。
- 普通用户默认配额和最高配额由主机 `vpn-agent` 配置；插件不再提供修改入口。
- Hysteria2 修改用户或配额需要重启服务，约 1 秒断流无法避免。
- VLESS IP 明细依赖 Xray 在线 IP API，Hysteria2 `IP:端口` 明细由服务日志重建；接口或日志不可用、日志不完整时，明细分项会标记“明细不可用”或“明细不完整”。
- 通知依赖 DSH 进程运行。DSH 停止时，VPS agent 仍会采集和执行配额，但通知会在 DSH 恢复后的下一轮检查发送。
- 通知目标是插件级全局设置；多台主机共用同一个 DSH-IM 目标和阈值开关，但各自的已发送状态独立。主机切换器默认选中第一台主机，切换选择不跨刷新持久化。
