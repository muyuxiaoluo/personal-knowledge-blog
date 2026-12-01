# Wave 6 · 交互精修、反营销号决策门控与项目双形态主动辅助工程规格

> 定位：面向 Codex 的可执行施工规格（由总设计师 Antigravity 基于真实使用截图、源码定位与产品讨论制定）。
> 红线约束：
> 1. 严守**风格 A**（暖象牙纸底 `#f8f6f2`、柔和细边 `#e6e0d6`、浅羽冰蓝 `#4b7bec`、暖金微点缀 `#d99b43`）与精简 **4 主视图**，不新增侧栏主入口；
> 2. 坚持 **DeepSeek 原生 Tool Calling + 只读全自动 / 写入一键轻确认卡片**，**禁止场景硬编码**（不写死键盘、ROS2、机器人等业务特例）；
> 3. **严防巨石单文件**：`AsabaShell.tsx`（现约 906 行）须在 Wave 6-B 借机**瘦身**，项目大厅拆出独立子组件，禁止继续往 `AsabaShell.tsx` 或 `DesktopWorkbench.tsx` 堆代码；
> 4. **100% 保护 `mind-garden.db` 历史数据兼容**：仅做幂等 `ensureColumn` 增量扩展，不删旧表、不破坏原有记录可读性，不引入静默自动执行远程/本机命令。

---

## 执行批次划分

严格按 **W6-A → W6-B** 两批交付与独立验收，每批完成后独立跑通自动化检查（`cargo test --locked`、`npm run check`、`npm run desktop:build`）并在真实 Tauri 应用中验收：

- **W6-A · 高频 UI 错位根治 + 反营销号/先追问决策升级 + 项目时间线止血**
- **W6-B · 项目模块「正在推进 vs 长期维护」双形态重构 + 主动辅助（遗忘唤醒、运维指令卡、日志隐患排查、顺手待办）**

---

## 一、W6-A：高频 UI 错位根治、AI 决策升级与时间线止血

### A1. CSS Cascade Layer 优先级治本 + 左侧主导航对齐（修复图一 & 图三同源根因）
- **根因定位**：
  - `sites-app/desktop/desktop.css` 声明 `@layer pages, visual, controls;`，把 `controls.css` 置于 `pages.asaba` 之上；
  - 导致 `.ui-button`（`justify-content: center; padding: 0 14px; text-align: center;`）和 `.ui-button--small.ui-button--icon`（`width: 32px; min-width: 32px;`）覆盖了 `asaba-shell.css` 与 `asaba-sessions.css` 的自定义布局。
- **修改目标**：
  1. 在 `sites-app/desktop/desktop.css` 中将浅羽 v2 样式层移至 `controls` 之后：
     ```css
     @layer pages, visual, controls, asaba;
     @layer pages.foundation, pages.workbench, pages.theme, pages.semantic, pages.editor, pages.dashboard, pages.ai, pages.project, pages.capture, pages.health, pages.wealth, pages.notes, pages.avatar, pages.shared, pages.typography, pages.situation, pages.estimate, pages.focus, pages.planning, pages.home, pages.observer;
     ```
  2. 将 `sites-app/desktop/styles/asaba-shell.css`、`sites-app/desktop/v2/asaba-sessions.css`、`sites-app/desktop/v2/asaba-notes.css` 的顶层包装统一由 `@layer pages.asaba` 改为 `@layer asaba`。
  3. 检查 `@layer asaba` 生效后所有 `.asaba-v2-*` 按钮态（主按钮、ghost、hover、active、disabled），确保不破坏其他控件默认样式与焦点环（`focus-visible`）。
  4. **左侧主导航像素级对齐**（`AsabaShell.tsx` + `asaba-shell.css`）：
     - `.asaba-v2-nav-item` 生效 `display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 9px 12px; text-align: left;`；
     - 4 个导航项左侧内容拆为 `<span className="asaba-v2-nav-label"><span className="asaba-v2-nav-icon" aria-hidden="true">…</span><span>名称</span></span>`，`.asaba-v2-nav-icon` 设为定宽居中（如 `display: inline-flex; width: 18px; justify-content: center; flex-shrink: 0;`），保证 4 行图标中轴、汉字左边缘、右侧徽标（`主页` / 计数 / 草稿圆点 / `设置`）全部严格对齐；
     - 选中态 `.asaba-v2-nav-item.is-active` 保持风格 A 柔和冰蓝底 `--v2-accent-soft` + `--v2-accent-ink`（或克制高对比，不再被 `.ui-button--primary` 强覆盖成刺眼粗块）。

