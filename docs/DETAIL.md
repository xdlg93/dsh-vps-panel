# dsh-vps-panel 技术参考

本文档说明插件的模块边界、HTTP API、本地数据、通知状态机与验证方法。用户使用说明见 [README](../README.md)。

## 模块

| 文件 | 职责 |
|---|---|
| `index.js` | DSH Host 集成：Config schema、创建 SSH 客户端、注册认证前缀路由、启动通知定时器。 |
| `client.js` | DSH Client 面板：侧边栏入口、主机切换器/主机总览/内联主机表单、可折叠卡片、用户表、编辑/链接确认、独立推送通知卡片和事件列表。 |
| `src/config.js` | 默认值与配置规范化。 |
| `src/agent.js` | `vpn-agent` 契约：用户名、协议、配额、设置校验，SSH 命令行构造，响应投影。 |
| `src/ssh-agent.js` | SSH 传输：`execFile('ssh', ...)`、连接切换、连接测试、临时私钥文件、错误分类、summary 缓存、写操作串行化。 |
| `src/hosts.js` | 多主机配置校验与 `hosts.json` 读写、旧 `host.json` 迁移辅助、主机数据目录、私钥格式校验、每主机 DSH 凭据记录存取。 |
| `src/app.js` | HTTP 路由、每主机 AgentClient 运行时与凭据应用、主机增删改、按主机隔离的摘要/事件/设置/通知状态、DSH-IM 发送、通知检查。 |
| `src/notify.js` | 纯函数：阈值和简报规划、状态转换、消息渲染。 |
| `test/` | 单元测试、HTTP 路由测试、客户端静态检查、Host 路由冒烟检查。 |

### 远端调用

插件通过下面的 SSH 形式执行命令，所有命令由固定白名单生成，每个参数单独做单引号转义：

```text
ssh -i <keyPath> -o IdentitiesOnly=yes -p <port> -o BatchMode=yes -o ConnectTimeout=8 \
  -o StrictHostKeyChecking=accept-new -o LogLevel=ERROR <user>@<host> '<agentPath>' '<command>' <args...>
```

- 读命令超时 20 秒；写命令超时 45 秒，不短于契约要求的 30 秒。
- 主机列表来自 `hosts.json`；没有 `hosts.json` 时首次启动会从旧 `host.json` 或插件配置中的 `host/port/user/keyPath` 生成第一台主机。没有主机时调用 VPS 的路由返回 `409 host-not-configured`。
- `summary.outbound_month_bytes` 来自 `vpn-agent summary` 的 vnstat 数据（优先 `vnstat.month_tx_bytes`，兼容 `vnstat.month.tx`、`outbound_month_bytes` 等字段）；缺失时为 `null`，界面显示“等待 vnstat 统计”。本月用量与全局配额的对比使用该出站值和当前主机的 `trafficQuotaGB`（十进制 GB，1T=1000GB），不使用按用户双向合计的 `total_bytes`，也不使用 agent 的 `global.budget_bytes`；`GET /summary` 返回的 `global` 字段同样会按当前主机配额覆盖为十进制预算、vnstat 出站用量和对应百分比，与界面及通知保持一致。
- `normalizeSummary` 白名单保留用户的 `online_vless`、`online_hysteria2`、`online_ips` 和 `online_detail`；明细条目只保留 IP、端口、协议与时间字段。旧版 `vpn-agent` 未返回分项时，分项为不可用状态，界面仍显示合计在线数，不把缺失明细当作 0。
- 每台主机有自己的 `AgentClient`、摘要缓存、`hostError` 和通知状态。按主机的路由通过 `?host=<主机名>` 选择运行时；未带参数时默认第一台主机，指定不存在的主机返回 `404 host-not-found`。
- 认证方式为 `keyPath` 时直接 `ssh -i <expandHome(keyPath)>`；为 `credential` 时从该主机的 DSH 凭据记录（`dsh-vps-panel/h-...`，旧单主机迁移沿用 `dsh-vps-panel/host`）读取私钥，每次 SSH 调用写入 `0700` 临时目录下的 `0600` 文件，调用结束后删除。`hosts.json`、日志、审计和 API 响应都不包含私钥内容。
- `POST /hosts/test` 与 `POST /hosts/add`、`POST /hosts/update` 通过临时 `AgentClient` 执行一次 `summary`，不写入连接状态、不共享摘要缓存。保存成功后更新对应主机的连接并清空该主机的摘要缓存。
- 插件不调用 `vpn-agent tick`，配额执行由 VPS timer 完成。插件不再调用 `set-settings` 修改 VPS Agent 设置；`/enforce` API 保留，用于手动触发 agent 的用户配额检查。
- 线上部署的 `vpn-agent` CLI 没有 `settings` 子命令。插件不依赖该子命令，当前设置始终从 `summary.settings` 读取。
- `summary` 缓存 15 秒（`refreshSeconds` 更小时按刷新间隔减 1 秒）。并发读取共享同一次 SSH 调用。写操作完成后清除缓存。缓存带有代际计数：写操作开始前发出、在写操作完成后才返回的旧 `summary` 不会重新写入缓存，写操作后的新请求也不会加入旧的 `summary` 请求。
- 写操作在单个进程内串行执行，避免两个界面操作交错修改 agent 的 SQLite 状态。

