# Wave 9 · 项目人话立项与双形态补齐、项目目录文档直挂同步与笔记分区画廊规格

> 定位：面向 Codex 的可执行施工规格（由总设计师 Antigravity 制定，单批一次交付并验收）。
> 核心目标：
> 1. 解决「项目与行动」卡片大片留白、分组栏滚走、待办按钮竖排错位，以及 AI 无法立项「长期维护」项目、生成目标过细/断点深奥冗长、时间线原样复读断点的问题；
> 2. 打通「本地文件夹 `.md` 进度文档直挂项目详情（只读实时看最新版，**不污染全局笔记列表**）+ 修改时间感知 + 一键让浅羽读挂载文档同步人话断点」闭环；
> 3. 精简「笔记与资料」顶部筛选区（去平铺碎标签条、压成 2 行）、「全部」视图按 4 大类（+ 未归类）分区浏览（类似快捷入口）、固定卡片底栏结构彻底根治日期错位。
>
> 红线约束：
> 1. 严守**风格 A** 与 **4 主视图**，不新增侧栏主入口；
> 2. 坚持 **DeepSeek 原生 Tool Calling + 只读全自动 / 写入一键轻确认卡片**，**禁止场景硬编码**；
> 3. **模块化拆分不膨胀巨石单文件**：Rust 侧项目文档直挂与只读命令新拆独立子模块 `sites-app/src-tauri/src/asaba_tools/project_docs.rs`（复用 `folder_explore.rs` 安全原语），前端新拆 `AsabaProjectDocsSection.tsx` / `AsabaProjectDocReader.tsx` / `asabaProjectText.ts`，不继续堆大 `AsabaProjectPanel.tsx`、`AsabaProjectTimeline.tsx`、`AsabaShell.tsx`；
> 4. **严格本地只读安全边界与 SQLite 向后兼容**：目录文档仅允许读取当前项目已绑定文件夹内、经规范化与防逃逸校验的 `.md`/`.markdown` 普通文本，复用 `folder_explore` 的噪音目录与敏感凭据过滤；SQLite 新增列必须走 `ensureColumn` 默认值安全迁移，严禁破坏现有 `mind-garden.db` 与 `sessions.json` 历史数据兼容；目录文档绝不写入 `articles` 表。

---

## 一、W9-A：AI 长期维护立项补齐 + 人话目标/断点规范 + 项目页排版精修

### 1. AI 立项支持 `workspaceKind`（`goal` / `maintenance`）
- **Rust 侧（`asaba_tools.rs` + `asaba_tools/project_workspaces.rs`）**：
  1. 在 `asaba_tools.rs` 新增枚举：
     ```rust
     #[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
     #[serde(rename_all = "snake_case")]
     pub(crate) enum WorkspaceKind {
         #[default]
         Goal,
         Maintenance,
     }
     ```
  2. `ProjectChange::NewProject` 新增可选字段（兼容旧 `sessions.json`）：
     `#[serde(default, skip_serializing_if = "Option::is_none")] workspace_kind: Option<WorkspaceKind>`。
  3. `ProjectChange::normalized`：当 `workspace_kind == Some(WorkspaceKind::Maintenance)` 时，自动将 `milestones` 置空（避免长期维护项目混入终点阶段）。
  4. `ActionPlan::edited`：`NewProject` 分支的 `allowed` 字段列表新增 `"workspaceKind"`，允许用户在确认卡片上微调切换项目形态（切换为 `maintenance` 后由 `normalized` 自动清空 `milestones`）。
  5. `propose_project_change` 的工具 Schema（`asaba_tools.rs`）和 `PROJECT_PROPOSAL_DESCRIPTION`（`project_workspaces.rs`）显式暴露 `workspaceKind`（`enum: ["goal", "maintenance"]`），说明：
     - 长期运维、机器人/服务维护、无明确终点的持续迭代项目设 `workspaceKind = "maintenance"` 且不传 `milestones`；
     - 有明确交付物或阶段目标的项目设 `workspaceKind = "goal"`。
