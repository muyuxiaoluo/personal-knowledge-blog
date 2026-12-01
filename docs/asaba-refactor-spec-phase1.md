# 浅羽 Super-Agent 一期重构 · 工程交付规格书

> **协作分工约定**：
> - **总设计师（架构、UI/交互与代码审查）**：负责总体架构、风格 A 视觉与交互打磨，以及每个里程碑的审查放行。
> - **GPT / Codex（后端核心与工程落地）**：优先专注 **M0（安全备份与基线）+ M1（Rust Super-Agent 核心闭环与 TypeScript 客户端契约）**，把底层架构、工具链、数据安全与单测做到扎实稳定。UI 外壳（M2/M3）可在 M1 验收通过后按总设计师指示协作或交由总设计师主导精细打磨。
> - **执行节拍**：先进入 **Plan 模式**通读本规格书与指定源码文件，输出 M0 + M1 实施计划并暂停等待评审，**不要跨里程碑一次性大改**。

---

## 一、背景与硬性红线（Anti-Drift Guardrails）

过去多轮改动导致了三个严重问题：① 按具体场景硬编码 Worker（`career`/`document`）和分类器；② 过度防御的 OA 审批表单（手动勾选授权笔记/核对检索词/二次归档）；③ 桌宠气泡塞入 13 个页面、主台堆砌 14 个一级栏目、双 Webview 事件互相等待导致频繁卡死与崩溃。

**本次重构必须死守以下 6 条红线（违反任意一条评审直接打回）：**

1. **禁止按业务场景硬编码 Worker 或表单**：不得新增类似 `CareerWorker`、`ShoppingWorker`、`ThesisWorker`、`DocumentForm` 的场景特化模块或固定分类枚举。所有需求统一走 **云端大模型（DeepSeek）原生 Tool Calling 循环**。
2. **禁止制造 OA 审批流**：严格执行 **「读与查全自动，写与改才一键轻确认」**。读取个人档案、项目、笔记、传感器、本地文件、联网搜索**全部静默自动完成**，严禁弹窗让用户勾选“授权哪几条笔记”或“核对检索词”。只有真正写入/修改项目、或启动 Codex 修改代码时，才在对话流里输出一张**一键轻确认动作卡片**。
3. **禁止继续往巨石文件里堆代码**：不得继续膨胀 `sites-app/desktop/DesktopWorkbench.tsx`（约 3398 行）、`sites-app/desktop/CompanionRoot.tsx`（约 887 行）和 `sites-app/src-tauri/src/deepseek_api.rs`（约 2275 行）。新架构必须新建独立、边界清晰的模块化文件。
4. **禁止跨窗口 Webview 事件乒乓读数据**：浅羽的工具读取 SQLite（`mind-garden.db`）和个人档案必须在 **Rust 侧直接只读完成**，禁止再让 `companion` 窗口通过 `emitTo("main", ...)` 绕道主窗口 React 去查库。
5. **绝对保护用户现有本地业务数据**：严禁修改或破坏现有 `mind-garden.db` 的既有表结构与历史记录（项目、行动、笔记、健康、财务数据必须 100% 保留兼容）。
6. **禁止擅自修改无关底层依赖**：不得无故升级或改动 `Cargo.toml`、`vendor/`、`tao` 或 Android 插件代码（M0 备份时需确认并保护干净基线）。

---

## 二、一期总体架构（后端与前后端契约）

### 1. Rust 后端新增核心模块（`sites-app/src-tauri/src/`）

保留现有 `dashboard.rs`、`xiaomi_health.rs`、`backup.rs`、`companion_codex.rs`、`companion_dictation.rs`、`companion_tts.rs` 作为底层能力与隐形传感器；新增 4 个极简、高内聚模块：

| 新建 Rust 文件 | 职责边界 |
| --- | --- |
| `asaba_profile.rs` | 管理 `<app_data_dir>/companion/asaba/profile.md`（透明可编辑的个人档案 Markdown，含背景/目标/偏好）及轻量对话历史持久化 `sessions.json`。 |
| `asaba_tools.rs` | 实现 9 个通用 Tool 的 Schema 定义与执行器（详见第三节）。其中读项目/笔记/传感器直接用 `sqlx` 只读查询 `mind-garden.db`，复用现有 `dashboard` / `xiaomi_health` 缓存与 `companion_codex` 通用派单能力。 |
| `asaba_agent.rs` | 实现标准 **OpenAI-Compatible Function/Tool Calling 多轮循环**（对接 DeepSeek API，读取现有 `integrations` 里的 DeepSeek Key，支持流式输出与取消）。最多允许 `MAX_TOOL_ROUNDS = 6`，将过程状态实时通过统一 Tauri 事件广播给所有窗口。 |
| `asaba_web_search.rs` | 封装通用联网搜索与正文摘要抓取（供 `web_search` 工具调用；尽量复用现有 `sites-app/src-tauri/src/companion_worker_research.rs` 中可靠的公开检索与网页清洗逻辑，去掉旧的审批封装）。 |