### A2. 历史会话侧栏按钮防遮挡重构（`AsabaSessionSidebar.tsx` + `asaba-sessions.css`）
- **现状问题**：操作按钮 `✎ ×` 使用 `position: absolute` 悬浮在会话标题之上，遮挡标题文字；同时会话标题因层优先级被居中且染成链接蓝。
- **修改目标**：
  1. `.asaba-session-row` 在非编辑态改为横向弹性布局（`display: flex; align-items: center; gap: 2px;`），内部左侧 `<Button className="asaba-session-select">` 设 `flex: 1 1 auto; min-width: 0; align-items: flex-start; justify-content: center; text-align: left; color: var(--v2-ink);`，右侧 `.asaba-session-actions` 取消 `position: absolute`，改为 `display: flex; align-items: center; flex-shrink: 0; padding-right: 4px;`。
  2. 操作按钮尺寸收紧为 `width: 24px; min-width: 24px; height: 24px; min-height: 24px; padding: 0;`，默认低打扰透明度（hover / focus-within / selected 时清晰可见），但在布局上始终与左侧标题区隔离——长标题在按钮左侧干净省略为 `…`，**物理上不可重叠**。
  3. 保持键盘导航、`aria-label`、IME 组词回车保护与小屏抽屉兼容。

### A3. 精选推荐卡片防挤字错位与诚实来源展示（`AsabaActionCardView.tsx` + `asaba-shell.css` + `asaba_tools.rs`）
- **现状问题**：`.asaba-v2-pick-top` 把标题与 `white-space: nowrap` 的超长价格文本并排放进 220px 窄列，把标题挤成 1 字宽竖排，价格溢出被裁切；卡片角标写着误导性的「已核验真实来源」。
- **修改目标**：
  1. **前端布局（`asaba-shell.css` + `AsabaActionCardView.tsx`）**：
     - `.asaba-v2-picks-grid` 使用 `grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));`（窄区域自动退为双列或单列）；
     - `.asaba-v2-pick-item` 补充 `min-width: 0; overflow: hidden;`；
     - `.asaba-v2-pick-top` 改为纵向堆叠（`display: flex; flex-direction: column; align-items: flex-start; gap: 6px;`），标题全宽正常换行；
     - `.asaba-v2-price-tag` 取消 `white-space: nowrap`，改为 `white-space: normal; overflow-wrap: anywhere; max-width: 100%; line-height: 1.35; border-radius: 8px;`；
     - 卡片底部链接区 `margin-top: auto;` 统一贴底，左侧展示「打开原链接 ↗」并附带解析出的来源域名（如 `zhihu.com` / `jd.com`，纯前端 `new URL(item.url).hostname.replace(/^www\./, "")` 安全解析），方便用户点击前识别站点性质；
     - 卡片右上元信息文案由 `已核验真实来源 · {n} 条` 改为更诚实的 `本轮检索来源 · {n} 条`。
  2. **后端参数约束（`asaba_tools.rs`）**：
     - 在 `present_curated_picks` 工具描述中明确：`priceOrTag` 仅放简短标签（如 `参考价 ¥229`、`开源免费`、`约 200-300 元`，建议 ≤ 24 字，后端校验上限收紧至 40 字符），促销备注与来源可信度说明写进 `reason`。