- **前端侧（`asaba-agent-types.ts` + `AsabaActionCardView.tsx` + `asabaAgentApi.ts`）**：
  1. `AsabaProjectChange` 的 `new_project` 分支与 `AsabaActionEdits` 的新建分支补充 `workspaceKind?: ProjectWorkspaceKind`；
  2. `AsabaActionCardView.tsx`：
     - 立项建议卡左上角胶囊明确标注形态：`立项建议 · 长期维护`（当 `workspaceKind === "maintenance"`）或 `立项建议 · 正在推进`；
     - 长期维护建议卡不展示「建议路线」块；
     - 点「微调内容」时新增「项目形态」`SelectMenu`（复用 `workspaceKindOptions`），修改后随 `edits.workspaceKind` 提交确认；
  3. `asabaAgentApi.ts`（`persistAsabaAction`）：
     - 创建 `Project` 时写入 `workspaceKind: operation.change.workspaceKind ?? "goal"`；
     - 当 `workspaceKind === "maintenance"` 时强制 `planningMode = "direct"` 且 `stages = []`。

### 2. 「目标 / 断点 / 下一步」人话写作规范与去噪
- **AI 指令与 Schema 约束（`asaba_agent.rs` `INSTRUCTIONS` + `project_workspaces.rs` `PROJECT_PROPOSAL_DESCRIPTION` + `asaba_tools.rs`）**：
  - **`outcome`（项目目标 / 运行简介）**：要求 **1~2 句人话（建议 30~80 字）**，只说明「最终做成什么结果」或「这个长期服务负责什么」，**禁止**写入每周工时、长条目细节、历史进展或「当前断点：…」；
  - **`checkpoint`（当前断点 / 最近巡检结论）**：要求 **2~3 句给“明天坐到电脑前的自己”看的白话（建议 40~120 字）**，只写清「上次停在哪」和「下次坐下来第一件事」；**禁止**堆砌 git commit hash、公式参数推导、多条支线全盘排期，**禁止**自带「当前断点：」/「最近巡检结论：」重复前缀；
  - **`actionTitle`（待办行动）**：必须是单次可着手的具体一步（如 15~90 分钟粒度），**不要**把跨越数周的支线/阶段写成单条行动（阶段归入 `milestones`）。
- **展示去前缀与时间线止血**：
  1. 新增轻量工具模块 `sites-app/desktop/v2/asabaProjectText.ts`，提供 `cleanCheckpointText(text: string): string`：去除开头的冗余前缀（`/^\s*(?:当前断点|最近巡检结论)\s*[：:]\s*/`）并修剪首尾空白；在 `AsabaProjectsView.tsx`、`AsabaProjectOverview.tsx`、`sqlite-project-workspace.ts` 复用；
  2. `sqlite-project-workspace.ts` 的 `updateWorkspaceCheckpoint` 写入 `project_logs` 时：先用 `cleanCheckpointText` 清洗，再取首行（或截断至 72 字符 + `…`）记作单行精炼摘要（不再把 120 字整段长断点 + 冗长下一步原样复读进时间线）。

### 3. 项目大厅与详情页排版精修（`AsabaProjectsView.tsx` + `asaba-projects.css` + `asaba-shell.css`）
1. **消除卡片留白与按钮悬空**：
   - `.asaba-v2-project-card` 设为 `display: flex; flex-direction: column; height: 100%;`，底部 `.asaba-v2-card-actions` 设为 `margin-top: auto;`；
   - 项目卡片上的目标文本 `.asaba-v2-project-card > .asaba-v2-card-summary` 强制 3 行省略（`-webkit-line-clamp: 3; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden;`）；
   - 项目卡片内的 `.asaba-v2-project-snippet`（当前断点/下一步）收紧为 2 行省略（`-webkit-line-clamp: 2;`）；
   - 卡片标题 `.asaba-v2-card-title` 支持点击直接进入项目详情（保留语义化按钮或清晰交互，不破坏底栏按钮操作）。
2. **分组切换条吸顶不滚走**：
   - 在 `AsabaProjectsView.tsx` 中将 `.asaba-v2-segment`（`正在推进 (N) | 长期维护 (N) | 已归档 (N)`）移到 `.asaba-v2-projects-scroll` 外部、紧贴页头 `.asaba-v2-page-head` 下方固定显示，滚动卡片列表时分组切换始终可见。
