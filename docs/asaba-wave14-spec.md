# Wave 14 工程规格：可插拔 MCP 底座、首批个人 MCP 与手机端轻量协同

> **状态**：设计已定稿（待按 Batch 1 → Batch 2 → Batch 3 分批下发 Codex 施工）
> **前置基线**：Wave 13（浅羽手账、温润毒舌人设、空闲心跳与对话式档案）已终审通过。
> **核心原则**：严守浅羽架构防漂移红线——通用 Tool Calling、只读全自动 / 写入控制强制走一键轻确认卡片、模块化拆分防巨石单文件、保护 DeepSeek 前缀缓存、零破坏兼容现有 `mind-garden.db` 与 `sync-server` 数据。

---

## 一、总体架构与分批规划

Wave 14 将浅羽的能力边界从“本机内置工具”自然延伸到“外部可插拔工具（MCP）”与“离桌随身轻采集/查聊（手机端）”，拆分为 3 个低耦合、可独立验收的 Batch：

| Batch | 范围 | 核心交付物 | 验证档位 |
| --- | --- | --- | --- |
| **W14-Batch 1** | Rust 轻量 MCP Client 底座与安全分级网关 | `src-tauri/src/asaba_mcp/`（`stdio` + `Streamable HTTP`）+ `ActionCard::McpToolCall` 一键轻确认卡 + 「快捷入口与工具」MCP 配置卡 | 二档（Rust 定向单测 + `npm run check`） |
| **W14-Batch 2** | 首批自研个人 MCP（纯 Node.js `.mjs`） | `mcp-servers/pc-health-mcp.mjs`（电脑深度体检与轻控制）+ `mcp-servers/bilibili-fav-mcp.mjs`（B 站吃灰收藏夹榨干）+ 设置页一键启用 | 二档（Node 协议单测 + 真机 Tauri 实测） |
| **W14-Batch 3** | 手机端轻量协同（复用 `sync-server` VPS） | `sync-server` 收件箱/随身快照/轻量流式对话 API + `/mobile/` 风格 A 极简 PWA + 桌面端收件箱拉取与整理 + MacroDroid 接入模板 | 二档（`sync-server` `node --test` + Rust 定向单测 + `npm run check`） |

---

## 二、W14-Batch 1：Rust 侧轻量 MCP Client 底座与安全分级网关

### 1. 技术选型与协议依据
- **实现方式**：在 `sites-app/src-tauri/src/asaba_mcp/` 下自研轻量 JSON-RPC 2.0 MCP Client，**不新增 `rmcp` 等重型依赖**，直接复用现有 `tokio::process`、`reqwest`（已支持 `rustls` + `stream` + `gzip`）和 `serde_json`。
- **协议对齐**：基于 MCP 官方规范（`2025-03-26` / `2026-07-28`），实现核心握手与工具闭环：
  - `initialize`（`protocolVersion: "2025-03-26"`）→ `notifications/initialized`
  - `tools/list`（解析 `name`、`description`、`inputSchema` 与 `annotations: { title, readOnlyHint, destructiveHint, idempotentHint, openWorldHint }`）
  - `tools/call`（解析 `content` 数组中的 `text` / `resource` 文本片段与 `isError` 标志）
- **双传输层**：
  - **`stdio`**：按需懒启动子进程；Windows 下强制设置 `CREATE_NO_WINDOW`（`0x0800_0000`）防弹黑框；`stdin`/`stdout` 行缓冲 JSON-RPC 通信，`stderr` 限长（8 KiB）收集用于诊断报错；空闲 5 分钟自动优雅回收进程。
  - **`streamable_http`**：向统一端点发 `POST`（`Accept: application/json, text/event-stream`），自动捕获并后续透传 `mcp-session-id` 请求头；同时兼容 `application/json` 直返与 `text/event-stream` SSE 事件帧解析；URL 仅允许 `https://` 或本机 `http://127.0.0.1` / `http://localhost`。

