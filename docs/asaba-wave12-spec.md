# 浅羽 Wave 12 · 零歧义工程施工单（Batch 1 ~ Batch 3）

> **角色分工**：本规格书由总设计师（Antigravity）查透全链路后定稿，供 Codex **按批次顺序**确定性施工（**每次只执行一个 Batch，完成验证并回报后再做下一批**）。
> **通用红线**：
> - 严禁新增场景硬编码 Worker 或 OA 审批表单；坚持「读与查全自动，写与改一键轻确认」。
> - 严禁破坏 `mind-garden.db` 既有表结构与历史数据兼容；新字段/新格式必须 100% 向后兼容旧 JSON/旧库。
> - 严禁把新大块 UI 堆进 `AsabaShell.tsx`、`CompanionRoot.tsx`、`DesktopWorkbench.tsx`；独立模块拆分新文件。
> - 若发现代码现状与本施工单前提不符，**直接停手回报差异**，不要发散盲试。

---

## Batch 1 · 主台信息流急救与自动标题（AI 热点 406 + 今日速览自动刷新 + 首轮对话自动提炼标题）

### 1.1 修复 AI 热点 `aihot.news` HTTP 406 Not Acceptable
- **目标文件**：`sites-app/src-tauri/src/dashboard.rs`
- **精确改动**：
  1. 在 `request_json`（约 L835）中显式为所有 JSON 请求添加请求头 `reqwest::header::ACCEPT` 值为 `"application/json"`（也可统一设在 `client()` 的 `default_headers` 中，但要确保不会影响 `nominatim` / `open-meteo` / `60s-static`；三者均为 JSON 接口，统一加 `Accept: application/json` 兼容且最干净）。
  2. 检查 `fetch_ai_brief`（约 L726）：保持现有 `items`、`hot-topics`、`dailies/latest` 解析逻辑不变；确认 `dashboard.rs` 现有单测继续通过。
  3. 新增 1 个精简单测（`dashboard.rs` tests 内），使用本地 mock server 断言当服务端校验 `Accept` 头包含 `application/json`（否则返回 406）时，`fetch_ai_brief` 能正常返回 200 并解析成功。

### 1.2 「今日静默速览」改名为「今日速览」+ 后台过期自动刷新
- **目标文件**：
  - `sites-app/desktop/v2/AsabaConversationHub.tsx`
  - `sites-app/desktop/v2/AsabaShell.tsx`
  - （如需小模块抽离，可新建 `sites-app/desktop/v2/useAsabaAmbientRefresh.ts` 避免 `AsabaShell.tsx` 膨胀）
- **精确改动**：
  1. **文案与展示**（`AsabaConversationHub.tsx` 约 L115-L134）：
     - 将 `<span className="asaba-v2-pill">今日静默速览</span>` 改为 `今日速览`。
     - 卡片右侧元信息区展示轻量更新时间（例如 `更新于 HH:mm` 或 `待刷新`）并附一个极简手动刷新按钮（`size="small" variant="ghost"`，文字 `刷新`，刷新中显示 `刷新中…` 且禁用），点击强制刷新天气与 AI 资讯。
  2. **后台自动刷新逻辑**（复用 `sites-app/desktop/integrationApi.ts` 的 `desktopApi.dashboard.weather` / `desktopApi.dashboard.aiBrief` 与 `dashboardRepository.getCache / saveCache / touchCache`）：
     - 在主台首次加载及切回对话主页时，先立刻读取本地缓存渲染 `ambient`（保证零白屏阻塞），随后在 Tauri 环境下静默检查缓存新鲜度：
       - **天气**：若 `prefs.modules.weather && prefs.location` 且缓存不存在或已超过 `expiresAt`（或距离 `fetchedAt` 超过 45 分钟），后台调用 `desktopApi.dashboard.weather(prefs.location, cached?.etag ?? "")`；若返回 `notModified` 则 `touchCache`，有新 `value` 则 `saveCache` 并重新刷新 `ambient`。
       - **AI 资讯**：若 `prefs.modules.aiHot` 且缓存不存在、存在 `warnings`、`attribution.url !== "https://aihot.news"` 或已过期（超过 30 分钟），后台调用 `desktopApi.dashboard.aiBrief(...)` 并 `touchCache` / `saveCache` 后更新 `ambient`。
     - 使用并发锁（`ref`）防止重复并发请求；**静默刷新失败时不弹红框报错**，保留旧缓存并在手动刷新时才通过 `setNotice` 轻提示失败原因。
     - 将最新的 `updatedAt`（取天气/AI 缓存较新的 `fetchedAt`）传给 `AsabaConversationHub` 的 `ambient` 属性展示。