3. **修复项目详情「待办行动」按钮竖排错位**：
   - `.asaba-v2-detail-group .asaba-v2-task-row` 中左侧标题容器设 `min-width: 0; flex: 1; overflow-wrap: anywhere;`；
   - `.asaba-v2-detail-group .asaba-v2-task-row .asaba-v2-card-actions` 显式覆盖 `margin-top: 0; flex-shrink: 0; flex-wrap: nowrap; justify-content: flex-end;`，确保「完成 / 取消行动」始终横向紧贴右侧单行对齐，不被长标题压断。

---

## 二、W9-B：项目目录 `.md` 文档直挂（项目内隔离）+ 变更感知 + 一键同步断点

> 核心原则：磁盘上的本地 `.md` 原文件是单一事实来源（SSOT），**不复制到 `articles` 表、不污染「笔记与资料」全局列表**。项目只保存轻量相对路径列表，阅读时实时读取磁盘最新版，并支持按需让浅羽对比文档一键同步断点。

### 1. 数据层扩展（100% 兼容旧 SQLite 库）
- `sites-app/app/project-types.ts`：`Project` 新增可选字段 `mountedDocs?: string[]`。
- `sites-app/app/data/sqlite-project-repository.ts` & `sqlite-project-workspace.ts`：
  - `applyMigrationsAndSeed` 通过 `ensureColumn("projects", "mounted_docs_json", "TEXT NOT NULL DEFAULT '[]'")` 安全增量建列；
  - `rowToProject` 安全解析 `mounted_docs_json` 为归一化字符串数组（统一 `/` 分隔、去重、过滤空串/绝对路径/含 `..` 路径，上限 16 项）；
  - `WorkspaceFields` 新增 `mountedDocs?: string[]`，`updateWorkspaceFields` 支持按乐观锁安全保存 `mounted_docs_json`；
  - `asaba_tools/project_workspaces.rs` 在 `query_projects` 详情模式（`include_detail == true`）下，若 `projects` 表含 `mounted_docs_json` 列，额外在返回 JSON 中透出 `mountedDocs: string[]`（最多 16 项），让浅羽对话时一眼知道这个项目挂载了哪些核心进度文档。

### 2. Rust 原生只读命令（新拆 `sites-app/src-tauri/src/asaba_tools/project_docs.rs`）
- 将 `folder_explore.rs` 中的 `folder_target`、`relative`、`excluded_folder_entry`、`validate_workspace_root` 等安全原语以 `pub(crate)` 复用，**严禁另写一套弱校验路径逻辑**。
- 仅允许 `"main"` 窗口调用（复用 `crate::asaba_agent::allow_window` 或限制 `window.label() == "main"`），在 `lib.rs` 注册以下 3 个 Tauri Command（经 `spawn_blocking` 执行磁盘 IO，避免阻塞异步运行时）：
  1. **`asaba_project_list_markdown_files(project_id: String)`**：
     - 读取 `companion_worker::bound_repositories` 中该项目的绑定目录，经 `validate_workspace_root` 校验；
     - 递归扫描最多 4 层、预算 2000 项，跳过噪音目录与敏感文件，仅收集 `.md` / `.markdown` 普通文件，按 `modifiedAt` 降序（同时间按相对路径升序）最多返回 `120` 项；
     - 返回结构：`{ files: Array<{ path: string; name: string; modifiedAt: string | null; size: number }>, truncated: boolean }`。
  2. **`asaba_project_mounted_docs_status(project_id: String, paths: Vec<String>)`**：
     - 最多接收 `16` 个相对路径；逐个走 `folder_target` 校验（越界、敏感文件、非 `.md`/`.markdown` 或不存在时仅标记 `exists: false` 而不泄漏外部文件信息）；
     - 返回 `Array<{ path: string; name: string; exists: boolean; modifiedAt: string | null; size: number | null }>`。
  3. **`asaba_project_read_markdown_doc(project_id: String, relative_path: String)`**：
     - 经 `folder_target` 校验：必须在项目已绑定目录内、非敏感文件、扩展名为 `.md` 或 `.markdown`、单文件不超过 `1 MiB`、UTF-8 文本；
     - 返回 `{ path: string; name: string; modifiedAt: string | null; content: string }`。