### A4. 浅羽通用「先追问收敛再检索（省 Token）」与「第一性原理反营销号」机制
- **修改文件**：`sites-app/src-tauri/src/asaba_agent.rs`、`sites-app/src-tauri/src/asaba_web_search.rs`、`sites-app/src-tauri/src/asaba_tools.rs`
- **设计目标（严禁场景硬编码，保持通用原则）**：
  1. **开放决策先追问收敛门控（`asaba_agent.rs` `INSTRUCTIONS`）**：
     - 当用户提出选购、产品/方案选型、服务/平台渠道对比等开放决策问题，且**关键硬约束缺失**（如预算区间、使用场景、设备/系统兼容、核心取舍偏好）会导致推荐结果明显分叉时：**本轮先不要调用 `web_search` 或 `present_curated_picks`，不要先输出长推荐清单**；
     - 先用 2~3 句从底层原理点出最决定体验/性价比的核心维度，再一次性提出 2~4 个简短好回答的问题把约束问齐，等用户回复后再一次性精准检索与收敛推荐；
     - 若用户已提供足够约束，或明确表示“先直接给几个参考”，则直接检索，不强行拖延。
  2. **第一性原理拆解标准 + 识别与提示营销号/软广（`asaba_agent.rs` + `asaba_tools.rs`）**：
     - 做选购、避坑或平台/服务决策分析时，要求先从**底层结构原理与商业利益机制**说明“什么真正决定好用/划算、常见宣传话术与隐性坑是什么”，再按这套标准筛选项；
     - 在 `web_search` 工具描述中引导：避免只搜“推荐/排行榜”类软文词，主动结合**客观参数、缺点/吐槽/避坑、社区长期实测反馈**交叉查证；
     - 若检索返回的来源主要是导购号、内容农场或电商软文，必须在回复与精选理由中明确标注「仅作参数/导购线索，未见独立长期实测」，严禁包装成“真实体验已验证”。
  3. **检索结果透明化（`asaba_web_search.rs`）**：
     - 为 `Source` 结构体新增 `domain: String` 字段（由 `public_url` 的 host 提取并去掉 `www.`），随检索 JSON 一并返回给模型，方便模型结合域名识别官网、社区讨论、电商页或自媒体聚合号；
     - 补齐对应 Rust 单元测试（验证 `domain` 提取与去重行为）。

### A5. 项目详情右侧时间线止血：关联笔记置顶 + 限高折叠 + 清掉原始 JSON 泄露
- **修改文件**：`sites-app/desktop/v2/AsabaProjectTimeline.tsx`、`sites-app/desktop/styles/asaba-shell.css`（及对应纯函数单元测试）
- **修改目标**：
  1. **顺序调整**：右栏中把 **「关联笔记」** 卡片置于 **「项目时间线」** 卡片上方，避免高频查阅的关联资料被冗长日志淹没。
  2. **杜绝原始 JSON 泄露**（可抽出轻量纯函数模块如 `asabaProjectLogs.ts` 并补单测）：
     - 完整解析历史日志格式（同时兼容全角 `｜` 与半角 `|`）：
       - `goal_revision`：结构化展示原目标 → 新目标；
       - `task_progress`（`行动推进｜{taskId,title,result,nextFocus}`）：渲染为可读文本（如 `推进「{title}」：{result}`，有 `nextFocus` 时附 `下一步：{nextFocus}`）；
       - `plan_revision`（`计划调整｜{...}` 与 `主线规划｜{...}`，含 `detachedTaskIds`）：提取 `trigger`、受影响里程碑/任务标题或简洁摘要，不再回退显示整段 JSON；
       - 兜底防护：任何仍包含 `{...}` 大段 JSON 的未知旧日志，提取前缀摘要并隐藏原始 JSON 噪声（严禁破坏或修改数据库原始记录）。
  3. **分类过滤与高度收敛**：
     - 默认时间线仅展示「实质进展与完成」（手工补记、`continuation`、`task_progress`、`task_completed`、`goal_revision`），把高频琐碎系统调整（`plan_revision` 如“手动调整项目节点”）折叠在轻开关 **「显示系统调整记录 (N)」** 下，默认关闭；
     - 默认仅展示最近 **6 条**，列表容器限制合理高度（如 `max-height: 420px; overflow-y: auto; scrollbar-width: thin;`），超过 6 条时底部提供「展开全部历史（共 N 条）」切换按钮，彻底消除左栏下方大片留白。

---

## 二、W6-B：项目模块「正在推进 vs 长期维护」双形态重构与主动辅助

> 本批次同步完成 `AsabaShell.tsx` 瘦身：把原本内联在 `AsabaShell.tsx` 第 644~797 行的项目大厅逻辑抽离至独立组件（如 `AsabaProjectsView.tsx`），让 `AsabaShell.tsx` 回归干净的顶层壳组件。

### B1. 底层 SQLite 零破坏平滑扩展（`project-types.ts` + `sqlite-project-repository.ts`）
- 在 `SqliteProjectRepository.applyMigrationsAndSeed()` 中通过既有 `ensureColumn` 幂等追加 4 个向后兼容字段（默认安全值，**100% 兼容旧库与现有 7 个项目**）：
  1. `workspace_kind TEXT NOT NULL DEFAULT 'goal'`
     - TS 类型：`export type ProjectWorkspaceKind = "goal" | "maintenance";`
     - 旧项目自动归入 `"goal"`（正在推进），用户可随时在详情页一键切换为 `"maintenance"`（长期维护）或切回；
  2. `checkpoint TEXT NOT NULL DEFAULT ''`
     - 对 `"goal"`：记录置顶的 **「当前断点」**（上次停在哪 / 当前卡点）；
     - 对 `"maintenance"`：记录 **「最近巡检 / 当前运行状态摘要」**；
  3. `runbook_json TEXT NOT NULL DEFAULT '[]'`
     - TS 类型：`export type ProjectRunbookItem = { id: string; label: string; command: string; note?: string; privateOnly?: boolean };`
     - 存储长期维护项目的常用指令、服务说明、日志拉取命令等；
  4. `last_checked_at TEXT`（可空 ISO 时间戳）
     - 记录长期维护项目最近一次巡检时间。