### 1.3 左栏历史对话自动总结提炼标题
- **目标文件**：
  - `sites-app/src-tauri/src/asaba_agent.rs`
  - `sites-app/src-tauri/src/asaba_agent/sessions.rs`
  - （可新建精简子模块 `sites-app/src-tauri/src/asaba_agent/title.rs` 承载标题提炼提示词与解析，不膨胀 `asaba_agent.rs`）
  - `sites-app/desktop/v2/useAsabaAgent.ts`（确认 `asaba-agent-event` 收到标题更新或 `done` 后刷新会话列表）
- **精确改动**：
  1. **触发条件**（`asaba_agent.rs` 约 L773，`Ok(run) if run.status == RunStatus::Completed`）：
     - 检查该 `session_id` 在 `sessions.json` 中是否满足：**`meta.title` 为 `None`（未被用户手动改名，也未由续聊命名）** 且该会话已完成轮数 `== 1`（首轮刚完成）。
     - 若满足，在 `tokio::spawn` 中异步发起一次轻量标题生成任务，**绝不阻塞主对话 `Done` 事件**。
  2. **轻量总结请求**：
     - 复用当前已配置的 Provider（DeepSeek 官方或 OpenAI-Compatible），**关闭深度思考/thinking**（参考 `asaba_note_taxonomy.rs` 或 `handoff.rs` 的非 thinking 调用方式），设置低 `max_tokens`（如 `32`）、`temperature: 0.2`。
     - 仅传入首轮用户输入的截断摘要（最多 300 字符）+ 首轮浅羽回复的截断摘要（最多 300 字符）。
     - System Prompt 要求：只输出一个 **6~14 字的中文主题短标题**，概括核心问题或主题，不要引号、书名号、句号、序号或“关于”前缀。
     - 清洗返回值：去掉首尾空白与常见引号/标点，用 `compact(&raw, 24)` 截断；若清洗后为空或请求失败，静默放弃（保留原回退逻辑）。
  3. **防覆盖写回与前端同步**：
     - 写回 `meta.title` 前再次加锁检查 `store.meta.get(&session_id)`：若期间用户已经手动重命名（`meta.title.is_some()`）或删除了该会话（该 `session_id` 已无 runs），则**放弃写入**。
     - 写入成功后，向前端广播一个轻量事件（如在 `AgentEvent` 新增 `SessionTitleUpdated { session_id: String, title: String }`，或在前端 `useAsabaAgent.ts` 收到该事件时直接就地更新 `sessions` 中对应条目的 `title`）。
  4. **单测**：补充 1 个针对标题清洗与“不覆盖用户手动标题”逻辑的精简 Rust 单测。

### 1.4 禁止触碰范围 & 验证档位（Batch 1）
- **禁止触碰**：`mind-garden.db` 表结构、项目模块、桌宠 `CompanionRoot.tsx`、`DesktopWorkbench.tsx`。
- **验证档位（二档）**：
  - 前端：`npm run check`
  - 后端：定向 `cargo test` 仅跑本次新增与直接关联的测试（`dashboard::tests` 中 AI 热点测试 + `asaba_agent` 标题测试），不跑全量 `cargo test`，不跑 `npm run desktop:build`。

---

## Batch 2 · 已有项目对话修改 + 会话/项目多文件夹挂载

### 2.1 `propose_project_change` 新增 `update_project` 模式（对话直接修改已有项目）
- **目标文件**：
  - 后端：`sites-app/src-tauri/src/asaba_tools.rs`、`sites-app/src-tauri/src/asaba_tools/project_workspaces.rs`、`sites-app/src-tauri/src/asaba_agent.rs`（System Prompt 说明）
  - 数据层：`sites-app/app/data/sqlite-project-workspace.ts`、`sites-app/app/data/sqlite-project-repository.ts`
  - 前端：`sites-app/desktop/asabaAgentApi.ts`、`sites-app/desktop/v2/useAsabaAgent.ts`、`sites-app/desktop/v2/AsabaActionCardView.tsx`、`sites-app/app/asaba-agent-types.ts`