- 前端在 `companionApi.ts`（或独立小模块 `sites-app/desktop/v2/asabaProjectDocsApi.ts`）封装以上 3 个调用。

### 3. 项目详情页交互（独立拆分 `AsabaProjectDocsSection.tsx` + `AsabaProjectDocReader.tsx`）
1. **右栏「目录文档」挂载与管理（置于 `AsabaProjectTimeline.tsx` 内「关联笔记」下方，或作为独立卡片紧跟在「关联笔记」下）**：
   - 仅当项目已绑定本地文件夹（`Boolean(folder)`）时显示「目录文档（来自已绑定文件夹）」卡片；
   - 卡片头带 `+ 挂载文档` 按钮：点击打开风格 A `<dialog>` 勾选框，实时拉取绑定目录下的 `.md` 列表（按最近修改倒序，支持输入文件名即时筛选），勾选/取消勾选后点击「保存挂载」持久化到 `mountedDocs`；
   - 已挂载列表每项展示：
     - 文档名（`title` 悬浮显示相对路径，如 `docs/进度记录.md`）；
     - 最近更新时间轻标签（如 `刚刚` / `2 小时前` / `11-26`，不存在时标 `未找到` 灰标）；
     - 点击文档条目直接打开项目内全宽只读阅读视图；右侧提供 `×` 按钮一键取消挂载（不删磁盘文件）。
   - 更换或解除本地文件夹时：若当前项目仍有 `mountedDocs`，解除绑定后自动清空或提示已随目录解绑隐藏；更换文件夹后不存在的路径标 `未找到` 并允许一键移除。
2. **项目内全宽 Markdown 阅读视图（`AsabaProjectDocReader.tsx`）**：
   - 点开挂载的 `.md` 文档时，在项目详情区域切换为全宽只读阅读页（左上角 `← 返回项目详情`）；
   - 顶栏展示文档名、相对路径副标题、最后修改时间、以及 `↻ 刷新内容` 按钮（一键重新读磁盘最新内容，Codex 刚改完即可秒看）；
   - 正文复用懒加载 `MarkdownDocument` 渲染，复用风格 A `.asaba-note-document` 舒适阅读排版（只读不写回磁盘，零冲突）。
3. **变更感知 + 一键同步断点闭环**：
   - 比较每份已挂载且存在的 `.md` 的 `modifiedAt` 与项目断点基准时间（`lastCheckpointSyncAt`：优先取最近一条断点更新日志时间，无断点日志时回退到 `project.updatedAt`）；
   - 若存在任意挂载文档的 `modifiedAt` 严格晚于该基准时间：在项目详情的「当前断点」下方（或「目录文档」卡片顶部）显示一条克制的浅冰蓝提示条：
     `📄 「<最新变动的文档名>」有更新` + `[同步进度到断点]` 按钮；
   - 只要项目挂载了至少 1 份存在的目录文档，也在「目录文档」卡片底栏提供低打扰按钮 `让浅羽读挂载文档同步进度`；
   - 点击上述按钮后，调用该项目专属会话 `onChat(prompt)`，自动发出一句精准指令（见 `asabaProjectList.ts` 新增辅助函数 `projectDocSyncPrompt`）：明确列出已挂载的相对路径清单（标注哪些刚更新），要求浅羽优先调用 `read_folder_file` 读取这些文档，对比项目当前断点与待办，用 2~3 句人话总结最新进展并生成 `update_checkpoint` 轻确认卡（必要时附一条具体下一步行动）。

---

## 三、W9-C：笔记画廊清爽重构（4 大类分区 + 2 行极简筛选 + 底栏对齐）