### 错误映射

| `code` | HTTP 状态 | 含义 |
|---|---|---|
| `invalid-input` | 400 | 本地参数校验失败。 |
| `agent-error` | 400 | agent 返回 `ok:false`。`no such user` 映射为 404，`user exists` 映射为 409。 |
| `not-found` | 404 | 路由不存在。 |
| `method-not-allowed` | 405 | 方法不支持。 |
| `agent-failed` | 500 | agent 非零退出且没有结构化错误。 |
| `agent-bad-response` | 502 | 输出不是有效 JSON 或缺少 `ok:true`。 |
| `ssh-failed` | 502 | SSH 连接失败或找不到 `ssh`。 |
| `agent-unavailable` | 503 | 远端 `agentPath` 不可执行。 |
| `ssh-timeout` | 504 | SSH 调用超时。 |
| `host-not-found` | 404 | 指定的 `?host=` 主机不存在。 |
| `host-not-configured` | 409 | 还没有保存任何主机。 |
| `host-not-ready` | 409 | 指定主机已保存但私钥记录读取失败。 |
| `credentials-unavailable` | 503 | 需要保存粘贴私钥但 DSH 凭据服务不可用。 |

主机表单校验失败返回 `400`；连接测试失败按上表映射（例如 SSH 失败 `502`、超时 `504`）。

## HTTP API

所有路由使用前缀 `/api/dsh-vps-panel`，要求 DSH 认证。响应为 JSON，错误响应为 `{ok:false, code, error}`。写请求使用 `content-type: application/json`，请求体最大 64 KiB。

| 方法与路径 | 说明 |
|---|---|
| `GET /hosts` | 返回所有主机的公开连接信息、状态、凭据服务是否可用和默认值。不含私钥。 |
| `POST /hosts/test` | 校验主机表单并测试 SSH + `vpn-agent summary`；不保存。`name` 用于编辑时沿用该主机已保存的私钥。 |
| `POST /hosts/add` | 校验 `name` 唯一性并测试连接，成功后写入 `hosts.json`（或 DSH 凭据中的私钥）并创建主机运行时。 |
| `POST /hosts/update` | 校验并测试主机，更新显示名和连接参数；改回 `keyPath` 时删除旧凭据记录；重置该主机通知状态。 |
| `POST /hosts/remove` | 删除主机记录、对应凭据记录和 `hosts/<主机名>/` 数据目录。 |
| `GET /summary?host=N` | 读取指定主机状态。`?fresh=1` 跳过该主机的摘要缓存。 |
| `GET /speed?host=N` | 直接执行 `vpn-agent speed` 并返回规范化的实时速率；不读取 summary 缓存，不使用完整 summary 代替。 |
| `GET /users?host=N` | 从指定主机的摘要返回用户列表。 |
| `GET /events?limit=N` | 读取最近事件，`N` 限制在 1 到 500，默认 100。后端会多取 1 条判断是否还有更多，只返回最多 `N` 条，并带 `has_more` 布尔值。 |
| `GET /settings?host=N` | 返回插件兼容默认值、本地通知设置和该主机信息，不连接 VPS。 |
| `GET /targets` | 列出 DSH-IM 机器人与推送目标。 |
| `GET /users/:name/links` | 获取指定用户的 VLESS、Hysteria2 链接；owner 与 general 可返回 AnyTLS 链接。记录审计。 |
| `POST /users` | 新增用户。体为 `{name, quota_gb?, protocols?}`。 |
| `PATCH /users/:name` | 修改配额、启停或 VLESS 下载限速。体为 `{quota_gb}`、`{enabled}` 或 `{download_limit_mbps}`，每次只接受一项；限速值为 0–100 的整数或 `"default"`（恢复角色默认），owner 仅允许 0 或 `"default"`。 |
| `DELETE /users/:name` | 删除用户。本地和 agent 都拒绝删除 owner 与 general。 |
| `POST /users/:name/reset` | 清零当前 UTC 月份用量。 |
| `POST /settings?host=N` | 体为 `{notify}` 修改插件级通知设置，或 `{agent}` 修改限速设置；一次只能提交一类。`agent` 仅接受 `speed_limit_enabled`、`default_download_limit_mbps`、`general_download_limit_mbps`、`hysteria2_download_limit_mbps`，配额和全局设置仍须在主机上配置。 |
| `POST /enforce?host=N` | 立即对指定主机执行一次 agent 配额检查。 |
| `POST /notify/test?host=N` | 向当前保存的 DSH-IM 目标发送测试消息，摘要优先取指定主机的缓存。 |