- **精确改动**：
  1. **Schema 与枚举扩展**：
     - `ProjectChange` 新增变体 `UpdateProject { project_id: String, project_title: Option<String>, outcome: Option<String>, workspace_kind: Option<WorkspaceKind>, add_milestones: Vec<String> }`（所有可选字段均用 `#[serde(default, skip_serializing_if = "Option::is_none" / "Vec::is_empty")]`，确保历史 `sessions.json` 反序列化 100% 兼容）。
     - `propose_project_change` 的 `mode` 枚举增加 `"update_project"`，要求至少提供 `projectId` 以及 `projectTitle`、`outcome`、`workspaceKind`、`milestones`（映射为 `add_milestones`）中的至少一项；当 `workspaceKind == Some(WorkspaceKind::Maintenance)` 时忽略/拒绝 `add_milestones`（与 `new_project` 一致）；沿用 `expectedProjectUpdatedAt` 乐观锁校验（`status != 'completed'`）。
     - System Prompt 补充说明：当用户要求修改已有项目的名称、目标、形态或追加阶段里程碑时，先 `query_projects` 核对现状，再调用 `propose_project_change(mode="update_project")` 生成一键轻确认卡。
  2. **项目 Repository 单事务确认写入（明确接口与日志口径）**：
     - 在 `sites-app/app/data/sqlite-project-workspace.ts` 新增同级函数 `applyProjectUpdateProposal(database, change, expectedUpdatedAt, now, receipt)`，并在 `SqliteProjectRepository`（`sqlite-project-repository.ts`）暴露对应方法 `applyProjectUpdateProposal(...)`（同步更新 `asabaAgentApi.ts` 与 `useAsabaAgent.ts` 的 `projects` 依赖类型），在**单个 `executeSqliteWriteWithReceipt(database, statements, { type: "project", id: projectId }, receipt, nextUpdatedAt)` 事务**中完成：
       1. 乐观锁校验：`projects` 中存在 `id=? AND updated_at=? AND is_draft=0 AND status!='completed'`；
       2. 若传了 `projectTitle`：沿用 `updateWorkspaceFields` 相同的旧笔记 `articles.project` 防断链更新 SQL；
       3. 若传了 `outcome`：沿用现有日志口径写入 `project_logs` 的 **`goal_revision`**（`json_object('before', outcome, 'after', ?)`，仅在 `outcome != ?` 时写入）；
       4. `UPDATE projects` 用 `coalesce(?, col)` 更新 `title`、`outcome`、`workspace_kind` 及 `updated_at = nextUpdatedAt`（若本次追加了里程碑且原 `planning_mode = 'direct'`，同步更新 `planning_mode = 'staged'`）；
       5. 若传了非空 `addMilestones`（且更新后的 `workspace_kind != 'maintenance'`）：逐条 `INSERT INTO project_milestones` 追加（ID 用确定性格式 `ms-asaba-${receipt.actionId}-${idx}`，不删除/不覆盖旧里程碑；`sort_order` 在现有最大 `sort_order` 基础上每次 `+10`；若当前项目尚无 `status='current'` 里程碑则首条设为 `'current'` 其余 `'planned'`，否则全设为 `'planned'`），并写一条 `project_logs`（`kind = 'plan_revision'`，body 为 `新增阶段：${titles.join("、")}`，ID `log-asaba-ms-${receipt.actionId}`）。
     - `AsabaActionCardView.tsx` 对 `mode === "update_project"` 展示清晰的“修改项目建议”轻确认卡，支持行内微调标题/目标后一键确认。

