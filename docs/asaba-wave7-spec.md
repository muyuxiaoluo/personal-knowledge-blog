# Wave 7 · 待推进列表修复、笔记通用大类与 AI 自动归类及「浅羽（Asaba）」品牌统一规格

> 定位：面向 Codex 的可执行施工规格（由总设计师 Antigravity 制定，可一次完整交付并验收）。
> 红线约束：
> 1. 严守**风格 A** 与 **4 主视图**，所有 AI 写入/批量归类均须经用户**一键轻确认**，严禁静默改写笔记正文或元数据；
> 2. **模块拆分不膨胀巨石单文件**：Rust 新增独立模块 `asaba_note_taxonomy.rs`，前端拆出独立归类纯函数与轻量弹窗/条组件，不继续堆进 `AsabaShell.tsx`、`AsabaNotesPane.tsx`、`asaba_agent.rs` 或 `deepseek_api.rs`；
> 3. **100% 保护 `mind-garden.db` 与现有本地数据目录**：改名仅改用户可见展示名，**绝对不改** `tauri.conf.json` 中的 `identifier`（`com.muyuxiaoluo.life-strategy-library`）与 SQLite 数据库文件名 `mind-garden.db`；
> 4. 顺手清理工作区遗留临时目录 `sites-app/.codex-tmp/`。

---

## 一、W7-1：修复「待推进 / 今日行动」折叠框被压扁看不见

- **根因**：`sites-app/desktop/styles/asaba-shell.css` 中 `.asaba-v2-project-queue` 遗留 `flex-shrink: 0; max-height: 34%; overflow: auto;`。Wave 6-B 将其移入自动行高的 CSS Grid `.asaba-v2-projects-scroll` 后，`max-height: 34%` 相对自身内容高度截断，导致展开后只露出标题细缝。
- **修改目标**：
  1. 在 `sites-app/desktop/styles/asaba-shell.css`（或统一移入 `sites-app/desktop/v2/asaba-projects.css` 的 `@layer asaba`）中修正：
     - `.asaba-v2-project-queue` 移除 `flex-shrink: 0` 与 `max-height: 34%`，改为 `max-height: none; overflow: visible; padding: 12px 16px;`；
     - `.asaba-v2-project-queue ul` 增加合理像素限高与细滚动条：`max-height: 260px; overflow-y: auto; scrollbar-width: thin;`。
  2. 验证收起态为干净单行、展开态完整展示所有待推进项且不压扁、不挤压下方项目网格。

---

## 二、W7-2：笔记宽口径一级大类 + 高频标签条 + AI 自动标签与分类

### 1. 宽口径通用 4 大类设计（按「内容用途 / 沉淀形态」划分，不锁死具体学科）
在新建轻量纯函数模块 `sites-app/desktop/v2/asabaNoteTaxonomy.ts`（并复用至 `sqlite-article-repository.ts` 筛选逻辑）中确立 **4 个彼此互斥、覆盖面广的一级大类**：

| 规范 `category` 值 | 展示名称 | 定位与典型内容 | 向后兼容的旧 `category` / 字段映射 |
| :--- | :--- | :--- | :--- |
| `knowledge` | **知识与学习** | 概念原理、课程/论文笔记、读书摘录、系统梳理的知识 | `learning`、`科研`、`学习` |
| `practice` | **经验与过程** | 踩坑实录、配置/排查/实验过程记录、可复用攻略与复盘 | `systems`、`career`、`工具`、`产品`、`项目档案` |
| `reflection` | **思考与随记** | 灵感想法、随笔感悟、生活记录、观点与决策分析 | `creative`、`life`、`wellbeing`、`relationships`、`interests` |
| `sources` | **资料与收藏** | 外部文章、精选对比、工具/商品线索、参考文档 | `collection = 'sources'` 或 `type = '外部资料'` 或 `category = 'sources'` |

- **未归类（`unclassified`）**：不属于上述 4 类（如 `category` 为空、`uncategorized`、`未分类`、`未归类`，或 `branch = '待分类'` 且非 `sources`）的笔记自动归入 `未归类`，用于引导用户一键用 AI 批量整理。
- **零数据破坏**：不修改存量旧笔记的原文或强制重写旧字段，查询筛选时按上述兼容映射准确归类；只有用户确认应用新分类后，才把 `category` 规范写入上述 4 值之一并将 `branch` 设为 `'已整理'`（若为 `'sources'` 可保持现有 `collection` 不破坏同步语义，仅规范 `category = 'sources'`）。