除 `/hosts*`、`/targets` 和通知设置写入外，下列路由都需要对应的 `?host=N`（省略时使用第一台主机）：`GET /users`、`POST /users`、`PATCH/DELETE /users/:name`、`POST /users/:name/reset`、`GET /users/:name/links`、`GET /events`、`GET /summary`、`GET /speed`、`POST /enforce` 和 `POST /settings` 的 `agent` 限速保存。

### 响应形状

`GET /summary` 返回 `vpn-agent summary` 的投影，并附加：

```json
{
  "ok": true,
  "period": "2026-12",
  "host": "203.0.113.10",
  "services": { "xray": "active", "hysteria-server": "active", "anytls-server": "active" },
  "system": {
    "mem_total": 1001299968,
    "mem_available": 607629312,
    "swap_total": 2516578304,
    "swap_free": 2515746816,
    "load": [0.22, 0.16, 0.06],
    "uptime_seconds": 683686,
    "mem_used_pct": 39.3,
    "swap_used_pct": 0
  },
  "total_bytes": 0,
  "outbound_month_bytes": 12345678,
  "global": {
    "budget_bytes": 2000000000000,
    "budget_gb": 2000,
    "used_bytes": 12345678,
    "status": "ok",
    "enforce": false,
    "percent": 0
  },
  "settings": {
    "default_quota_gb": 100,
    "max_quota_gb": 100,
    "global_budget_gb": 2000,
    "global_enforce": false,
    "speed_limit_enabled": true,
    "default_download_limit_mbps": 20,
    "general_download_limit_mbps": 50,
    "hysteria2_download_limit_mbps": 100
  },
  "speed_limit": {
    "enabled": true,
    "owner_download_limit_mbps": 0,
    "default_download_limit_mbps": 20,
    "general_download_limit_mbps": 50,
    "hysteria2_download_limit_mbps": 100,
    "service": "active"
  },
  "speed": {
    "ok": true,
    "available": true,
    "stale": false,
    "ts": "2027-01-02T14:20:00+00:00",
    "ts_epoch": 1798870800,
    "interval_seconds": 2.02,
    "sample_seconds": 2,
    "users": {
      "general": {
        "down_bps": 300000,
        "up_bps": 10000,
        "vless_down_bps": 0,
        "vless_up_bps": 0,
        "hysteria2_down_bps": 300000,
        "hysteria2_up_bps": 10000
      }
    },
    "protocols": {
      "vless": { "down_bps": 0, "up_bps": 0, "available": true },
      "hysteria2": { "down_bps": 300000, "up_bps": 10000, "available": true },
      "anytls": { "down_bps": null, "up_bps": null, "available": false }
    },
    "total": { "down_bps": 300000, "up_bps": 10000 }
  },
  "users": [
    {
      "name": "general",
      "role": "general",
      "enabled": true,
      "blocked_reason": "",
      "protocols": { "vless": true, "hysteria2": true },
      "quota_bytes": 107374182400,
      "quota_gb": 100,
      "download_limit_mbps": 20,
      "download_limit_override": null,
      "uplink_bytes": 0,
      "downlink_bytes": 0,
      "used_bytes": 0,
      "percent": 0,
      "online": 0
    }
  ],
  "fetched_at": "2026-12-31T11:37:20.000Z",
  "cached": false,
  "refresh_seconds": 60,
  "owner_name": "owner",
  "general_name": "general",
  "host_name": "example-203.0.113.10",
  "host_label": "Example 203.0.113.10",
  "host_configured": true,
  "hosts": [
    { "name": "example-203.0.113.10", "label": "Example 203.0.113.10", "status": "ok", "error": "" }
  ]
}
```

`summary.outbound_month_bytes` 为 vnstat 当月全部出站字节数；`null` 表示 `vpn-agent` 尚未提供 vnstat 统计。

`summary.settings` 包含限速设置（`speed_limit_enabled`、`default_download_limit_mbps`、`general_download_limit_mbps`、`hysteria2_download_limit_mbps`）；`summary.speed_limit` 额外给出 owner 生效值、协议上限和 `vpn-speedlimit` 服务状态。`summary.users[].download_limit_mbps` 是该用户当前生效的 VLESS 下载上限（0 表示不限），`download_limit_override` 为 `null`（继承角色默认）、`0`（用户覆盖为不限）或 1–100（用户覆盖值）。`summary.settings.speed_limit_enabled=false` 时全部不限速，但实时采样仍继续。

`summary.speed` 与 `GET /speed` 结构相同（见上示例）。速度字段以 bps 为单位，投影会校验为有限非负数；`protocols` 固定包含 `vless`、`hysteria2`、`anytls`，AnyTLS 的 `down_bps/up_bps` 固定为 `null`、`available:false`，不会转成 0。`available:false` 保留为采样不可用；`stale:true` 保留为采样文件过期；缺失或格式错误的响应投影为 `available:false` 的安全结构。