- 仓库方法补齐/复用确认：
  - `saveProject`、`list`、`get`、`saveWorkspace` 读写上述 4 个字段（对 `runbook_json` 做容错 JSON 解析，损坏时安全回退空数组）；
  - 为 `ProjectSummary` 补充 `lastProgressAt: string`（取该项目最近一条实质进展日志 / 完成行动 / 项目更新的时间），前端直接用于计算停滞天数；
  - 复用已有 `removeMilestone(id)` 与 `listStandaloneTasks()`，补充单条独立行动转入指定项目的方法（更新 `project_id` 并清空原 `milestone_id`）。

### B2. 项目大厅双形态分栏 + 顶部「顺手待办与随想」（`AsabaProjectsView.tsx` + `AsabaInboxActions.tsx`）
- 从 `AsabaShell.tsx` 拆出独立懒加载/轻量模块 `sites-app/desktop/v2/AsabaProjectsView.tsx`：
  1. **顶部视图切换分段**：
     - **正在推进 (N)**（`status !== "completed" && workspaceKind === "goal"`）
     - **长期维护 (N)**（`status !== "completed" && workspaceKind === "maintenance"`）
     - **已归档 (N)**（`status === "completed"`）
  2. **顶部操作**：保留「让浅羽立项」，新增轻量 **「+ 手动新建」**（就地展开小表单：名称 + 类型选择「正在推进 / 长期维护」+ 一句话简介，零冗余必填项，方便快速建维护项目或整理旧项目）。
  3. **顺手待办与随想条（`AsabaInboxActions.tsx`）**：
     - 位于项目大厅卡片网格上方，默认紧凑展示（无数据时可单行折叠为「记一条随想或顺手小事…」输入框，不占视觉高度）；
     - 数据直接读写 `project_tasks` 中 `project_id IS NULL` 的未完成记录；
     - 每条随想支持 3 个轻操作：**✓ 完成**、**💬 交给浅羽聊**（新建独立对话并带入该条内容发送）、**↗ 转入项目**（通过轻量 `SelectMenu` 选择现有推进/维护项目一键移入，或删除）。
  4. **卡片差异化呈现（低焦虑、高信噪比）**：
     - **正在推进卡片**：状态徽章 + 停滞温和提示（若 `daysSinceLastProgress >= 10`，显示暖色轻标签 `已隔 N 天未推进`）+ 标题 + 一句话目标 + 置顶高亮「当前断点 / 下一步」+ 快捷操作（查看详情 / 问浅羽 / 归档 / 删除）；
     - **长期维护卡片**：不显示“待拆分行动 / 暂无明确下一步”焦虑文案！改为展示：标题 + 运行速览简介 + 已存指令数 / 想法池待改数 + 巡检状态（如 `距上次巡检 N 天` 或 `尚未巡检`）+ 快捷操作（查看详情 / 排查日志 / 归档 / 删除）。

### B3. 项目详情页双形态适配 + 运维指令卡（Runbook）+ 完整轻编辑能力
- 模块拆分：保持 `AsabaProjectPanel.tsx` 清爽，新增 `AsabaProjectRunbook.tsx`（常用指令与运维备忘卡），并优化 `AsabaProjectMilestones.tsx`。
- **通用详情页补齐能力（解决旧项目清理痛点）**：
  - 顶部标题支持就地点击 **重命名项目**；
  - 顶部提供形态切换（`正在推进` ↔ `长期维护`），方便把「浅羽机器人」等旧项目一键转入长期维护；
  - `AsabaProjectMilestones.tsx` 补齐 **「删除里程碑」**（经 `useConfirmDialog` 二次确认调用已有 `repository.removeMilestone`），并在状态下拉中移除易混淆的「已替代」新选入口（旧数据仍正常兼容显示）。