### 2.2 会话级与项目级多文件夹挂载（上限 5 个，100% 向后兼容）
- **目标文件**：
  - 后端：`sites-app/src-tauri/src/asaba_agent/sessions.rs`、`sites-app/src-tauri/src/asaba_agent.rs`、`sites-app/src-tauri/src/companion_worker.rs`、`sites-app/src-tauri/src/asaba_tools/folder_explore.rs`、`sites-app/src-tauri/src/asaba_tools/project_docs.rs`、`sites-app/src-tauri/src/asaba_tools.rs`、`sites-app/src-tauri/src/lib.rs`
  - 前端：`sites-app/desktop/asabaAgentApi.ts`、`sites-app/desktop/companionApi.ts`、`sites-app/desktop/v2/useAsabaComposerMedia.ts`、`sites-app/desktop/v2/AsabaComposer.tsx`、`sites-app/desktop/v2/AsabaProjectPanel.tsx`、`sites-app/desktop/v2/AsabaProjectDocsSection.tsx`、`sites-app/app/asaba-agent-types.ts`
- **精确改动**：
  1. **存储向后兼容（严禁丢旧数据）**：
     - **会话级**（`sessions.rs` `SessionMeta`）：保留旧 `workspace_folder: Option<String>` 兼容反序列化（自定义反序列化或在读取时合并迁移），统一升级为 `workspace_folders: Vec<String>`（去重、规范化路径、上限 **5 个**）。前端 `AgentSessionSummary` 同时透出 `workspaceFolders: string[]`（可保留 `workspaceFolder?: string` 为首项以防旧调用点断裂）。
     - **项目级**（`companion_worker.rs`）：原 `repositories: HashMap<String, String>` 支持**同时反序列化单字符串或字符串数组**（`OneOrMany` serde 辅助类型），内存与新写入统一按 `HashMap<String, Vec<String>>`（上限 **5 个**）管理。
     - 新增/升级命令：
       - 会话：`asaba_agent_set_workspace_folders(session_id, workspace_folders: Vec<String>)`（保留原命令作为兼容封装或直接切换前端唯一调用点）；
       - 项目：`asaba_bind_repositories(project_id, repositories: Vec<String>)`（同时保留 `asaba_bind_repository` 兼容）。
       - `new_project` 的 `bindMountedFolder: true` 在确认立项时，自动将当前会话已挂载的**全部**目录绑定到新建项目。
  2. **目录探索工具与挂载文档多目录适配**：
     - `folder_explore.rs` 的 `ExploreInput` 增加可选参数 `folder: Option<String>`（支持传目录名如 `"frontend"`、完整路径或 1-based 序号如 `"1"`）。
     - 当目标（会话或项目）只绑定了 1 个目录时，省略 `folder` 直接命中该目录（与现有一致）。
     - 当绑定了多个目录且省略 `folder` 时：
       - `list_folder_tree` 返回所有已挂载目录的编号、目录名、路径及 1 层顶层骨架，提示模型可用 `folder` 参数深入指定目录；
       - `search_folder_content` 可跨所有已挂载目录聚合检索（结果路径带上 `[目录名]/相对路径`）；
       - `read_folder_file` 若路径前缀带 `目录名/` 则自动定位对应目录，否则返回清晰提示要求指明 `folder`。
     - `project_docs.rs`（项目 `.md` 文档直挂）与 `sites-app/app/data/project-mounted-docs.ts` 的多目录稳定标识协议：
       - **稳定 `rootKey`**：在 Rust 侧为每个已绑定目录的规范化路径计算稳定 8 位小写十六进制哈希（FNV-1a 32-bit，对路径统一转 `/` 且 Windows 下转小写后哈希），作为目录唯一标识 `rootKey`（不随列表增删漂移）。
       - **持久化引用格式（零冒号、兼容现有正则）**：
         - 单目录项目：继续返回并存储原纯相对路径（如 `docs/plan.md`），与旧数据 100% 一致；
         - 多目录项目：`asaba_list_project_markdown_files` 返回的 `path` 统一采用 `@<8位小写hex>/<relative/path.md>`（如 `@a1b2c3d4/docs/plan.md`），不含 `:`、不以 `/` 开头、不含 `..`，天然通过 `project-mounted-docs.ts` 现有 `normalizeMountedDocs` 的 `/[:\p{Cc}]/u` 校验；`MarkdownFile` / `MountedDocStatus` 可附带可选 `folderName` 供 UI 展示所属目录标签。
       - **严格防串目录与移除保护**：
         - `project_docs.rs` 解析 `path` 时，若首段匹配 `@[0-9a-f]{8}`，则**仅**在 `rootKey` 精确相等的已绑定目录中解析剩余相对路径；若该目录已被移除（无匹配 `rootKey`），`mounted_docs_status` 返回 `exists: false`，读取返回明确错误“对应项目文件夹已移除”，**严禁回退指向其他目录的同名文件**。
         - 若不以 `@[0-9a-f]{8}/` 开头（历史单目录旧记录），在绑定目录列表的首个目录中解析；若项目移除全部目录则全部不可读（与现有一致）。
       - 在 `project-mounted-docs.ts` 补充单测断言 `@a1b2c3d4/docs/plan.md` 被保留且含 `:` / `..` 的非法路径仍被过滤。
     - `dispatch_cli_worker`：若项目绑定多个目录，优先使用工具参数中模型指定的 `repository`（须属于该项目已绑定目录之一）；若未指定且仅有 1 个绑定目录则自动选用，若绑定了多个且未指定则提示模型明确指定目标仓库目录。
  3. **前端交互**：
     - **对话输入栏**（`AsabaComposer.tsx` + `useAsabaComposerMedia.ts`）：支持通过 `+ → 挂载只读文件夹` 或拖拽文件夹连续挂载最多 5 个目录，输入框上方并排展示多个目录胶囊，每个胶囊可单独点击 `×` 卸载。
     - **项目详情页**（`AsabaProjectPanel.tsx`）：将单一路径展示改为紧凑目录列表，支持 `+ 添加文件夹` 与逐个 `移除`（上限 5 个）。