`summary.users[].protocols` 包含 `vless`、`hysteria2`、`anytls`。`anytls` 由 `vpn-agent` 根据 `/etc/anytls/env` 是否可读和用户角色计算；owner 与 general 可为 `true`。界面概览只展示服务状态、全局配额和用户数，不展示系统内存、负载和运行时间；`system` 字段仍保留在 API 响应中。

`GET /settings` 返回插件本地信息，不读取 VPS 设置；限速设置不保存在插件本地，应从 `GET /summary` 的 `settings` / `speed_limit` 读取：

```json
{
  "ok": true,
  "defaults": {
    "default_quota_gb": 100,
    "max_quota_gb": 100,
    "global_budget_gb": 2000,
    "global_enforce": false
  },
  "notify": {
    "enabled": true,
    "botId": "",
    "targetId": "",
    "format": "plain",
    "user80": true,
    "user100": true,
    "global80": true,
    "global100": true,
    "daily": false,
    "monthly": false
  },
  "notify_ready": false,
  "target_configured": false,
  "refresh_seconds": 60,
  "owner_name": "owner",
  "general_name": "general",
  "host": "203.0.113.10",
  "host_name": "example-203.0.113.10",
  "host_label": "Example 203.0.113.10",
  "host_configured": true,
  "host_error": "",
  "dsh_im_available": true,
  "updated_at": "2026-12-31T11:37:20.000Z"
}
```

`GET /hosts` 返回：

```json
{
  "ok": true,
  "hosts": [
    {
      "name": "example-203.0.113.10",
      "label": "Example 203.0.113.10",
      "host": "203.0.113.10",
      "port": 22,
      "user": "root",
      "authType": "keyPath",
      "keyPath": "~/.ssh/id_ed25519_vps",
      "keyMeta": null,
      "agentPath": "/usr/local/bin/vpn-agent",
      "updatedAt": "2026-12-31T04:32:00.000Z",
      "status": "ok",
      "error": ""
    }
  ],
  "credentials_available": true,
  "defaults": { "port": 22, "user": "root", "agentPath": "/usr/local/bin/vpn-agent" }
}
```

`POST /hosts/test` 请求体字段为 `name?`（编辑时用于沿用该主机私钥）、`label?`、`host`、`port?`、`user`、`authType`（`keyPath` 或 `credential`）、`keyPath?`、`privateKey?`、`agentPath?`。响应包含 `detail:{period, users, services, services_active}` 和粘贴新私钥时的 `key_meta:{type, publicKey, fingerprint, comment}`。`POST /hosts/add` 还要求唯一 `name`；`POST /hosts/update` 用 `name` 定位主机，`label` 可改，内部 `name` 不变。编辑 `credential` 主机时不重新粘贴私钥则沿用已保存的私钥；改用 `keyPath` 会删除已保存的私钥记录。`POST /hosts/remove` 请求体为 `{name}`。

`POST /settings` 支持两类请求体，且一次只能提交一类：`notify` 字段支持上表中的通知字段，响应包含 `saved:{agent:false,notify:true}`、`hysteria_restart:false` 和 `settings:null`；`agent` 字段仅接受四个限速键（`speed_limit_enabled` 布尔，`default_download_limit_mbps`/`general_download_limit_mbps` 为 1–100 的整数，`hysteria2_download_limit_mbps` 为 0–1000 的整数），服务端先本地校验，再通过 `vpn-agent set-settings` 写入，成功后失效 summary 缓存并返回 `settings`（限速设置投影）、`saved:{agent:true,notify:false}` 和 `hysteria_restart:false`。任何 `agent` 中的配额、全局或未知键都返回 400，且不连接 VPS；`notify` 与 `agent` 同时提交也返回 400。用户默认/最高配额由主机 `vpn-agent` 决定，插件读取 `summary.settings` 用于用户表单校验，不在插件侧修改配额或全局设置。

数值输入只接受 JSON 数字。普通用户配额上限由主机 `summary.settings.max_quota_gb`（默认 100GB）决定；`general` 用户按角色允许 1–1024GB（1TiB），不受 `max_quota_gb` 限制；owner 只能为 0。布尔值、数组和数字字符串返回 400，不做隐式转换。`PATCH /users/:name` 的 `quota_gb`、`enabled`、`download_limit_mbps` 三者互斥，同时提交多项时返回 400；多个远端命令无法原子执行，因此一次只允许一种修改（界面同时修改配额和限速时按顺序分别发送）。owner 的配额只接受 `0`，且不能停用；owner 的下载限速只接受 `0` 或 `"default"`。`PATCH /users/:name` 限速成功返回 `{ok:true, name, changed:{download_limit_mbps:<覆盖值>}, hysteria_restart:false, result}`，其中 `result` 为 `set-speed-limit` 的响应，不改变配额与链接，也不重启服务；事件类型为 `speed_limit`，详情为 `50Mbps` 或 `default`。owner 和 general 的保留名来自配置中的 `ownerName` 和 `generalName`，默认值为 `owner` 和 `general`。