- **形态 1：「正在推进」详情页布局**：
  - 左主栏：
    1. **目标与当前断点卡片**：展示一句话目标 + 独立醒目的 **「当前断点（上次停在哪 / 卡点）」**（可手动编辑）；若距离上次实质进展 **≥ 10 天**，卡片内出现克制暖色条：`已隔 N 天未推进，记忆可能已生疏`，带一键按钮 **「让浅羽帮我重新接上」**（直连该项目专属会话并触发唤醒回顾提示词）；
    2. **本地文件夹绑定**（复用现有逻辑）；
    3. **待办行动**（支持完成 / 取消 / 折叠查看已完成记录 / 快速添加）；
    4. **轻量里程碑**（可增删改）。
  - 右副栏：关联笔记（置顶）+ 精简折叠时间线。
- **形态 2：「长期维护」详情页布局**：
  - 左主栏：
    1. **运行速览与巡检状态卡片**：一句话简介（部署环境/用途）+ 最近巡检结论（`checkpoint`）与上次巡检日期；若超过 **21 天未巡检**（或从未巡检），显示温和提示，并提供两个动作：**「让浅羽排查日志/隐患」**（直连该项目专属会话，引导读本地绑定目录日志或请用户拖入/粘贴远程日志分析）与 **「记为今日已巡检」**；
    2. **常用指令与运维备忘（`AsabaProjectRunbook.tsx`）**：
       - 支持增、改、删命令条目（名称 + 命令/步骤 + 可选备注 + 勾选「仅本机备忘，不发给 AI」）；
       - 每条提供 **一键复制** 按钮（带复制成功 toast 反馈），彻底解决重启电脑忘记 SSH 隧道、语音/唱歌启动命令等痛点；
       - 默认标记为 `privateOnly` 的条目在界面显示锁形小徽章 `仅本机`，绝不传给后端 AI；
    3. **本地代码目录绑定**（复用现有逻辑，支持一键让浅羽读目录分析或派 Codex 改功能）；
    4. **想法与待改池（Backlog）**：复用 `project_tasks`（展示标题改为「想法与待改池」，占位提示「随手记个新功能点子或小 Bug…」，不计入顶部今日待推进催促列表，每条可勾选完成、删除或一键「交给浅羽聊聊」）。
  - 右副栏：关联运维笔记（置顶）+ 精简变更记录时间线。
  - **注意**：长期维护项目**不展示里程碑卡片**（若旧项目切换前已有里程碑数据，数据库原样保留不删除，切回「正在推进」即可重新看到）。

### B4. 后端主动辅助增强：停滞/巡检信号 + 一键更新断点/巡检结论卡片（`asaba_tools.rs` + `asaba_agent.rs` + `asabaAgentApi.ts`）
1. **`query_projects` 增强（`asaba_tools.rs`）**：
   - 安全检测新列是否存在（兼容旧表与测试 fixture），为每个返回项目补充：
     - `workspaceKind`（`"goal"` | `"maintenance"`）
     - `checkpoint`（当前断点或最近巡检结论，截断至 400 字）
     - `daysSinceLastProgress`（基于最近非 `plan_revision` 日志 / 已完成行动 / 项目 `updated_at` 与当前时间计算的天数整数）
     - `lastCheckedAt` 与 `daysSinceLastCheck`（仅长期维护项目有值）
     - `runbook`（仅返回 `privateOnly != true` 的条目，每条仅含 `label`、`command`、`note` 并做长度截断，**严格过滤隐私条目**）。
2. **`propose_project_change` 新增 `update_checkpoint` 模式（全链路仍走一键轻确认卡片）**：
   - Rust (`asaba_tools.rs`) & TS (`asaba-agent-types.ts`、`asabaAgentApi.ts`、`AsabaActionCardView.tsx`) 新增 `ProjectChange::UpdateCheckpoint`：
     - 参数：`projectId`（必填）、`checkpoint`（必填，新的断点总结或巡检结论）、`actionTitle`（可选，顺带新增一条下一步行动/待改项）、`markChecked`（可选布尔，为 `true` 时同时刷新 `last_checked_at = now`）；
     - 仍严格沿用 `expectedProjectUpdatedAt` 乐观锁与 `PersistedRef` 事务回执；
     - 卡片 UI 清晰呈现「更新项目断点 / 记录巡检结论」，支持用户微调文字后一键确认写入，同时顺手追加一条简洁的中文进展日志（不写原始 JSON）。