### 2.3 禁止触碰范围 & 验证档位（Batch 2）
- **禁止触碰**：`CompanionRoot.tsx`、`dashboard.rs`、`DesktopWorkbench.tsx`、`mind-garden.db` 既有表结构（不删改表列）。
- **验证档位（二档）**：
  - 前端：`npm run check`
  - 后端：定向 `cargo test` 仅跑 `asaba_tools`（`update_project` 与多目录 `folder_explore`）及 `companion_worker`（单/多目录向后兼容反序列化）测试，不跑全量套件与 `desktop:build`。

---

## Batch 3 · 桌宠浅羽重定位：「单层轻工作台」（投入计时 + 窗口动态/待办 + 快问即走）

### 3.1 设计与安全红线（必守）
- 平时收起态**零按钮墙**（仅在专注计时进行中时，在桌宠旁展示极简计时小角标，如 `24:15`）。
- 点开后永远只有**一张单层风格 A 紧凑卡片**（宽约 `320px~340px`），**严禁做多 Tab、多页面切换、项目管理表单或笔记列表**；复杂需求统一走右上角 `大屏 ↗`。
- **最小权限与零跨窗口乒乓**：**严禁**修改 `capabilities/companion.json` 给桌宠开放通用 SQLite 插件权限，也严禁通过跨窗口事件乒乓读主窗口数据。桌宠统一通过 Rust 侧**4 个限定用途的 Tauri Commands**（新建独立模块 `sites-app/src-tauri/src/companion_hub.rs`，不膨胀 `companion.rs`）访问共享桌面 SQLite 连接池与 `asaba.rs` 现有窗口时间轴。
- **禁止继续膨胀 `CompanionRoot.tsx`**：将新面板内容拆分为独立子组件放在 `sites-app/desktop/companion/`（例如 `CompanionQuickHub.tsx`、`CompanionFocusBar.tsx`、`CompanionActivityCard.tsx`）以及轻量调用封装 `sites-app/desktop/companion/companionHubApi.ts`。

### 3.2 Rust 后端专用接口（`sites-app/src-tauri/src/companion_hub.rs`，注册到 `lib.rs`）
所有命令均严格校验 `window.label()` 仅允许 `"companion"` 或 `"main"`：
1. `companion_hub_snapshot(app, window)`：
   - **数据库只读部分**（访问共享 SQLite 连接池，表不存在时安全降级为空）：
     - `activeProjects`: 活跃项目精简列表（`id`, `title`, `workspaceKind`，按 `updated_at DESC` 排，上限 20）；
     - `activeFocus`: 当前进行中的 `focus_sessions`（`ended_at IS NULL` 最新一条：`id`, `projectId`, `taskId`, `label`, `startedAt`）；
     - `quickTasks`: 最多 2 条活跃项目（`is_draft=0 AND status='active'`）下未完成行动（`deleted_at IS NULL AND status IN ('next','later')`，优先 `status='next'`、再按 `sort_order ASC`），返回 `id`, `projectId`, `projectTitle`, `title`, `status`。
   - **窗口动态只读摘要**：直接复用 `asaba::window_timeline(&app)`（不修改主窗口专属的 `asaba_window_timeline` / `asaba_set_window_timeline` 权限限制），提取精简 `activitySummary`（`enabled: bool`、今日停留最长的非本应用名称与分钟数、最近一条窗口标题）。