> **关于旧代码的清理策略**：M1 阶段先将新引擎注册进 `sites-app/src-tauri/src/lib.rs` 并保持现有代码可正常编译；待新前端接入并验收稳定后，在 M4 统一移除不再被任何视图引用的旧硬编码文件（`asaba-capabilities.ts`、`companion_worker_career.rs`、`companion_worker_document.rs`、`companion_worker_review.rs`、`AsabaCareer.tsx`、`AsabaWorkerForms.tsx`、`AsabaResultReview.tsx`、`AsabaMemory.tsx` 等），避免中途大规模编译断裂。

### 2. 统一 Tauri Commands（仅 6 个核心指令）

```rust
// 注册到 sites-app/src-tauri/src/lib.rs
asaba_agent::asaba_agent_send(session_id: String, input: String, attachments: Vec<String>) -> Result<String, String> // 返回 run_id
asaba_agent::asaba_agent_cancel(run_id: String) -> Result<(), String>
asaba_agent::asaba_agent_confirm_action(action_id: String, edited_payload: Option<serde_json::Value>) -> Result<ActionConfirmResult, String>
asaba_agent::asaba_agent_history(session_id: Option<String>) -> Result<AgentSessionView, String>
asaba_profile::asaba_profile_read() -> Result<String, String>
asaba_profile::asaba_profile_write(markdown: String) -> Result<(), String>
```

同时在前端新建轻量类型与 API 封装 `sites-app/desktop/asabaAgentApi.ts`（以及共享类型 `sites-app/app/asaba-agent-types.ts`），严格对齐下列事件与卡片协议。

### 3. 统一前后端事件流（`asaba-agent-event`）

主窗口（`main`）和桌宠窗口（`companion`）**只订阅这一个事件**，彻底消除多窗口状态撕裂：

```ts
export type AsabaAgentEvent =
  | { kind: "state"; runId: string; mood: "thinking" | "searching" | "dispatching" | "ready" | "error"; statusText: string }
  | { kind: "tool_activity"; runId: string; tool: string; label: string; done: boolean }
  | { kind: "delta"; runId: string; text: string }
  | { kind: "action_card"; runId: string; card: AsabaActionCard }
  | { kind: "worker_progress"; jobId: string; summary: string; state: "running" | "review" | "completed" | "failed" }
  | { kind: "done"; runId: string }
  | { kind: "error"; runId: string; message: string };
```

### 4. 统一动作卡片协议（`AsabaActionCard`）

浅羽所有“需确认或可交互结果”全部通过标准卡片渲染，前端只需 1 个通用卡片组件：

```ts
export type AsabaActionCard =
  | {
      id: string;
      type: "project_proposal"; // 一键立项 / 新增行动
      title: string;
      summary: string;
      payload: {
        mode: "new_project" | "add_action";
        projectId?: string;
        projectTitle?: string;
        outcome?: string;
        actionTitle?: string;
        milestones?: string[];
      };
      confirmed?: boolean;
    }
  | {
      id: string;
      type: "curated_picks"; // 信息降噪 Top 3 精选（挑暖脚器、找资料、早报）
      badge: string;
      items: Array<{ title: string; reason: string; priceOrTag?: string; url?: string }>;
      noteContentToSave?: string;
    }
  | {
      id: string;
      type: "worker_dispatch"; // 派单给 Codex 前的一键轻确认
      title: string;
      repository: string;
      taskBrief: string;
      confirmed?: boolean;
    }
  | {
      id: string;
      type: "worker_result"; // Codex 完成后回传的 2 句话摘要 + Diff 验收
      jobId: string;
      summary: string;
      diffPreview?: string;
      testPassed?: boolean;
      applied?: boolean;
    };
```

---

## 三、9 个通用工具定义（`asaba_tools.rs`）

| 工具名 | 执行策略 | 实现要点（复用现有资产） |
| --- | --- | --- |
| `read_user_profile` | 自动执行 | 读取 `companion/asaba/profile.md`（若不存在返回友好默认模板提示） |
| `query_projects` | 自动执行 | 只读查询 `mind-garden.db` 中的项目、里程碑、进行中/等待中行动与最近日志，返回精简 JSON |
| `search_notes` | 自动执行 | 按关键词在 `mind-garden.db` 文章/笔记表中做只读检索，返回标题+节选（截断防超 Token） |
| `read_ambient_sensors` | 自动执行 | 汇总本地已有缓存：今日天气/降雨、最近 7 天健康/小米手环睡眠与步数、今日专注时长、今日 AI 资讯摘要 |
| `web_search` | 自动执行 | 联网检索并返回清洗后的 Top 结果摘要与真实链接，严禁编造链接 |
| `read_local_file` | 自动执行 | 只读读取用户本次显式附带路径的文本/Markdown/代码/docx 提取文本（限制单文件字节上限） |
| `save_note` | 自动执行（返回可撤销提示） | 产出或执行标准笔记写入（不破坏现有同步与 schema 规范） |
| `propose_project_change` | **产出 `project_proposal` 卡片，等待用户点击确认** | 不直接改库；确认后落库 |
| `dispatch_cli_worker` | **产出 `worker_dispatch` 卡片，等待用户点击确认** | 用户一键确认后，复用现有 `companion_codex.rs` 启动后台 Codex 执行；完成后发 `worker_result` 卡片 |