`POST /users` 返回：

```json
{
  "ok": true,
  "user": { "name": "alice", "role": "user", "quota_gb": 100 },
  "links": {
    "ok": true,
    "name": "alice",
    "role": "user",
    "vless": "vless://...",
    "hysteria2": "hysteria2://...",
    "anytls": null
  },
  "protocols": ["vless", "hy2"],
  "hysteria_restart": true
}
```

`GET /users/:name/links` 返回 `{ok, name, role, vless, hysteria2, anytls}`。没有配置的协议字段为 `null`；`anytls` 可为 owner 或 general 有值，具体由 `vpn-agent` 返回。链接只在响应中返回。

`POST /notify/test` 返回 `{ok, delivery:{status, reason?}}`。`status` 为 `sent`、`queued`、`failed` 或 `skipped`。`ok` 仅在 `sent` 或 `queued` 时为 `true`。未配置目标时返回 400。


## 本地数据

`hosts.json` 保存多台主机的非敏感连接字段：

```json
{
  "version": 1,
  "hosts": [
    {
      "name": "example-203.0.113.10",
      "label": "Example 203.0.113.10",
      "host": "203.0.113.10",
      "port": 22,
      "user": "root",
      "authType": "keyPath",
      "keyPath": "~/.ssh/id_ed25519_vps",
      "agentPath": "/usr/local/bin/vpn-agent",
      "trafficQuotaGB": 2000,
      "createdAt": "2026-12-31T04:32:00.000Z",
      "updatedAt": "2026-12-31T04:32:00.000Z"
    }
  ]
}
```

认证方式为 `credential` 时，主机记录包含 `authType`、`credentialKey` 和公钥元数据 `keyMeta`，不记录私钥；私钥保存在 DSH 凭据的 `credentialKey` 记录（`dsh-vps-panel/h-...`，`kind: grant`，`payload.version: 1`，`payload.privateKey`）。切换到 `keyPath` 或删除主机时删除该凭据记录。

首次启动没有 `hosts.json` 时，会从旧版 `host.json`（保留其中 `dsh-vps-panel/host` 凭据引用）或插件配置生成一条主机记录并写入 `hosts.json`；旧 `host.json` 和旧 `notify-state.json` 迁移成功后删除，通知状态移到 `hosts/<主机名>/notify-state.json`。每台主机的数据目录为 `hosts/<主机名>/`。

`settings.json` 只保存通知覆盖值，不保存限速设置（限速保存在各主机 `vpn-agent`）：

```json
{
  "notify": {
    "enabled": true,
    "botId": "bot-1",
    "targetId": "target-1",
    "format": "markdown",
    "user80": true,
    "user100": false,
    "global80": true,
    "global100": false,
    "daily": true,
    "monthly": false
  }
}
```

`hosts/<主机名>/notify-state.json` 保存该主机的通知状态：

```json
{
  "version": 1,
  "users": {
    "alice": { "period": "2026-12", "level": 80, "sent_at": "2026-12-31T11:37:20.000Z" }
  },
  "global": { "period": "2026-12", "level": 80, "sent_at": "2026-12-31T11:37:20.000Z" },
  "daily": "2026-12-31",
  "monthly": "2026-12"
}
```

每个用户记录只保留当前高于阈值的状态。用户低于阈值、被删除、进入新周期或关闭对应阈值时，记录会被清除。全局记录同理。重置用量、删除用户和新增用户成功后，服务端立即删除该用户的已发送记录，因此同一周期内重新达到阈值会再次通知。通知检查提交状态时会校验版本；等待发送期间发生的本地清理不会被旧检查结果覆盖。`daily` 使用服务所在机器的本地日期，`monthly` 使用 `summary.period` 的 UTC 年月。`summary.period` 缺失或不是 `YYYY-MM` 时，投影会回退到当前 UTC 年月，避免重复提醒。

`audit.log` 每行包含 ISO 时间、操作类型和简短详情，用制表符分隔。主机变更记录为 `host-add`、`host-update` 或 `host-remove` 加主机名和地址；按用户的操作详情以主机名开头，例如 `links` 后跟 `<主机名> <用户名>`。新增、修改配额、启停、修改下载限速、重置、删除、设置修改、强制配额检查、测试通知和主机变更各有一行；修改用户下载限速记录字段名 `download_limit_mbps`，限速设置修改记录字段名清单，均不记录具体数值。写操作不会把链接、密码、私钥、配额设置值或通知目标写进审计。