2. `companion_hub_start_focus(app, window, project_id: Option<String>, label: Option<String>)`：
   - 若 `focus_sessions` 表不存在则先按现有同构表结构创建（`id, task_id, project_id, label, started_at, ended_at, duration_seconds`）；
   - 若已存在 `ended_at IS NULL` 的未结束会话则返回明确提示；
   - 若传入 `project_id`，校验对应项目存在且未完成非草稿，默认用该项目标题作 `label`（未传项目时默认 `"自由专注"`）；插入后返回新会话（现有 `focus_reminders.rs` 会自动感知并按 45 分钟周期提醒）。
3. `companion_hub_stop_focus(app, window, session_id: String)`：
   - 结束指定 `ended_at IS NULL` 的会话，写入 `ended_at` 与 `duration_seconds`（非负整数秒），返回更新后的时长与记录。
4. `companion_hub_complete_task(app, window, task_id: String)`：
   - 在单事务中将 `project_tasks` 中指定未完成待办更新为 `status='done', completed_at=now, updated_at=now`，若关联了 `project_id` 同步更新 `projects.updated_at=now`（兼容无 `completed_at` 列的旧库检查）。

### 3.3 前端三个核心功能区规格
1. **顶部「投入计时条」（`CompanionFocusBar.tsx`）**
   - 调用 `companion_hub_snapshot` / `companion_hub_start_focus` / `companion_hub_stop_focus`。
   - 未计时态：一行紧凑控件——活跃项目下拉选择器（默认「自由专注」+ `activeProjects`）+ `开始投入` 主按钮。
   - 计时中态：实时每秒跳动展示当前项目/标签名 + 已计时 `MM:SS` + `结束记录` 按钮；结束时轻提示本次投入时长。
   - 收起桌宠后，若仍在计时中，在桌宠旁展示一枚极简暖色小胶囊（如 `⏱ 24:15`）。
2. **中部「此刻动态 / 顺手待办」（`CompanionActivityCard.tsx`，单块紧凑区）**
   - **窗口动态发现**：当 `activitySummary.enabled` 且存在非本应用停留记录时，展示 1 行简洁发现（如 `今日在 Code 停留 32 分钟`），附轻按钮 `同步断点`（点击自动向浅羽发一句简短的同步断点指令）。
   - **顺手待办**：展示 `quickTasks`（最多 2 条），支持**一键勾选完成**（调用 `companion_hub_complete_task` 并立即刷新快照）。
3. **底部「快问即走」指令栏**
   - 保留现有文字输入框 + 语音听写按钮 + 发送/停止按钮，**默认不展示历史对话流**（空闲时只留计时条 + 动态/待办 + 输入栏）。
   - 仅当用户在桌宠里发起提问（或存在本次桌宠刚生成的未清空答复）时，在输入栏上方临时展开单轮精简答复区（复用 `AiMarkdown` + `AsabaActionCardView compact`）。
   - 答复区底部提供 **`收起清空`**（清空当前临时答复回到干净工作台）与 **`转大屏继续 ↗`**（唤起主窗口）。

### 3.4 禁止触碰范围 & 验证档位（Batch 3）
- **禁止触碰**：`capabilities/companion.json`（不开放 SQL 插件权限）、`companion_stage.rs` 的 Windows 固定透明画布机制（严禁运行时 `set_size` 重入）、`AsabaShell.tsx` 主台布局、`dashboard.rs`。
- **验证档位（二档）**：
  - 前端：`npm run check`
  - 后端：为 `companion_hub.rs` 补 1~2 个精简单测（覆盖投入计时启停 + 待办勾选落库 + 重复开始计时拦截），跑定向 `cargo test companion_hub --locked`，不跑全量套件和 `desktop:build`。