### 2. 配置存储与凭据隔离
- 配置文件路径：`<app_data_dir>/asaba/mcp-servers.json`（临时文件 + 原子替换写入）。
- 数据结构（`McpServerConfig`）：
  - `id: String`（唯一 slug，正则 `^[a-z0-9][a-z0-9_-]{0,31}$`）
  - `name: String`（显示名，≤ 48 字）
  - `enabled: bool`
  - `transport: McpTransport`：
    - `Stdio { command: String, args: Vec<String>, cwd: Option<String>, env: BTreeMap<String, String>, secret_env_keys: Vec<String> }`
    - `StreamableHttp { url: String, headers: BTreeMap<String, String>, secret_header_keys: Vec<String> }`
  - `trust_policy: McpTrustPolicy`（默认 `Strict`；可选 `TrustReadonlyAnnotations`）
  - `tool_overrides: BTreeMap<String, McpToolPolicy>`（`AutoReadonly` | `Confirm` | `Disabled`）
- **凭据安全**：所有敏感变量（如 `BILI_SESSDATA`、远程 `Authorization` Header）通过现有 `keyring` crate 存入 Windows 凭据管理器（service: `life-strategy-library-mcp`，key: `<server_id>:<secret_key>`），`mcp-servers.json` 中仅保存键名列表 `secret_env_keys` / `secret_header_keys`，绝不明文落盘。

### 3. 安全分级网关（遵循「注解默认不可信」原则）
MCP 规范明确指出 `ToolAnnotations` 只是服务端提示，不能无条件当安全边界。网关按以下优先级判定工具执行模式：
1. `tool_overrides[tool] == Disabled` → **不暴露给模型**，直接屏蔽。
2. `tool_overrides[tool] == Confirm` → **强制走一键轻确认卡**。
3. `tool_overrides[tool] == AutoReadonly` → **只读全自动执行**。
4. 未设单工具覆盖时：
   - 仅当 `server.trust_policy == TrustReadonlyAnnotations` **且** `annotations.readOnlyHint == Some(true)` **且** `annotations.destructiveHint != Some(true)` 时 → **只读全自动执行**；
   - 其他一切情况（默认 `Strict`、未标注注解、`readOnlyHint != true`、或 `destructiveHint == true`）→ **强制拦截，转为 `ActionCard::McpToolCall` 一键轻确认卡**。

### 4. 与 `asaba_agent` 集成与前缀缓存保护
- **防巨石单文件**：核心逻辑全部放在 `sites-app/src-tauri/src/asaba_mcp/`（`mod.rs`, `config.rs`, `protocol.rs`, `transport.rs`, `registry.rs`）；`asaba_agent.rs` 仅新增极薄的挂接代码。
- **工具名映射**：暴露给 DeepSeek 的外部工具名固定为 `mcp__<server_id>__<sanitized_tool>`（总长 ≤ 64，超长截断并附 6 位 SHA-256 短哈希防碰撞），并在 `McpRegistry` 内维护反向查找表。
- **前缀缓存保护**：
  - 外部工具按 `(server_id, tool_name)` **严格字典序**追加在内置 `asaba_tools::tool_definitions()` 末尾，总数上限 `32` 个；
  - 未启用任何 MCP Server 时，工具数组与现有一字节不差，零缓存抖动；
  - 每次 `tools/call` 超时默认 `30s`，输出文本硬截断至 `16 KiB`（附截断提示），防止单个异常 MCP 撑爆上下文。
- **两阶段确认闭环**：
  - 在 `asaba_tools.rs` 的 `ActionPlan` 与 `ActionCard` 新增变体：
    - `ActionPlan::McpToolCall { server_id, server_name, tool_name, display_name, arguments, destructive }`
    - `ActionCard::McpToolCall { id, server_id, server_name, tool_name, display_name, summary, arguments_preview, destructive, confirmed, ok, result_summary }`
  - 拦截写入/控制类 MCP 工具时，生成卡片并向模型返回 `{ "cardId": id, "status": "awaiting_confirmation" }`。
  - 用户点击卡片「确认执行」→ `asaba_agent_confirm_action` 冻结卡片并调用 `asaba_mcp::call_tool` → 将执行成败与精简结果（≤ 2 KiB）回写 `sessions.json` 并广播 `AgentEvent::ActionCard` 更新 UI。

