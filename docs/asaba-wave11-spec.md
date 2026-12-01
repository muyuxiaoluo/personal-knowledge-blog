# 浅羽（Asaba）Wave 11 工程施工规格：缓存前缀保护与上下文扩容、每轮费用透明化及整理续聊链收纳

> 本规格由总设计师（Antigravity）起草，供 Codex 工程落地与自动化验收。
> 遵循红线：严格保持 DeepSeek Thinking + Tool Calling 协议兼容（不触发 400）、严防巨石单文件、100% 兼容历史 `sessions.json` 与 `mind-garden.db`、保持风格 A 克制排版。

---

## 一、背景与目标

基于 DeepSeek-V4.1-Flash / DeepSeek-V4-Pro 已具备 **1M 上下文窗口**、**硬盘缓存命中价便宜 50 倍（空闲 ¥0.02 vs 未命中 ¥1.00 / 百万 tokens）** 且缓存通常可保留 **数小时至数天** 的特性，本 Wave 解决真实使用中的三大痛点：

1. **W11-A · 前缀缓存保护与 1M 时代阈值扩容**：根治跨午夜日期变动与 4 小时自动折叠导致的“自毁前缀缓存”，安全精简无工具调用回复的旧思考链，并将软提醒与硬兜底线调整至 1M 模型甜点区。
2. **W11-B · 每轮透明显示估算参考费**：前端按 DeepSeek 官方人民币峰谷定价表，在每轮底部与逐次请求明细中直接展示估算费用（如 `约 ¥0.005`），消费一目了然。
3. **W11-C · 整理续聊自动生成简短主题名 + 左侧栏旧档折叠收纳**：整理交接时零额外请求顺手生成 6~14 字精炼标题；左侧历史侧栏以最新续接会话为主条目，将被整理的旧会话按整理链自动折叠收纳在其下方，既清爽又可随时展开溯源。

---

## 二、W11-A：前缀缓存保护与上下文扩容

### 2.1 动态日期移出 System Prompt 头部（根治跨 0 点炸缓存）
- **修改 `sites-app/src-tauri/src/asaba_agent/context.rs` 与 `asaba_agent.rs`**：
  - `workspace_context_with_handoff` **不再写入** `当前本地日期：{date}（周{weekday}）...`，确保会话建立后两条 System 消息（`INSTRUCTIONS` + `workspace`）**跨天、跨周 100% 字节不变**。
  - 在 `StoredRun` 新增向后兼容字段：
    ```rust
    #[serde(default, skip_serializing_if = "Option::is_none")]
    local_date: Option<String>, // 如 "2026-11-29（周日）"
    ```
  - 新建 run 时写入当前本地日期字符串；`StoredRun::user_message()` 在 `local_date` 非空时，将其以确定性格式附在当轮用户消息末尾（如 `\n\n[本地日期：2026-11-29（周日）]`）。历史旧记录 `local_date` 为 `None` 时保持原样，不破坏历史兼容。
  - 这样当轮模型依然准确知道“今天是哪天”，而该轮沉淀进历史后字节永久固定，跨午夜继续聊**前缀缓存 0 损耗**。

### 2.2 取消 4 小时冷折叠 + 安全清理非工具回复的旧思考链 + 扩容兜底线
- **移除 `fold_cold_traces`（4 小时自动折叠）**：
  - DeepSeek 官方硬盘缓存常可保留数小时至数天；睡一觉超过 4 小时由客户端主动改写旧轮次会直接摧毁服务端仍存活的缓存。移除 4 小时冷折叠逻辑，坚持活跃对话 **Append-Only（只追加、不中途改写前缀）**。
- **跨轮安全剥离规则（严守 DeepSeek Thinking + Tool Calling 协议，防 400）**：
  - **带 `tool_calls` 的历史 `assistant` 消息**：当开启 Thinking 模式时，**必须保留其 `reasoning_content`**（DeepSeek 官方规定带 `tools` 参数且开启 Thinking 时，缺失 `tool_calls` 对应 `reasoning_content` 会返回 `400 Bad Request`）。
  - **不含 `tool_calls` 的最终 `assistant` 回复消息**：跨轮次（已结束沉淀为历史时）一律剥离 `reasoning_content`（不占存储也不增加无关载荷）。