> **关键工程细节（写入一致性）**：
> - `save_note` 和确认后的 `propose_project_change` 写入数据库时，必须严格遵守现有 `sites-app/app/data/sqlite-project-repository.ts` 和 `sites-app/app/data/sqlite-article-repository.ts` 的表结构、时间戳与同步字段约定。
> - **推荐做法**：**Rust 侧负责全部只读工具 + 联网搜索 + Codex Worker 调度；真正写入项目/笔记的确认动作可返回结构化 `ActionConfirmResult` 由前端现有 Repository 落库（或严格复用相同 schema 字段写入并同步更新版本号）**，避免 Rust/TS 两套写 SQL 逻辑漂移。

---

## 四、前端视觉与信息架构规范（参考：风格 A · 温润手账杂志感）

> [!WARNING]
> 本节的「设计 Token」已于 2026-11-30 被 `docs/asaba-visual-system.md`（晨雾羽光）取代，仅作历史记录；4 视图结构与桌宠目标仍有效。

用户已明确选定 **风格 A（温润手账 / 杂志感）**。M2/M3 阶段（可由总设计师主导或联合把关）严格执行以下标准：

### 1. 设计 Token
- **画布底色**：`#f8f6f2`（暖象牙纸底），侧边栏 `#f2efe9`
- **卡片表面**：`#ffffff`，次级柔和底色 `#f5f3ee`
- **细腻边线**：`#e6e0d6`（1px 柔和线，避免厚重黑框与刺眼阴影）
- **文字层级**：主文 `#272522`、次级说明 `#767067`
- **浅羽主题强调色**：浅羽冰蓝 `#4b7bec`、浅蓝软底 `#ebf2ff`、深蓝字 `#2c5cc5`、暖金微点缀 `#d99b43`
- **圆角与留白**：卡片圆角 `14px~18px`，大留白、清晰阅读行高，禁止密密麻麻的小字按钮堆砌

### 2. 主台与桌宠结构目标
- **主工作台极简 4 视图**：① `浅羽对话中枢` ② `项目与行动` ③ `我的档案与笔记` ④ `隐形传感器与工具`（折叠收纳健康/手环/财务/天气/同步/设置，按需打开）。
- **桌面悬浮浅羽**：彻底删除气泡内 13 个旧子页面，平时旁边零按钮墙；点击仅弹出 1 条干净的悬浮指令条（支持最新卡片显示与“展开大屏 ↗”）。

---

## 五、分里程碑实施计划与评审检查点

| 里程碑 | 负责重点与交付物 | 必须通过的验证与评审门槛 |
| --- | --- | --- |
| **M0 · 安全基线与备份（Codex）** | 1. 将当前工作区所有未提交改动安全备份至新分支 `backup/pre-refactor-2026-11`（不丢任何旧改动），确认干净可构建的工作分支。<br>2. 核实 `mind-garden.db` 实际表结构与 `integrations` 里 DeepSeek Key 读取路径。 | 备份分支可查、`cargo check` 与前端 `npm run build` 基线通过。<br>**→ 暂停交总设计师评审 Plan** |
| **M1 · Rust Super-Agent 核心闭环（Codex）** | 1. 新增 `asaba_profile.rs`、`asaba_tools.rs`、`asaba_web_search.rs`、`asaba_agent.rs` 并注册 6 个 Tauri 命令。<br>2. 新增前端强类型契约 `asaba-agent-types.ts` 与 `asabaAgentApi.ts`。<br>3. 写齐 Rust 单元测试（工具 Schema 校验、SQLite 只读查询、多轮 Tool Calling 状态机、动作卡片生成与确认）。 | `cargo test` 全绿；端到端模拟验证“读档案 + 查项目 + 联网检索 + 派单确认卡片”无死锁。<br>**→ 暂停交总设计师做后端架构与代码审查** |
| **M2 · 风格 A 极简主台外壳（总设计师主导 / 协作）** | 按风格 A 落地 4 视图新壳层、浅羽互动小舞台与统一 `AsabaActionCard` 组件，接通 M1 后端契约，旧模块收纳进第 4 视图。 | 真实 Tauri 开发窗口验收首屏颜值与 3 条端到端闭环（求职立项 / 挑暖脚器 / Bug 派单）。 |
| **M3 · 极简悬浮浅羽重写（总设计师主导 / 协作）** | 彻底精简重写 `CompanionRoot.tsx`，砍掉 13 个旧气泡页与 40+ 散乱状态，共用 `asaba-agent-event` 事件流。 | 真实 Tauri 窗口验证主台/桌宠联动零崩溃、零锁死。 |
| **M4 · 旧硬编码债清理与收尾** | 清理已废弃的旧硬编码文件与无用命令，同步更新 `docs/product-principles.md`，全量回归验收。 | `cargo check` / `cargo test` / 前端构建全绿；真实 Tauri 验收通过。 |