### 5. 前端 UI 落点
- **设置面板**：新建懒加载组件 `sites-app/desktop/v2/AsabaMcpSettingsCard.tsx`，挂在「快捷入口与工具」设置区（与 `AsabaImageSearchCard` 并列）：
  - 展示已配置的 MCP Server 列表（状态点、已发现工具数、信任模式切换、启用开关、测试连接/刷新工具、展开查看各工具的只读/需确认标签及单工具策略覆盖）；
  - 支持「新增自定义 MCP（Stdio / Streamable HTTP）」与「配置敏感环境变量/请求头（写入系统凭据）」。
- **确认卡片**：新建懒加载组件 `sites-app/desktop/v2/AsabaMcpActionCard.tsx`，由 `AsabaActionCardView.tsx` 分发渲染：
  - 柔和暖金/警示标签区分普通外部操作与 `destructive` 危险控制操作；
  - 折叠展示参数 JSON 预览；确认后直接内联显示执行回执摘要。

---

## 三、W14-Batch 2：首批个人 MCP 生态（纯 Node.js `.mjs`）

所有自研个人 MCP 统一存放于仓库根目录 `mcp-servers/`，使用本机已有的 Node.js（`>= 20` / `24`）零外部 npm 依赖运行，通过标准 `stdio` 接入浅羽。设置页提供「一键添加推荐 MCP」快捷入口（自动探测本机 `node` 与 `mcp-servers/*.mjs` 路径，默认 `trust_policy = TrustReadonlyAnnotations`）。

### 1. 电脑深度体检与轻控制 MCP（`mcp-servers/pc-health-mcp.mjs`）
> 与 Wave 13 心跳（基础 uptime / 内存 / C 盘剩余）职责清晰分层：本 MCP 专注**按需深度排查 + 受控轻操作**。

| 工具名 | 注解分级 | 执行模式 | 能力与安全边界 |
| --- | --- | --- | --- |
| `pc_top_processes` | `readOnlyHint: true` | 全自动 | 返回按 CPU 或内存排序的 TOP N（默认 10，上限 25）进程信息（PID、名称、内存 MB、CPU 秒、路径摘要） |
| `pc_disk_hotspots` | `readOnlyHint: true` | 全自动 | 扫描安全目录（`temp` / `downloads` / `user_profile` 或指定已存在目录）一级大子目录与大文件 TOP 15（10s 超时防卡死） |
| `pc_recent_errors` | `readOnlyHint: true` | 全自动 | 读取 Windows Application/System 事件日志近 24 小时 Critical/Error 聚合摘要（最多 20 条） |
| `pc_network_battery` | `readOnlyHint: true` | 全自动 | 读取电池状态/电量、活跃网卡信息与基础连通性检测 |
| `pc_kill_process` | `readOnlyHint: false, destructiveHint: true` | **轻确认卡** | 必须同时匹配 `pid` 与 `processName` 才结束进程；内置受保护系统进程黑名单（`System`, `csrss`, `lsass`, `wininit`, `svchost`, `explorer`, `life-strategy-library` 等）硬拒绝 |
| `pc_clean_temp` | `readOnlyHint: false, destructiveHint: true` | **轻确认卡** | 仅清理当前用户 `%TEMP%` 下修改时间超过 24 小时且未占用的文件，跳过锁定项，返回释放体积与计数 |
| `pc_power_action` | `readOnlyHint: false, destructiveHint: true` | **轻确认卡** | 仅支持白名单动作：`lock`（锁屏）、`sleep`（睡眠）、`shutdown_schedule`（定时关机，5~480 分钟）、`shutdown_cancel`（取消定时关机） |
| `pc_open_target` | `readOnlyHint: false, destructiveHint: false` | **轻确认卡** | 打开指定已存在本地目录或 `https://` 网址；严禁直接启动可执行脚本/程序（`.exe`/`.bat`/`.cmd`/`.ps1`） |

### 2. B 站吃灰收藏夹榨干 MCP（`mcp-servers/bilibili-fav-mcp.mjs`）
> 全部为纯只读工具（`readOnlyHint: true`），通过系统凭据注入可选的 `BILI_SESSDATA`（无 `SESSDATA` 时仍可读取公开收藏夹元信息，拉字幕时诚实提示缺少凭据）。