- **扩容后台硬兜底线与前端软提醒线**：
  - `context.rs`：`HISTORY_BYTES` 从 `220 * 1024` 调整为 **`640 * 1024`**（约 200k tokens），仅作为极端超长对话的最后保险丝，平时正常聊天绝不中途改写前缀。
  - [asabaSessionHandoff.ts](file:///d:/Personal%20Blog/sites-app/desktop/v2/asabaSessionHandoff.ts)：
    - `ASABA_HANDOFF_SOFT_TOKENS` 从 `40_000` 调整为 **`100_000`**；
    - 改进「暂不」逻辑：记录用户点击「暂不」时的上下文 token 数（`dismissedAtTokens`），点击「暂不」后不再每一轮重复弹出，仅当上下文**再增长至少 `50_000` tokens**（例如 100k → 150k → 200k）时才再次温和提醒。

---

## 三、W11-B：每轮透明显示估算参考费

### 3.1 新建独立前端费率估算模块
- **新建 `sites-app/desktop/v2/asabaUsageCost.ts`**（不把定价计算堆进 `AsabaUsageFooter.tsx`）：
  - 内置 DeepSeek 官方人民币峰谷价目表（单位：元 / 百万 tokens，依据 `api-docs.deepseek.com`）：
    - `deepseek-flash`（含别名 `deepseek-v4-flash`）：
      - 空闲时段：命中 `0.02` / 未命中 `1.00` / 输出 `4.00`
      - 高峰时段：命中 `0.04` / 未命中 `2.00` / 输出 `8.00`
    - `deepseek-v4-pro`（含别名 `deepseek-pro`）：
      - 空闲时段：命中 `0.15` / 未命中 `4.50` / 输出 `13.50`
      - 高峰时段：命中 `0.30` / 未命中 `9.00` / 输出 `27.00`
  - **北京时间（UTC+8）峰谷判定**（按该轮 `createdAt` 时间戳计算）：
    - 高峰时段：周一至周五（不含周六日）`09:00–12:00` 及 `14:00–18:00`（北京时间）；其余为空闲时段（法定节假日若无本地日历表可按工作日保守估，并在 tooltip 注明「按官方峰谷价估算，不含联网工具费」）。
  - **计算公式**：
    - `missTokens = Math.max(0, promptTokens - (cacheHitTokens ?? 0))`
    - `costCny = (hitTokens * hitRate + missTokens * missRate + completionTokens * outRate) / 1_000_000`
  - **格式化规则**：
    - 未知模型或非 DeepSeek 官方 Base URL 时返回 `null`（自动隐藏费用，不误导）；
    - 小于 `¥0.001` 显示 `约 <¥0.001`，小于 `¥0.1` 保留 3 位小数（如 `约 ¥0.005`），`¥0.1` 及以上保留 2 位小数（如 `约 ¥0.12`）。

### 3.2 接入 [AsabaUsageFooter.tsx](file:///d:/Personal%20Blog/sites-app/desktop/v2/AsabaUsageFooter.tsx)
- 传入 `createdAt?: string` 与 `officialProvider?: boolean`（默认依据当前 provider 是否为官方 DeepSeek 地址，或仅当模型匹配内置费率表时展示）；
- 折叠摘要行末尾追加：`· 约 ¥0.005`（悬停 `title` 说明：`"按 DeepSeek 官方峰谷参考价估算（空闲/高峰），不含联网工具费用"`）；
- 展开后的 `CallUsageRow` 逐次请求明细行也同步显示单次估算费，让用户一眼看出哪一步未命中或输出花掉了钱。

---

## 四、W11-C：整理续聊自动精炼命名 + 左侧栏旧档折叠收纳

### 4.1 整理交接时顺手生成简短主题名（零额外请求）
- **修改 `sites-app/src-tauri/src/asaba_agent/handoff.rs`**：
  - 在 `PROMPT` 开头增加一行极简输出约定：第一行固定输出 `标题：<6~14字中文简短主题名>`（不带书名号或括号），空一行后再输出原有的四节 Markdown 交接简报。
  - 在 `prepare_destination` / `finalize_brief` 中解析第一行 `标题：`（兼容中文冒号/英文冒号与首行 `# `）：
    - 若解析出合法短标题（清洗控制字符后 2~24 字），直接作为新续接会话的 `title`，并将该行从 `handoff_brief` 正文中剥离（保持简报干净）；
    - 若模型偶发未按格式输出标题，平滑回退到旧逻辑 `continuation_title(...)`，绝不导致整理失败。

### 4.2 后端透出 `sourceSessionId`
- **修改 `sites-app/src-tauri/src/asaba_agent/sessions.rs` 与 `sites-app/app/asaba-agent-types.ts`**：
  - `AgentSessionSummary` 新增可选字段：
    ```rust
    #[serde(skip_serializing_if = "Option::is_none")]
    source_session_id: Option<String>,
    ```
  - 前端 `AgentSessionSummary` 同步补充 `sourceSessionId?: string;`。

### 4.3 左侧历史侧栏「整理链」自动折叠收纳
- **新建独立纯函数模块 `sites-app/desktop/v2/asabaSessionChains.ts`**（不把复杂树/链计算塞进 `AsabaSessionSidebar.tsx`）：
  - 输入扁平的 `AgentSessionSummary[]`（已按 `updatedAt` 降序），根据 `sourceSessionId` 构建整理链分组：
    - 若旧会话 A 被某个仍然存在的会话 B 引用为 `sourceSessionId`（且无环防死循环），则 A 归入 B 所在链条的 `archived: AgentSessionSummary[]`（支持多级链 `A → B → C`，C 为主条目，`archived` 按时间倒序收纳 `[B, A]`）；
    - 若同一个旧会话 A 被分叉整理出多个续接会话（B1、B2），按最新活跃的那个认领，其余不重复丢失；
    - 若用户删除了主续接会话 C，由于 C 不再存在，B 自动重新浮出成为主条目（A 仍折叠在 B 下），**零数据丢失**。
- **更新 [AsabaSessionSidebar.tsx](file:///d:/Personal%20Blog/sites-app/desktop/v2/AsabaSessionSidebar.tsx) 与 `asaba-sessions.css`**：
  - 主列表默认只展示各条链的最新主会话（彻底消除重名冗余）；
  - 当某主会话的 `archived.length > 0` 时，在条目下方渲染一个极轻的风格 A 折叠开关（如 `↳ 1 段已整理旧档 ▾` / `收起旧档 ▴`）；
  - **自动展开当前正在查看的旧档**：如果用户通过交接简报里的「回看原对话」跳转到了某条旧档，对应链条自动展开并高亮该旧档条目；
  - 展开后的旧档条目采用轻缩进 + 次级柔和底色，依然支持点击回看、重命名与删除。

---

## 五、验收标准与测试清单

### 自动化检查
1. `cargo test --locked`（`sites-app/src-tauri`）：
   - `context.rs`：验证 `workspace_context_with_handoff` 不含动态日期且跨天字节恒定；验证 `local_date` 固定写入 `user_message` 且历史无 `local_date` 兼容；验证移除 4 小时冷折叠后历史不被改写；验证 Thinking 模式下带 `tool_calls` 的 `reasoning_content` 仍完整保留、不含 `tool_calls` 的最终回复 `reasoning_content` 被安全剥离；验证 `HISTORY_BYTES = 640 * 1024`。
   - `handoff.rs`：验证从交接输出首行正确解析并剥离 `标题：...`，以及模型未输出标题时的平滑回退。
   - `sessions.rs`：验证 `AgentSessionSummary` 正确透出 `sourceSessionId`。
2. `npm run check`（`sites-app`）：
   - 新增 `asabaUsageCost.ts` 单元测试：覆盖 `deepseek-flash` / `deepseek-v4-pro` 空闲与高峰时段计算、缓存命中/未命中拆分、未知模型返回 `null`、格式化边界。
   - 新增 `asabaSessionChains.ts` 单元测试：覆盖单级整理 `A → B`、多级整理 `A → B → C`、删除最新主会话后旧档自动浮出、防环与缺失源 ID 安全处理。
   - 更新 `asabaSessionHandoff.ts` 单元测试：验证 `100k` 软阈值与点击「暂不」后每增 `50k` 再次提醒。
3. `npm run desktop:build`（`sites-app`）：确认构建通过。

### 真机交互验收（Tauri 桌面应用）
1. 连续多轮对话（含联网检索与思考档位）→ 每轮底部清晰显示 `约 ¥0.00x`，展开可看逐次请求参考费；40k~95k 期间不再过早弹黄条打扰。
2. 点击「整理续聊」→ 新会话自动获得 6~14 字简短主题名，左侧栏只显示该主会话，下方带 `↳ 1 段已整理旧档 ▾`，展开可回看原 7 轮对话。
3. 点击交接简报中的「回看原对话」→ 左侧栏对应旧档自动展开并高亮，删除续接会话后旧档自动恢复到主列表。