### 1. 顶部筛选区从 4 行瘦身为 2 行（`AsabaNotesGallery.tsx` + `asaba-notes.css`）
1. **彻底移除顶部平铺的高频标签胶囊条**（删除 `.asaba-note-tags` 渲染）；
2. **第 1 行（分类切换 + 未归类一键整理露出）**：
   - 分类分段按钮：`全部`、`知识与学习`、`经验与过程`、`思考与随记`、`资料与收藏`、`未归类（N）`（其余有笔记的分类也可按需带轻计数）；
   - 只要 `unclassified > 0`，无论当前停留在「全部」还是「未归类」，都在第 1 行右侧露出克制次按钮 `✦ 整理未归类（N）`（点击打开现有 `NoteTriageModal`，归零后自动消失）。
3. **第 2 行（单行搜索与轻筛选，彻底修复下拉换行）**：
   - `.asaba-note-search-row` 放置 3 个控件并排成一行：
     - 搜索输入框（`flex: 1 1 220px; min-width: 0;`）；
     - `按关联项目` 下拉（显式覆写 `.asaba-note-search-row > .ui-select { width: 176px; flex: 0 0 176px; }`，彻底消除 `controls.css` `.ui-select { width: 100% }` 造成的整行折断）；
     - `按标签` 下拉（仅当 `facets.tags.length > 0` 显示，固定宽 `152px`，替代原有满屏平铺标签；选中标签后显示清晰选中态，支持选回「全部标签」清空）。
   - 窄屏（如 `@media (max-width: 720px)`）下自然折行适配。

### 2. 「全部」视图按 4 大类（+ 未归类）分区浏览（参考 `AsabaQuickLinksCard.tsx`）
- **分区模式触发条件**：`view === "all"` 且 `!query.trim()` 且 `!projectKey` 且 `!tag`。
- **数据层支持（`sqlite-article-repository.ts`）**：
  - 新增方法 `listCategoryPreviewSummaries(perCategory = 6): Promise<Partial<Record<AsabaNoteView, StoredArticle[]>>>`；
  - 使用 SQLite 窗口函数单次查询（`ROW_NUMBER() OVER (PARTITION BY (${asabaNoteCategorySql}) ORDER BY updated_at DESC, id) AS rn` 取 `rn <= ?`），只拉取不含 `body` 的轻量摘要列，最多返回 `5 * 6 = 30` 条记录，高效且与现有 `asabaNoteCategorySql` 100% 同源；
  - 配合 `listSummaryFacets()` 的 `categoryCounts` 展示各区真实篇数。
- **分区渲染（`AsabaNotesGallery.tsx` + `asaba-notes.css`）**：
  - 按固定顺序渲染非空分区：`知识与学习` → `经验与过程` → `思考与随记` → `资料与收藏` → `未归类`；
  - 每个分区 `.asaba-note-group` 包含：
    - 轻量分组头（风格 A 细微底线或紧凑横排）：左侧 `分类名` + 篇数计数（`N 篇`）；右侧若该类总数 `> 6` 显示 `查看全部 →`（点击切 `view` 到该分类完整网格）；若是「未归类」分区，右侧并排提供 `✦ AI 整理` 入口；
    - 下方为统一的 `.asaba-note-grid` 卡片网格（分区内每张卡片**不再重复渲染当前分类徽章**，视觉更清爽）。
- **平铺筛选模式**：当用户点进某一具体分类 Tab，或输入搜索词 / 选择关联项目 / 选择标签时，切回平铺 `.asaba-note-grid` + 原有「加载更多」分页逻辑（此时卡片显示所属分类徽章）。

### 3. 笔记卡片固定 3 层结构，彻底锁死时间对齐（`AsabaNotesGallery.tsx` + `asaba-notes.css`）
- `.asaba-note-card` 严格 3 层纵向布局：
  1. **标题**：单行省略（`font-size: 15px`）；
  2. **摘要**：固定 3 行省略，且统一 `min-height: 3lh; line-height: 1.5;`，保证同排卡片正文区域齐整；
  3. **固定单行底栏（`.asaba-note-footer`）**：
     ```css
     display: flex;
     align-items: center;
     justify-content: space-between;
     gap: 8px;
     width: 100%;
     margin-top: auto;
     padding-top: 6px;
     border-top: 1px solid color-mix(in srgb, var(--v2-border) 60%, transparent);
     ```
     - **左侧信息槽（`.asaba-note-footer-tags`）**：`display: flex; align-items: center; gap: 5px; min-width: 0; flex: 1; overflow: hidden; flex-wrap: nowrap;`
       - 平铺态展示分类徽章，分区态省略分类徽章；
       - 有关联项目时优先显示关联项目胶囊（限宽省略）；
       - 至多展示 **2 个**短标签（单行截断，超出 2 个时以 `+N` 轻计数标示），**绝不折行**；
     - **右侧日期槽（`<time>`）**：`flex: 0 0 auto; white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 11px; color: var(--v2-muted);`——无论标签数量是 0 个还是 4 个，日期永远钉死在每张卡片右下角同一水平基准线上。