`hosts.json`、`settings.json` 和每台主机的 `notify-state.json` 通过临时文件加 `rename` 原子写入，`audit.log` 追加写入；文件创建权限为 `0600`。同一个进程内对 `settings.json` 和每台主机通知状态的写入分别串行；不同主机的通知状态互相独立。

## 通知流程

1. 定时器每 `refreshSeconds` 秒运行一次，插件启动 5 秒后先运行一次。
2. 通知未启用、缺少目标或没有任何事件类型时跳过，不连接 VPS；某台主机私钥读取失败时该主机跳过，不影响其他主机。
3. 遍历所有主机，各自读取缓存摘要；缓存过期时执行一次对应主机的 `summary`。
4. `planNotifications` 计算新阈值和到期简报，返回两份状态：发送失败时使用的 `baseState` 和发送成功后使用的 `deliveredState`。
5. 组合为一条消息并通过 DSH-IM 发送。
6. `sent` 和 `queued` 时写入 `deliveredState`；`failed` 和 `skipped` 时只写入 `baseState`，新阈值保留到下一轮重试。
7. 编辑或删除主机时只重置该主机的 `hosts/<主机名>/notify-state.json`，不影响其他主机；`checkNotifications()` 在多主机时返回 `{ok, results:[{host, ...}]}`。
8. 全局用量通知使用 `summary.outbound_month_bytes`（vnstat 全部出站）和该主机的 `trafficQuotaGB`；通知中的全局配额按十进制 GB/T 格式化（`trafficQuotaGB=2000` 显示为 `2T`），与实时概览保持一致；缺少 vnstat 数据时不触发全局阈值通知。

阈值判定使用字节整数比较：

```text
used >= quota                       -> 100% 级别
used * 100 >= quota * 80            -> 80% 级别
quota == 0 或 role == owner         -> 不通知
```

同一轮中，每个用户只通知当前达到的最高已启用阈值。例如只启用 80% 时，达到 100% 只发送 80% 通知。

## 界面要点