### 2. 「笔记与资料」画廊界面清爽升级（`AsabaNotesGallery.tsx` + `asaba-notes.css`）
1. **顶部一级大类胶囊（一眼分开不同性质笔记）**：
   - `全部` ｜ `知识与学习` ｜ `经验与过程` ｜ `思考与随记` ｜ `资料与收藏` ｜ `未归类`（若存在未归类笔记，显示计数如 `未归类 (N)`）
   - 保留搜索框与「按关联项目」筛选；
2. **高频标签快捷条**：
   - 在筛选区次行直接展示库内 Top 10 高频标签胶囊（可点击单选过滤、再点取消），超出 10 个时仍可通过右侧「全部标签」`SelectMenu` 选择；
   - 每张笔记卡片元数据区展示：大类微徽章（如 `经验与过程`）+ 关联项目徽章 + 最多 3 个标签 + 更新日期；
3. **编辑页与阅读页手动选择大类**：
   - 在 `AsabaNotesPane.tsx` 的阅读/编辑元数据中支持直观查看和切换这 4 个一级大类（含 `未归类`）。

### 3. 后端通用 AI 标签与分类建议接口（新增 `sites-app/src-tauri/src/asaba_note_taxonomy.rs`）
- **复用现有模型配置**：直接复用用户已配置的 OpenAI-Compatible Provider（`OpenAiProvider` + `deepseek_api` API Key + 当前选定模型），零新增配置项；命令在 `lib.rs` 注册为 `asaba_suggest_note_taxonomy`（校验 `allow_window`）。
- **输入参数**：
  - `notes`: 1~15 条笔记摘要对象 `{ id, title, excerpt }`（前端发送前截取正文纯文本前 400 字，极省 Token）；
  - `existingTags`: 当前笔记库中高频已有标签（至多 40 个）；
  - `projects`: 当前未归档项目列表 `{ id, title }`（至多 30 个）；
  - `model`、`apiBaseUrl`。
- **Prompt 核心约束**：
  - 严格要求返回纯 JSON 数组（仅包含传入的 `id`）；
  - `category` 只能从 `knowledge` / `practice` / `reflection` / `sources` 四选一，明确解释四者语义（特别强调“踩坑/操作步骤/排查/搭建过程/复盘经验”归 `practice`）；
  - `tags`：每篇返回 **1~3 个**简洁中文或通用技术短词，**强制优先复用 `existingTags` 中的已有标签**（避免 `ROS2` / `ros2` / `ROS2学习` 同义碎片爆炸），确无合适标签再新建；
  - `projectId`：仅在内容与 `projects` 中某项目明确相关时返回对应 `id`，不确定时返回 `null`，禁止编造 ID；
  - `summary`（可选，≤ 80 字）：若原摘要缺失，可顺带给一句简洁摘要。
- **后端强校验（防幻觉与脏写）**：
  - 只接受输入列表内存在的 `id`；
  - 校验 `category` 属于 4 个合法枚举值；
  - 对 `tags` 做 `trim`、去空、大小写归一化去重（优先匹配已有标签原大小写）、单标签 ≤ 24 字符、最多保留 3 个；
  - 校验 `projectId` 必须在传入 `projects` 中真实存在，否则置 `None`；
  - **纯只读建议接口，绝不直接写 SQLite**，由前端展示给用户一键确认后走 `SqliteArticleRepository` 统一保存。

### 4. 前端 3 处无感 AI 归类闭环（全部走「一键轻确认」）
1. **浅羽对话存笔记自动带大类与标签（`asaba_tools.rs` + `asaba-agent-types.ts` + `asabaAgentApi.ts` + `AsabaActionCardView.tsx`）**：
   - `save_note` 工具与 `ActionPlan::SaveNote` 新增可选字段：`category`（枚举 `knowledge | practice | reflection | sources`）、`tags`（至多 4 个短标签）、`projectId`（可选，校验项目存在）；
   - `present_curated_picks` 生成的 `SaveNote` 计划自动默认 `category = Some("sources")`；
   - 笔记保存确认卡片展示建议的大类与标签徽章（微调面板可改大类和标签），确认后写入对应字段且 `branch = "已整理"`，不再全部堆进 `待分类`；
   - 更新 `asaba_agent.rs` `INSTRUCTIONS` 一句话：调用 `save_note` 时顺手填写合适的 `category`（4 选 1）与 1~3 个简洁 `tags`（若讨论关联某项目可带 `projectId`）。