| 工具名 | 参数与能力 |
| --- | --- |
| `bili_list_folders` | 读取默认 `BILI_UID`（环境变量）或指定 `mid` 的收藏夹列表（ID、标题、视频数量、公开状态） |
| `bili_list_fav_items` | 按 `mediaId` 分页列出视频，支持 `keyword` 过滤与 `sort`（`newest` / `oldest_dusty`），返回 `bvid`、标题、UP 主、时长、简介、收藏时间 |
| `bili_pick_dusty_videos` | 从指定（或默认）收藏夹抽取 `count`（默认 3，上限 5）个收藏超过 `minDays`（默认 30 天）的吃灰视频，附基础元数据供浅羽筛选“看 vs 存笔记 vs 移出” |
| `bili_get_video_digest` | 拉取单个 `bvid` 的详细简介、分 P 标题与标签；若配置了 `BILI_SESSDATA` 且视频存在官方/AI 字幕，拉取并去时间轴拼接纯文本（截断至 6000 字）返回给浅羽做精华提炼 |

---

## 四、W14-Batch 3：手机端轻量协同（复用 `sync-server` VPS）

### 1. 核心架构：零 App 维护、电脑开关机无感解耦
复用现有公网 `sync-server`（Node 24 + `node:sqlite` + `blobs` + Caddy HTTPS），无需重造 Android App，不碰原有 `/v1/sync`、`/v3/sync` 同步表：

```mermaid
flowchart LR
  Phone["手机 PWA / MacroDroid"] -->|"1. 随手投递 (图+文 / 消费)"| VPS["sync-server VPS (HTTPS)"]
  Phone -->|"2. 随时查快照 / 轻量问浅羽"| VPS
  Desktop["桌面端浅羽 (Windows)"] -->|"开机静默推送只读快照 (<64KiB)"| VPS
  VPS -->|"开机静默拉取 pending 收件箱"| Desktop
  Desktop -->|"浅羽整理 → 一键轻确认卡入库"| DB["本地 mind-garden.db"]
```

### 2. `sync-server` 增量改造（`sync-server/src/mobile-inbox.mjs` + `mobile-chat.mjs`）
- **新增 3 张独立表**（`database.mjs` 幂等建表）：
  1. `mobile_inbox_items`：`id`, `user_id`, `client_id`（幂等键，同用户唯一）, `kind`（`meal` | `expense` | `note` | `link`）, `text`, `meta_json`, `blob_sha256`（可选，复用现有 `blobs` 落盘，单图 ≤ 8 MiB）, `source`（`pwa` | `macrodroid` | `shortcut`）, `status`（`pending` | `ingested` | `archived`）, `desktop_ref`, `created_at`, `ingested_at`。
  2. `inbox_tokens`：`id`, `user_id`, `label`, `token_hash`（SHA-256 哈希，仅创建时明文返回一次）, `created_at`, `last_used_at`, `revoked_at`。**严格最小权限**：仅允许 `POST /v4/inbox/items` 写入，不能读任何数据或调用聊天接口。
  3. `mobile_snapshots`：`user_id PRIMARY KEY`, `payload_json`（≤ 64 KiB，含精简个人档案摘要、推进中项目与断点、今日顺手待办、近 20 条笔记标题）, `updated_at`。
- **新增 API 路由**：
  - `POST /v4/inbox/items`：鉴权支持 Bearer JWT 或 `X-Inbox-Token`；支持 JSON（含可选 `imageBase64` + `imageMimeType`），自动计算 SHA-256 存入 `blobs`；命中重复 `clientId` 直接返回既有记录实现幂等。
  - `GET /v4/inbox/items?status=pending&limit=50`（Bearer JWT）：拉取收件箱列表；图片通过既有 `GET /v3/blobs/:sha256` 读取。
  - `POST /v4/inbox/items/:id/ack`（Bearer JWT）：标记 `ingested` 或 `archived` 并记录 `desktopRef`。
  - `GET / POST / DELETE /v4/inbox/tokens`（Bearer JWT）：管理 MacroDroid / 快捷指令投递口令。
  - `GET / PUT /v4/mobile/snapshot`（Bearer JWT）：桌面端上传 / 手机端读取随身只读快照。
  - `POST /v4/mobile/chat`（Bearer JWT + 独立限流，如每 15 分钟 30 次）：读取 `mobile_snapshots` 作为只读上下文，调用 `.env` 中可选配置的轻量模型（`MOBILE_LLM_BASE_URL`、`MOBILE_LLM_API_KEY`、`MOBILE_LLM_MODEL`，默认 DeepSeek `deepseek-flash` 无 thinking）以 SSE 流式返回回复；若 `.env` 未配置 `MOBILE_LLM_API_KEY`，明确返回 `503` 提示“当前仅启用收件箱与随身快照模式”，不影响采集和查看。