3. **通用主动辅助系统指令（`asaba_agent.rs` `INSTRUCTIONS`）**：
   - **久未推进项目的遗忘唤醒原则**（通用，不硬编码学科）：当用户询问或要求接续一个 `workspaceKind = "goal"` 且 `daysSinceLastProgress >= 10` 的项目时，默认评估用户可能已对上下文生疏，先结合关联笔记、历史完成记录与绑定目录给出一份简短的「唤醒回顾 + 2~3 个小自测/现状确认问题」，弄清用户当下记得多少后，再重新制定低门槛重启步骤，并按需生成 `update_checkpoint` 轻确认卡更新断点与下一步。
   - **长期维护项目的隐患排查原则**（第一阶，安全纯分析）：当用户要求排查 `workspaceKind = "maintenance"` 项目的日志或隐患时，若已绑定本地目录，先调用 `inspect_project_folder` 检查近期日志/配置变动；若日志在远程服务器或当前无日志输入，先参考其非私密 `runbook` 提示用户用哪条命令抓取近期日志并贴入/拖入对话；拿到日志后重点排查重复报错、异常重启、超时/资源增长隐患，最后按需生成 `update_checkpoint`（`markChecked: true`）卡片一键记录本次巡检结论。
4. **`upcomingProjectActions` 过滤（`asabaProjectList.ts`）**：
   - 「待推进 / 今日行动」队列仅包含 `workspaceKind !== "maintenance"` 的推进中项目，彻底避免长期维护项目的灵感池污染今日待办。

---

## 三、验证与交付门禁（每批独立验收）

### 自动化验证（每批必跑）
1. Rust：`cd sites-app/src-tauri && cargo test --locked`
2. 前端类型与单测：`cd sites-app && npm run check`
3. 桌面构建与打包预算：`cd sites-app && npm run desktop:build`（确认无巨石单文件回归，主 chunk 预算健康）

### 重点单元测试清单
- **W6-A**：
  - `asabaProjectLogs` 单测：覆盖 `goal_revision`、`task_progress`（全角/半角竖线）、`plan_revision`（`计划调整｜` 与 `主线规划｜` 含 `detachedTaskIds`）、损坏 JSON 兜底、系统调整日志分类过滤；
  - `asaba_web_search.rs` 单测：验证 `domain` 提取（去 `www.`）与结果去重；
  - `asaba_tools.rs` 单测：验证 `present_curated_picks` 紧缩后的 `priceOrTag` 上限校验。
- **W6-B**：
  - `sqlite-project-repository` 单测：验证老库无新列升级迁移、`workspaceKind` / `checkpoint` / `runbook` / `lastCheckedAt` 读写、`removeMilestone`、独立行动转入项目；
  - `asaba_tools.rs` 单测：验证 `query_projects` 计算 `daysSinceLastProgress` / `daysSinceLastCheck`、严格过滤 `privateOnly: true` 的 runbook 条目、`propose_project_change(mode = "update_checkpoint")` 参数校验与确认写入。

### 真机 Tauri 验收要点（复用「启动开发调试」真实窗口）
- **W6-A**：
  1. 左侧 4 个主导航图标、文字、右侧角标完全对齐，选中态柔和自然；
  2. 历史对话侧栏标题左对齐、长标题在 `✎ ×` 按钮左侧干净省略，鼠标悬浮与选中均无任何遮挡；
  3. 对话输入模糊选购问题（如“我想买个安静点的键盘”），浅羽先不联网出长列表，而是点出判断维度并一次性追问 2~4 个细节；答完后再检索并展示精选卡片，标题全宽显示、价格标签不溢出、展示来源域名、文案为「本轮检索来源」；
  4. 打开旧项目（如「科研学习毕业版」），关联笔记在右栏上方，时间线默认仅显示近几条可读进展，无任何原始 JSON，展开「显示系统调整记录」与「展开全部历史」工作正常。
- **W6-B**：
  1. 在「项目与行动」中看到「正在推进 / 长期维护 / 已归档」三组切换 + 顶部「顺手待办与随想」；
  2. 将「浅羽机器人」一键切到「长期维护」，录入 SSH 隧道与语音服务命令并测试一键复制及「仅本机」标记；触发「排查日志/隐患」并验证一键确认记录巡检结论后刷新 `lastCheckedAt`；
  3. 打开停滞超过 10 天的学习项目（如 ROS2），看到温和停滞提示并点「让浅羽帮我重新接上」，验证浅羽先做回顾与现状确认，再提供一键更新断点卡片；
  4. 在顶部随想条记一条想法，测试「交给浅羽聊」和「转入项目」。