- 主机切换器、主机总览和编辑主机标题只显示主机名（`label`，例如 `edge`），不显示地址；主机总览的列为主机、状态、本月用量、用户 / 在线、操作，不显示地址、SSH 用户和认证方式；用户 / 在线列单行显示该主机 summary 的 `3 个用户 · 在线用户 2 · 在线数 2`；本月用量列单行显示 `46.09 GB / 2T (2.5%)`，列间距比此前紧凑，窄屏仍保留横向滚动。
- 实时概览（标题“实时概览”）顶部包含服务状态、本月用量 / 全局配额、用户 / 在线、实时速率四张概览卡。实时速率卡显示 VLESS 与 Hysteria2 的总下载/上传速度、合计、约 2 秒平均和采样更新时间；AnyTLS 固定显示“不统计”，不显示为 0；`available=false` 显示“采样不可用”，`stale=true` 仍保留数值并标记“数据过期”。速度由独立的 `GET /speed` 每 4 秒轮询，首屏可用 `summary.speed` 回退，完整 `summary` 仍按 `refresh_seconds` 轮询。
- 实时概览的“本月用量 / 全局配额”使用 vnstat 全部出站与该主机的 `trafficQuotaGB` 对比；主机总览的本月用量列取各主机 `summary` 的同一口径。
- 实时概览在顶部四张概览卡下方增加多列用户卡片，固定 owner 第一、general 第二，其余用户按在线优先排序；显示用户名、角色、在线数与 `VLESS : n  ·  HY : n` 分项、本月用量及上传/下载；不显示配额和操作按钮。概览“用户 / 在线”卡的明细同时显示总用户数、在线用户数和在线数（不使用“人”作为单位）。
- 不提供配额设置表单：普通用户默认配额和最高配额由主机 `vpn-agent` 配置，插件只读取并在新增/编辑用户时校验；全局硬限制不再设置。限速设置使用独立的“限速设置”折叠卡片（id `speed`），位于用户与配额与推送通知之间。
- “限速设置”卡片从 `summary.settings` 读取 agent 当前值，包含限速总开关、普通用户默认下载（1–100，默认 20 Mbps）、general 默认下载（1–100，默认 50 Mbps）、Hysteria2 协议共享上限（0–1000，默认 100 Mbps，0 表示协议级不限）和 `vpn-speedlimit` 服务状态；总开关关闭时显示“限速已关闭（不限速）”，但保留已保存数值并继续显示实时速率。卡片说明只限下载、VLESS 每用户共享、Hysteria2 协议级共享且包含 owner、AnyTLS 不统计/不限速、关闭恢复语义及约 2 秒生效且不重启服务。保存前做整数/布尔校验与确认弹窗对比，提交 `POST /settings` 的四项 `agent` 限速字段。
- 用户与配额卡片列顺序为：用户、在线数、协议、实时速率、本月用量、配额、限速、状态、操作。实时速率列位于本月用量之前，显示该用户 `speed.users[name]` 的总下载/上传，无条目显示 `—`，真实 0 显示 `0 bps`；`available=false` 显示“采样不可用”，`stale=true` 在单元格和面板顶部提示“数据过期”。限速列位于配额和状态之间，显示生效 VLESS 下载上限（Mbps 或“不限”）及来源（继承默认/用户覆盖/所有者/限速关闭）；owner 固定不限且不提供编辑入口。
- 用户编辑弹窗在配额之外增加 VLESS 下载限速选项：恢复默认（继承角色默认）、不限（0）、自定义 1–100；初始值由 `download_limit_override` 决定（`null` 继承、`0` 不限、正整数覆盖），并展示当前生效值与来源。owner 显示不限且不可编辑。同时修改配额和限速时，界面在同一个确认流程内按“先配额后限速”顺序发送两个互斥的 `PATCH /users/:name`（第二个失败会刷新已生效的 summary/events/speed 并在确认框显示错误）；仅修改限速不提示 HY2 重启，修改配额仍提示。
- 全局流量配额（单位 T，默认 2T）移入添加/编辑主机表单，保存为 `hosts.json` 的 `trafficQuotaGB`；它只用于 vnstat 出站展示和全局用量通知，不参与 VPS agent 配额检查。
- 添加/编辑主机表单第二行使用固定四列网格（≤980px 两列）；切换“SSH 认证方式”不会改变下拉框位置和宽度，“粘贴私钥”时 vpn-agent 路径占两列，私钥输入区位于下一行。
- 插件内所有下拉框使用普通元素实现的自定义控件，不再渲染原生 `<select>`；边框和箭头绘制在包装层上，在展开、聚焦以及选择选项后保持可见，支持点击外部关闭、Escape、方向键与回车选择。
- SSH 密钥引导命令为 `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_vps -C "vps"`，保留 `ssh-copy-id` 行。
- 插件根节点和卡片固定 `corner-shape: round`，避免 DSH 0.2.1 桌面版的全局 superellipse 圆角造成卡片双描边。
- 事件记录将 `speed_limit` 翻译为“限速”，时间仍按本地时区显示。
- DSH-IM 通知目标、阈值、日报/月报和测试通知位于独立的“推送通知”折叠卡片（id `notify`）。推送目标与消息格式并排在同一行，阈值通知与用量简报位于下一行；两行共用等宽双列网格，左列左右边缘对齐、右列左右边缘对齐，窄屏自动改为单列；保存/测试按钮与测试提示位于底部同一行。
- 事件记录卡片标题说明为单行“最近 100 条操作与配额事件，查询更多事件：vpn-agent events --limit 500。”；卡片内不嵌套小卡片，也不再单独显示命令文本块或复制按钮。
- 用户与配额卡片顶部显示在线用户数、在线数和离线数，并提供“仅看在线”筛选；用户表“在线数”列位于用户名右侧，在线时显示 `2（VLESS : 1  ·  HY : 1）` 并可点击，离线显示 `离线`。
- 点击用户表或概览用户卡片中的在线数打开“在线明细”弹窗：按协议分组展示 `online_ips`（VLESS 为 IP、最后活跃时间与实时速率；Hysteria2 为 `IP:端口`、连接时间与实时速率），并根据 `online_detail` 的 `available`/`complete` 标记“明细可用/明细不可用/明细完整/明细不完整”；不可用时不伪造条目，不完整时保留已知条目并提示缺失数量。实时速率列取自 `speed.users[name]` 的对应协议合计（VLESS 为 `vless_down_bps/vless_up_bps`，Hysteria2 为 `hysteria2_down_bps/hysteria2_up_bps`），在单元格内分两行显示下载/上传；`vpn-agent` 不提供按 IP 或实例拆分的速率，因此同一协议多行显示同一协议合计，并在弹窗注释中明确说明。整体或对应协议 `available=false` 时显示“采样不可用”，缺失条目显示 `—`，`stale=true` 在弹窗内提示“数据过期”，`speedError` 提示刷新失败并保留旧值。
- 所有模态弹窗（添加用户、编辑用户、连接链接、在线明细、确认框）使用与添加/编辑主机相同的标题栏、边框、字号、间距和按钮样式，只是以遮罩弹窗显示。
- 初始加载主机概要期间，实时概览显示“加载中”，不再出现“VPS 概要不可用”设置警告；首次概要请求失败会自动重试一次，之后仍可手动刷新。
- 插件面板在内存中缓存上次的 `hosts`、各主机 `summary`、`events`、`settings`、`targets` 和主机用量。切换离开后再次进入时立即用缓存渲染实时概览和用户与配额（标题显示“缓存数据”），同时在后台刷新；刷新完成后切回“实时数据”。实时速率不写入额外缓存：有 `/speed` 状态时优先使用，首屏或失败时回退到缓存的 `summary.speed`；页面打开且有当前主机时每 4 秒请求 `/speed`，与 `summary` 轮询独立。缓存只存在当前页面内存中，不写入磁盘；刷新整个 DSH 页面或重载插件后清空，首次进入仍需等待首次 `/summary` 返回。删除主机时清理对应主机缓存和速度状态。