---

## 四、验证与交付门禁

### 自动化验证（全部必跑）
1. `cd sites-app/src-tauri && cargo test --locked`
2. `cd sites-app && npm run check`
3. `cd sites-app && npm run desktop:build`

### 重点单元测试清单
- **Rust 单测（`asaba_tools.rs`、`project_workspaces.rs`、`project_docs.rs`）**：
  - `propose_project_change(new_project)` 支持 `workspaceKind: "maintenance"` 且自动清空 `milestones`；支持 `ActionPlan::edited` 切换 `workspaceKind`；旧版缺少 `workspaceKind` 的历史 JSON 反序列化默认兼容 `goal`；
  - `project_docs.rs` 安全边界：`list_markdown_files` 跳过 `.git`/`node_modules`/敏感文件且仅返 `.md`/`.markdown` 按 `mtime` 降序；`mounted_docs_status` 与 `read_markdown_doc` 拒绝 `..`、符号链接逃逸、非 `.md` 文件、敏感文件及超 1 MiB 文件；不存在文件优雅返回 `exists: false`。
- **前端与 SQLite 单测**：
  - `asaba-agent.test.ts`：`persistAsabaAction` 在 `workspaceKind: "maintenance"` 时正确持久化 `workspaceKind = "maintenance"`、`planningMode = "direct"` 且不写里程碑；
  - `sqlite-project-repository.test.ts` / `asaba-project-workspaces.test.ts`：`mounted_docs_json` 增量迁移、归一化读写（防越界路径）、`cleanCheckpointText` 去重前缀与时间线单行摘要截断；
  - `sqlite-article-repository.test.ts`：`listCategoryPreviewSummaries(6)` 正确按 5 个桶分别返回最新至多 6 篇、忽略已软删文章且不包含 `body`。

### 真机 Tauri 验收要点（复用「启动开发调试」真实窗口）
1. **项目列表与详情**：
   - 项目页「正在推进 / 长期维护 / 已归档」分组条固定在滚动区上方不滚走；同排项目卡片底部按钮严丝合缝对齐，长目标截断 3 行、不再把短卡片拉出大片白板；
   - 进入「机器人感知…」详情页：断点不重复显示「当前断点：」前缀；长待办行动右侧「完成 / 取消行动」横向排齐不折成竖排；
2. **AI 长期维护立项与人话断点**：
   - 在对话中明确说「帮我建一个长期维护的机器人运维项目」，验证立项卡显示「立项建议 · 长期维护」、无里程碑且可微调切换，一键确认后直接落入「长期维护」分组；
3. **项目目录文档直挂与同步**：
   - 在已绑定文件夹（如 `D:\ROS`）的项目详情右栏点击「+ 挂载文档」，勾选 `.md` 进度文档并保存；点击文档可在项目内全宽实时阅读；外部修改该 `.md` 后点「刷新内容」立即看到新版，返回项目详情可见「检测到有更新 → 同步进度到断点」提示，点击可唤起浅羽生成人话断点轻确认卡；同时确认「笔记与资料」全局列表**完全未混入**该目录文档；
4. **笔记与资料**：
   - 顶部仅见清爽 2 行（分类栏 + 并排单行搜索/项目/标签下拉），平铺碎标签条消失；
   - 「全部」视图按 4 大类 + 未归类分区呈现，每区卡片整齐划一、右下角日期全部水平对齐；若存在未归类笔记可直接点击一键整理。