### 3. 轻量移动端 PWA（`sync-server/public/mobile/`）
- 由 `sync-server` 同域直出 `/mobile/`（`index.html`、`app.mjs`、`style.css`、`manifest.json`），零构建链、风格 A 暖象牙极简视觉，手机浏览器可「添加到主屏幕」。
- 登录复用 `sync-server` 现有 `/v1/auth/login` + `/v3/auth/refresh`（仅存内存/本地刷新令牌，支持退出登录）。
- 3 个极简底部 Tab：
  1. **随手投递（默认）**：4 枚分类胶囊（餐食 / 记一笔 / 随记 / 链接）+ 拍照/选图（前端 Canvas 压缩至长边 ≤ 1280px JPEG 防流量浪费）+ 文本框 + 一键投递 + 下方近期投递状态列表。
  2. **问浅羽**：轻量流式对话（基于桌面推送的随身快照回答），单条回复可一键「转投桌面收件箱」。
  3. **随身看**：离线优先（`localStorage` 缓存最近一次快照）速查推进中项目断点与今日顺手待办。

### 4. 桌面端收件箱对接与 MacroDroid 模板
- **后端**：新建 `sites-app/src-tauri/src/asaba_mobile_inbox.rs`，复用现有 `sync-server` 地址与登录态，提供 5 个命令：
  - `asaba_mobile_inbox_status` / `asaba_mobile_inbox_pull`（拉取 `pending` 条目并下载关联图片至本机缓存目录）
  - `asaba_mobile_inbox_ack`（标记已入库/归档）
  - `asaba_mobile_snapshot_push`（从本地 `profile.md` + SQLite 提取精简只读快照推送至 VPS）
  - `asaba_mobile_token_manage`（列出/新建/吊销投递口令）
- **前端**：
  - 「快捷入口与工具」新增懒加载卡片 `AsabaMobileBridgeCard.tsx`：启用开关、推送快照、生成 MacroDroid 投递口令与一键复制 JSON/HTTP 模板；
  - 对话中枢顶部（或「今日速览」区域）仅在 `pendingCount > 0` 时显示柔和胶囊 `手机收件箱 · N 条待整理`，点击展开列表：支持单条「直接存笔记 / 归档」，或一键「打包交给浅羽整理」（开启对话并附上收件箱文本/图片，让浅羽生成对应的笔记/餐食/账单轻确认卡）。
- **MacroDroid 无感消费采集模板**（随设置卡片提供一键复制说明）：
  - 触发器：收到通知（微信 / 支付宝，文本包含 `支付成功` / `已付款` / `消费`）
  - 动作：`HTTP POST https://<DOMAIN>/v4/inbox/items`，Header `X-Inbox-Token: <token>`，Body：
    ```json
    {
      "clientId": "md-{notification_time}",
      "kind": "expense",
      "source": "macrodroid",
      "text": "{not_title} {not_text}",
      "meta": { "app": "{not_app_name}" }
    }
    ```

---

## 五、防漂移与安全检查清单（终审标准）

1. **禁止巨石文件膨胀**：`asaba_agent.rs`、`asaba_tools.rs`、`AsabaShell.tsx` 仅允许极薄的胶水挂载；所有 MCP 与手机收件箱核心逻辑分别落在独立子模块与懒加载组件中。
2. **禁止越权静默执行**：未明确标注并受信任的只读 MCP 工具，一律不得绕过 `ActionCard::McpToolCall`；`pc_kill_process` / `pc_clean_temp` / `pc_power_action` 必须经用户点击确认卡片后才真正执行。
3. **凭据零明文落盘**：`BILI_SESSDATA`、MCP 远程密钥走 Windows `keyring`；`inbox_tokens` 服务端只存哈希，且严格限制为只写投递权限。
4. **前缀缓存与数据兼容**：无启用 MCP 时工具列表零变化；`mind-garden.db` 与 `sync-server` 既有同步表零破坏性变更。