## 面板安全

- `/api/dsh-vps-panel` 使用 DSH 的认证路由策略 `auth: 'required'`。DSH 0.2.3+ 由 WebServer 执行路由鉴权；DSH 0.2.1/0.2.2 不支持路由 `auth` 字段，handler 会额外通过 `connection.admit(req)` 执行相同的 Host/Origin 与浏览器 Cookie 校验，避免出现未认证访问。`engines.dsh` 声明为 `>=0.2.1-rc.1 <0.5.0`。
- 链接显示和复制必须在界面的链接对话框中显式确认。关闭对话框后组件状态清空；AnyTLS 使用同样的默认掩码和显式显示流程。
- 所有 VPS 写操作在界面上需要确认步骤；写请求进行中按钮禁用。主机保存前先做只读连接测试；删除主机在主机总览内展开红色确认条。
- 主机切换器、主机总览、主机编辑表单与 dsh-multi-server-monitor 保持相同的描边、点状状态、选中反色和操作按钮布局；页面只保留实时概览、用户与配额、限速设置、通知、事件、主机总览等卡片。
- 主机表单只显示粘贴私钥的公钥指纹；私钥不会回显、写入 `hosts.json` 或进入日志。持久化私钥只保存在 DSH 凭据，执行 SSH 时临时落盘为 `0600` 文件并在调用结束删除。
- 插件不调用浏览器 `alert`、`confirm` 或 `prompt`，也不向控制台打印链接或私钥。
- 本地 `localStorage` 只保存六个折叠面板的展开状态（`dsh-vps-panel.panel.<id>`：`overview`、`users`、`speed`、`notify`、`events`、`hosts`），不保存链接、私钥或连接信息。
- 本地通知设置只包含 botId、targetId 和开关，不包含密钥。

## 验证

运行：

```sh
npm test
npm run check
```

测试组成：

- `test/agent.test.js`：命令构造和引号转义、JSON 解析、字段校验（含普通用户 100GB 与 general 1024GB 配额上限、限速设置参数与每用户 0–100/default/owner 限制）、`normalizeSpeed`（保留 available/stale、AnyTLS null、bps 校验）、摘要投影（含限速设置、per-user 限速字段、AnyTLS 协议/链接与 vnstat 出站字段）、默认全局配额 2000GB 和默认用户配额 20GB、SSH 参数、未配置主机、连接切换、临时私钥文件、错误分类、`speed` 读超时且不走缓存、缓存和写入串行化。
- `test/hosts.test.js`：主机输入/名称校验、公开字段过滤、`hosts.json` 读写、旧 `host.json` 读取、每主机数据路径、DSH 凭据记录和私钥解析。
- `test/notify.test.js`：阈值通知、去重、恢复、周期切换、全局配额、每日和月度简报、消息内容、异常用户名键。
- `test/routes.test.js`：真实 HTTP 服务器上的只读和写路由、`GET /speed` 与 summary 缓存隔离、限速设置 `agent` 分支的参数/校验/拒绝配额键、用户 `download_limit_mbps`（10/50/default/0、owner 限制、互斥字段）、主机列表/添加/测试/更新/删除、多主机摘要与设置隔离、每主机通知状态和删除清理、旧数据迁移、私钥凭据隔离、DSH-IM 目标、通知循环和失败重试、审计内容。
- `test/client-check.mjs`：检查客户端关键交互、主机切换器/主机总览/添加编辑步骤、主机总览列、vnstat 用量、主机全局流量配额表单、无配额设置卡片、独立限速设置卡片、4 秒独立 `/speed` 轮询与 summary 轮询隔离、协议速度/AnyTLS 不统计/stale/available 文案、实时速率统一文案、用户限速与实时速率列、在线明细实时速率列及协议合计口径、用户编辑限速/顺序 PATCH/owner 只读、`speed_limit` 事件、独立推送通知卡片、按主机隔离的查询、折叠面板、卡片与弹窗样式、自动重试、用户单行表格、通用 AnyTLS、链接掩码、确认流程和双语文案键完整性。
- `test/smoke-routes.mjs`：加载真实 `index.js`，验证 Config 和认证前缀路由注册，并请求不需要 SSH 的本地端点。

`test/smoke-routes.mjs` 需要 DSH 的 `@deepseek-ai/schemastery`。它默认从 `$HOME/DSH/deepseek-harness/vendor/schemastery` 建立临时链接，测试结束后清理；其他环境可以通过 `DSH_HARNESS_ROOT` 指定 DSH 源码目录。