2. **单篇笔记「✦ AI 建议分类与标签」（`AsabaNotesPane.tsx`）**：
   - 在笔记阅读页顶部工具栏及编辑态提供轻按钮「✦ AI 归类与标签」；
   - 点击后调用 `asaba_suggest_note_taxonomy`（单篇），在卡片顶部展示一条克制建议条（建议大类 + 标签 + 可选关联项目），用户点 **「一键应用」** 立即写入（阅读态走 `repository.save`，编辑态写入当前 `draft`），点「忽略」则无事发生。
3. **存量旧笔记「一键批量整理未归类」（新增独立轻量组件 `sites-app/desktop/v2/AsabaNoteTriageModal.tsx`）**：
   - 当存在未归类笔记时，在画廊 `未归类` 视图顶部（或筛选栏旁）展示轻入口 **「✦ AI 批量整理未归类」**；
   - 点击打开轻弹窗：按批拉取未归类笔记（每批最多 12 篇，发标题+前 400 字+现有标签词表+项目列表），展示逐篇预览行：勾选框（默认勾选）+ 笔记标题 + 可下拉微调的大类 + 可微调的标签 + 建议关联项目；
   - 用户确认后点 **「一键应用已选（N 篇）」**，逐篇调用 `repository.save`（保留原正文、附件与版本元数据）完成批量归类，结束后刷新画廊与统计，如还有剩余未归类笔记支持继续下一批。

---

## 三、W7-3：品牌展示名统一为「浅羽（Asaba）」

- **严格安全边界（数据目录保护）**：
  - **绝对保留不变**：`sites-app/src-tauri/tauri.conf.json` 中的 `"identifier": "com.muyuxiaoluo.life-strategy-library"`、数据库名 `mind-garden.db`、Updater endpoint 与签名公钥、`package.json` 内部包名（避免影响现有本机数据路径与脚本）。
- **同步更新用户可见展示名**：
  1. `sites-app/src-tauri/tauri.conf.json`：
     - `"productName": "浅羽"`（Windows 开始菜单与安装包名干净简洁，不含特殊符号）；
     - 主窗口 `"title": "浅羽（Asaba）"`；
  2. `sites-app/desktop/index.html`：`<title>浅羽（Asaba）</title>`；
  3. `sites-app/desktop/DesktopApp.tsx`：传统工作台标题/返回条中面向用户的“个人工作台”文案同步更新为「浅羽（Asaba）」或「浅羽传统工作台」；
  4. 检查托盘 tooltip / 通知标题（若有残留“个人工作台”或“人生攻略库”面向用户文案，一并统一为「浅羽」或「浅羽（Asaba）」；不改动任何数据路径或内部 key）。

---

## 四、W7-4：仓库卫生清理
- 删除遗留未跟踪临时目录 `sites-app/.codex-tmp/`，确保工作区干净。

---

## 五、验证与交付门禁

### 自动化验证（全部必跑）
1. `cd sites-app/src-tauri && cargo test --locked`
2. `cd sites-app && npm run check`
3. `cd sites-app && npm run desktop:build`

### 重点单元测试清单
- `asabaNoteTaxonomy.test.ts`：覆盖 4 大类规范化、旧 `LifeDomain` / `collection='sources'` / `type='外部资料'` 兼容映射、`unclassified` 判定、标签归一化去重。
- `sqlite-article-repository` 单测：覆盖按 4 大类（`knowledge` / `practice` / `reflection` / `sources`）及 `unclassified` 精准筛选（含老数据兼容行）、高频标签 facets 统计。
- `asaba_note_taxonomy.rs` Rust 单测：覆盖 JSON 响应解析（含带 markdown 代码块包裹的 JSON 容错）、非法 category 过滤、标签截断/去重/优先复用已有标签大小写、无效 `projectId` 置空、仅返回请求内 `id`。
- `asaba_tools.rs` & `asaba-agent.test.ts` 单测：覆盖 `save_note` 携带 `category` / `tags` / `projectId` 及 `curated_picks` 默认 `sources` 落库。

### 真机 Tauri 验收要点（复用「启动开发调试」真实窗口）
1. 窗口标题显示为 **「浅羽（Asaba）」**，历史项目、笔记、健康与财富数据 100% 正常可读；
2. 进入「项目与行动」，展开 **「待推进 / 今日行动」**，内容完整清晰可见，无截断压扁；
3. 进入「笔记与资料」，顶部清晰呈现 4 个宽口径大类 + 未归类计数 + 次行高频标签胶囊；
4. 对一篇旧笔记测试单篇 **「✦ AI 归类与标签」** 与一键应用；在 `未归类` 视图测试 **「✦ AI 批量整理未归类」** 预览勾选与批量写入；
5. 在对话中让浅羽存一条笔记，确认卡片带上了合理大类与标签，保存后自动进入对应大类而非 `未归类`。
