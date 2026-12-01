# Wave 5 · 真实使用体验精修与独立多会话工程规格

> 定位：面向 Codex 的可执行施工规格（由总设计师 Antigravity 基于真实使用反馈与源码定位制定）。
> 原则：严守风格 A（暖象牙纸底 `#f8f6f2`、柔和细边 `#e6e0d6`、浅羽冰蓝 `#4b7bec`、暖金微点缀 `#d99b43`）、不膨胀巨石单文件（`AsabaShell.tsx`、`ArticleEditor.tsx` 仅做薄接入）、不破坏 `mind-garden.db` 与现有 `sessions.json` 兼容、不新增场景硬编码。

---

## 执行批次划分

建议按 **W5-A → W5-B** 两批交付与独立验收，每批均可独立跑通自动化检查并在 Tauri 真机验收：

- **W5-A · 高频体验与稳定性急救包**（输入框自动增高、笔记编辑区视觉贴边修复、长图限高与灯箱预览、SSE 流式响应上限修复、笔记切页保活与草稿防丢）
- **W5-B · 独立多会话与可折叠历史侧栏**（Rust 会话列表/重命名/删除接口、防串流事件隔离、对话中枢可折叠历史侧栏、项目专属会话直连）

---

## 一、W5-A：高频体验与稳定性急救包

### A1. 对话输入框自动增高与多行对齐（`AsabaComposer.tsx` + `asaba-shell.css`）
- **现状问题**：`AsabaComposer.tsx` 的 `<textarea rows={1} className="asaba-v2-input" />` 高度固定，输入超过 1 行文字时顶部文字被裁切、出现原生上下小箭头。
- **修改目标**：
  1. 在 `sites-app/desktop/v2/AsabaComposer.tsx` 中为 `textarea` 添加 `ref` 与 `useLayoutEffect`：每次 `input` 变化时先将 `height` 复位为 `"auto"`，再按 `Math.min(el.scrollHeight, 168)` 写入高度（约 1~7 行平滑增高）；当内容超出 `168px` 时 `overflow-y: auto` 启用细滚动条，未超出时 `overflow-y: hidden`（不显示多余滚动条）。发送/清空后自动回弹回单行高度。
  2. 在 `sites-app/desktop/styles/asaba-shell.css` 中：
     - `.asaba-v2-composer` 改为 `align-items: flex-end;`（或单行时按钮与文本基线自然居中、多行时按钮稳稳贴齐底边）。
     - `.asaba-v2-input` 设置 `min-height: 28px; max-height: 168px; scrollbar-width: thin; box-sizing: border-box;`。
  3. 不影响 `Enter` 发送、`Shift+Enter` 换行、IME 组词保护与拖拽附件逻辑。

### A2. 笔记编辑区左侧双层贴边与圆角打架修复（`asaba-notes.css`）
- **现状问题**：旧样式 `.document-stage .immersive-editor .editor-paper` 自带 `border`、`border-radius: 16px`、白底与阴影，而 `sites-app/desktop/v2/asaba-notes.css` 覆写了 `padding: clamp(12px, 2.5vw, 30px) 2px;`，导致内部带 `14px` 圆角的 `.editor-rich-surface` 和标题几乎顶死在外层边框上，左侧形成难看的双层错位贴边。
- **修改目标**：
  1. 仅作用于新主台 `.asaba-note-editor.document-stage .immersive-editor .editor-paper`（不影响传统工作台旧样式）：
     - 去掉外层 `.editor-paper` 多余的卡片外壳：`border: 0; border-radius: 0; background: transparent; box-shadow: none; backdrop-filter: none;`；
     - 设置清爽的呼吸内边距（如 `padding: 14px 4px 36px;`），确保内部 `.editor-rich-surface`、`.editor-body`、`.editor-live-preview` 和右侧 `.new-note-metadata` 各自保持干净的单层圆角白卡（`border: 1px solid var(--v2-border); border-radius: 14px; background: var(--v2-surface);`），聚焦光晕（`box-shadow: 0 0 0 3px ...`）不被任何外框裁切。
  2. 检查 `.asaba-note-editor .editor-title` 与 `.markdown-toolbar` 在暖象牙背景 `--v2-bg` 下的对比度与分隔线色值，统一使用 `--v2-border` 与 `--v2-ink`。

### A3. 笔记内超长图片编辑态限高与点击灯箱查看原图
- **现状问题**：`.editor-rich-surface img` 仅有 `max-width: 100%; height: auto;`，粘贴超长竖图后会直接撑爆整个编辑视口，难以在图片下方继续敲字。
- **修改目标**：
  1. **编辑态图片限高（无损原图与 Markdown）**：
     - 在 `sites-app/desktop/v2/asaba-notes.css`（及必要处 `notes-final.css` 对应作用域）中约束：
       ```css
       .asaba-note-editor .editor-rich-surface img,
       .asaba-note-editor .editor-live-preview img {
         display: block;
         max-width: 100%;
         max-height: 280px;
         width: auto;
         height: auto;
         object-fit: contain;
         margin: 10px 0;
         border: 1px solid var(--v2-border);
         border-radius: 10px;
         background: var(--v2-soft);
         cursor: zoom-in;
       }
       ```
     - 阅读态 `.asaba-note-document img` 增加 `max-height: 70vh; width: auto; max-width: 100%; object-fit: contain; border-radius: 10px; cursor: zoom-in;`（保证长图既不爆屏又保留良好阅读比例）。
     - **严禁**修改持久化 Markdown 内容或破坏 `attachment://` 附件原图尺寸。
  2. **独立轻量灯箱组件 `sites-app/desktop/v2/AsabaImageLightbox.tsx`**：
     - 接收 `{ src: string; alt?: string } | null` 与 `onClose: () => void`。
     - 使用 `role="dialog" aria-modal="true"` 居中渲染，支持：长图在弹窗内自由滚轮滚动查看完整清晰度、右上角关闭按钮、点击遮罩关闭、`Esc` 键关闭。
     - 接入两处：
       - `ArticleEditor.tsx`：在 `.editor-rich-surface`（或外层容器）监听图片点击（`event.target instanceof HTMLImageElement` 且 `src` 非空且非 `transparentEditorPixel`）时打开灯箱（不改变 `contentEditable` 里的 DOM，不影响退格删除图片）。
       - `AsabaNotesPane.tsx` 的阅读态 `.asaba-note-document`：同样支持点击图片打开原图灯箱。

### A4. 修复 `DeepSeek 流式响应过长。` 误杀（`sites-app/src-tauri/src/asaba_agent.rs`）
- **现状问题**：`MAX_STREAM_BYTES = 256 * 1024` 统计的是 SSE 原始网络字节数。由于每个 token 携带完整 JSON envelope（约 220~350 B），加之推理模型会输出 `reasoning_content`，正常 800~1500 字的回复就会突破 256 KiB 被硬中断并报错。
- **修改目标**：
  1. 区分两层安全上限：
     - `MAX_STREAM_WIRE_BYTES: usize = 4 * 1024 * 1024`（4 MiB，防网络流异常 OOM）；
     - `MAX_STREAM_CONTENT_BYTES: usize = 512 * 1024`（512 KiB，校验解码后的 `self.text.len() + self.reasoning.len()` + 工具参数总长）。
  2. 若单轮 SSE 在已接收部分正文后中途发生非取消错误（例如达到模型 `length` 上限或网络中断），尽量保留已收到的 `assistant_text` 以便用户能看到已输出内容并结合 `error` 提示重试，而不是变成空框红字（仅保留本次运行已累积正文，不破坏失败状态标记 `RunStatus::Failed`）。
  3. 补充 Rust 单元测试：
     - 构造超过 256 KiB（例如 ~320 KiB）原始 SSE 帧但有效正文正常的流，验证 `StreamDecoder` 正常完成；
     - 构造超过 `MAX_STREAM_WIRE_BYTES` 或 `MAX_STREAM_CONTENT_BYTES` 的流，验证仍按预期安全拦截并返回明确错误。

### A5. 笔记编辑切页保活与本地草稿自动防丢
- **现状问题**：
  1. `AsabaShell.tsx` 用 `{!lifeView && tab === "memory" && <AsabaNotesPane ... />}` 条件渲染，切去其他 Tab 或生活模块会直接卸载 `AsabaNotesPane`，编辑中的 `draft` 瞬间丢失；
  2. 侧栏点击「▤ 笔记与资料」调用 `setNoteFocusId(null)`，而 `AsabaNotesPane` 的 `useEffect` 在 `initialNoteId === null` 时会直接 `setDraft(null)`。
- **修改目标（三层防护）**：
  1. **Tab 保活（不破坏懒加载首屏预算）**：
     - 在 `AsabaShell.tsx` 增加 `notesMounted` 状态（首次进入 `tab === "memory"` 或通过项目跳转打开笔记时置为 `true`）；挂载后改用外层容器 `hidden={Boolean(lifeView) || tab !== "memory"}` 控制显示隐藏，不再卸载 `<AsabaNotesPane />`。
     - 左侧导航「▤ 笔记与资料」点击时：若当前正在编辑草稿，保留编辑态而不清空 `draft`（仅在当前不在编辑态时正常回到笔记列表）；同时当存在未保存编辑草稿时，导航项「▤ 笔记与资料」右侧显示一个克制的暖金小圆点/轻提示（如 `草稿`），提醒用户有未保存笔记。
     - 当用户从「项目与行动」点击另一条具体笔记 `onOpenNote(id)` 且当前 `AsabaNotesPane` 处于有未保存改动的编辑态时：先将当前编辑草稿写入本地草稿存储（不丢失），再打开目标笔记并轻提示「原笔记草稿已暂存」。
  2. **本地草稿持久化模块 `sites-app/desktop/v2/asabaNoteDraftStorage.ts`**：
     - 提供干净的纯函数工具（带单元测试）：`saveNoteDraft(draft, baseline)`、`loadNoteDraft(key)`、`listNoteDrafts()`、`clearNoteDraft(key)`、`isNoteDraftDirty(draft, baseline)`。
     - Key 规则：编辑已有笔记按 `note:${draft.id}`，新建笔记按 `note:__new__`；存储到 `localStorage`（带版本号与容量异常保护，单条异常不影响主流程）。
     - 在 `AsabaNotesPane.tsx` 中：
       - 编辑态下对 `draft` 做 500ms 防抖自动写入 `localStorage`（仅当相对基线有实质改动时）；
       - 点击「保存」成功后立即清除对应本地草稿；
       - 重新打开应用后进入「笔记与资料」：
         - 若存在未保存的本地草稿，在笔记画廊顶部展示一条克制的暖色提示条（显示草稿标题与时间，提供「继续编辑」和「丢弃草稿」两个按钮）；
         - 若用户直接打开某篇恰有未保存草稿的已有笔记，在阅读页顶部同样提供「恢复上次未保存编辑 / 丢弃草稿」轻提示，不静默覆盖也不无故丢弃。
  3. **取消编辑误点保护**：
     - 在 `AsabaNotesPane.tsx` 中点击编辑器的「← 取消」时，若 `isNoteDraftDirty(draft, baseline)` 为真，通过现有 `useConfirmDialog` 弹出轻确认（「放弃本次未保存的修改？」确认后清除本地草稿并退出；未修改则直接退出不打扰）。

---

## 二、W5-B：独立多会话与可折叠历史侧栏

### B1. 后端会话元数据与管理命令（`sites-app/src-tauri/src/asaba_agent.rs` + `lib.rs`）
- **兼容原则**：继续存储在现有 `sessions.json`（上限 8 MiB），**向后 100% 兼容**旧文件结构（新增字段全部 `#[serde(default)]`）。
- **数据结构演进**：
  - 在 `Sessions` 中新增可选元数据映射：
    ```rust
    #[derive(Clone, Default, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SessionMeta {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_title: Option<String>,
    }

    #[derive(Clone, Default, Deserialize, Serialize)]
    struct Sessions {
        runs: Vec<StoredRun>,
        #[serde(default, skip_serializing_if = "HashMap::is_empty")]
        meta: HashMap<String, SessionMeta>,
    }
    ```
  - 将全局 `MAX_RUNS` 从 `128` 放宽至 `512`（单次请求发给模型的上下文窗口仍保持最近 `8` 轮，确保省 token）。
  - 退休淘汰旧 `run` 时，如果某个 `session_id` 已无任何 `run`，顺便清理其残留 `meta`。
- **新增 / 扩展 Tauri 命令**（全部调用 `allow_window(window.label())?` 并在 `lib.rs` 注册）：
  1. `asaba_agent_list_sessions` → 返回 `Vec<AgentSessionSummary>`，按最后活跃时间 `updatedAt` 倒序排列：
     ```rust
     #[derive(Serialize)]
     #[serde(rename_all = "camelCase")]
     pub(crate) struct AgentSessionSummary {
         session_id: String,
         title: String,           // 优先 meta.title，否则取该会话首条 run.input 去空白换行后裁剪约 24 字符
         project_id: Option<String>,
         project_title: Option<String>,
         turn_count: usize,
         running: bool,
         created_at: String,
         updated_at: String,
         preview: String,         // 最后一条输入或回复的短预览（约 40 字符）
     }
     ```
  2. `asaba_agent_rename_session(session_id: String, title: String)` → 校验 `validate_session_id`、标题裁剪去控制字符（1~60 字符），更新 `store.meta`。
  3. `asaba_agent_delete_session(session_id: String)` → 若该会话正在运行（`active` 存在），先拒绝或返回明确提示「该对话正在生成中，请先停止再删除。」；否则删除该 `session_id` 下的所有 `runs` 及 `meta`（若存在未确认的后台 Codex 正在跑，允许删除记录或给出温和提示，避免破坏运行态）。
  4. `asaba_agent_send` 增加可选参数 `project_id: Option<String>`、`project_title: Option<String>`（均默认 `None`，保持现有调用兼容）：当传入时自动记录到 `store.meta[session_id]`，方便项目专属会话自动带项目标识。
  5. **事件携带 `session_id`**：在 `AgentEvent` 的 `State`、`ToolActivity`、`Delta`、`ActionCard`、`Done`、`Error` 中补充 `session_id: String` 字段，使前端能 100% 精确隔离多会话流式事件，杜绝切会话后串流或错乱 mood！

### B2. 前端多会话状态管理与防串流（`useAsabaAgent.ts` + `asabaAgentApi.ts` + `asaba-agent-types.ts`）
- **修改目标**：
  1. `asaba-agent-types.ts` 与 `asabaAgentApi.ts` 同步新增 `AgentSessionSummary`、`listSessions()`、`renameSession(sessionId, title)`、`deleteSession(sessionId)`，以及 `send` 的可选 `{ model, projectId, projectTitle }`。
  2. `useAsabaAgent.ts` 扩展能力：
     - 维护 `sessions: AgentSessionSummary[]` 列表与 `refreshSessions()`（初始化加载、发消息后、run 完成/失败后、重命名/删除后自动刷新）。
     - 提供 `selectSession(id: string)`：切换 `sessionId`、同步 `localStorage`、清空当前工具活动条并加载目标会话历史。**允许在后台有其它会话正在生成时自由切换到另一个会话继续聊天**（`busy` 改为按**当前选中会话**是否有 running run 判断，不再把整个应用锁死！）。
     - 提供 `openProjectSession(project: { id: string; title: string })`：约定稳定会话 ID `project:${project.id}`，自动切入或复用该项目专属会话，并缓存待绑定项目元信息以便发送首条消息时写入 `meta`。
     - 提供 `renameSession(id, title)`、`deleteSession(id)`（若删除的是当前会话，自动切换到最新一条剩余会话或新建空白会话）。
     - **严格防串流**：事件监听回调对 `state`、`tool_activity`、`delta`、`action_card`、`done`、`error` 统一校验 `event.sessionId === sessionRef.current`：
       - 属于当前会话：实时更新流式正文、卡片与状态；
       - 属于后台其它会话：不污染当前界面流，仅在 `done` / `error` 时静默调用 `refreshSessions()` 更新侧栏状态点。
  3. 同步核查桌宠窗口 `CompanionRoot.tsx`：确保兼容 `useAsabaAgent` 的新返回值与 `sessionId` 同步，不产生多余 UI 或报错。

### B3. 可折叠历史会话侧栏 UI（新建 `AsabaSessionSidebar.tsx` + `asaba-sessions.css`）
- **位置与布局（克制、不破坏 4 主视图）**：
  - **仅在「✦ 浅羽对话中枢」视图内**，紧贴主导航栏右侧、对话流左侧嵌入可折叠历史会话侧栏（宽约 `236px`，样式遵循风格 A：底色 `var(--v2-soft)` / 细右边框 `1px solid var(--v2-border)`）。
  - 展开/收起状态持久化到 `localStorage`（如 `asaba.sessions.rail.open.v1`）：宽屏（`>= 1100px`）默认展开，窄屏（`< 1100px`）默认收起并在展开时以轻量覆盖抽屉形式滑出，绝不把中间聊天区挤成细条。
  - 在「浅羽对话中枢」顶栏左侧放一个简洁的侧栏切换按钮（如 `◧ 历史对话` / 图标按钮），让用户随时一键收起进入沉浸单栏，或展开快速切换。
- **侧栏内容与交互**：
  - 顶部：「+ 新对话」主动作按钮（点击立刻开启空白独立会话并聚焦输入框）。
  - 列表区（按最近活跃倒序滚动）：
    - 若当前是尚未发过消息的新空白会话，顶部可轻显示一条临时态「新对话（当前）」或高亮「+ 新对话」状态；
    - 每条历史会话显示：
      - 会话标题（单行省略，`title` 完整展示）；
      - 若关联了项目，显示极轻的冰蓝小徽章（如 `◈ 项目名`）；
      - 次要元信息：轮数 + 简短时间（如 `今天 14:20` / `昨天` / `11-20`）；若正在生成中，显示冰蓝脉冲小点；
      - 悬停或选中时显示极轻的「重命名（就地小输入框，Enter 确认 / Esc 取消）」与「删除（走 `useConfirmDialog` 确认）」按钮。
  - 空态：无历史会话时显示一句安静提示「每次新对话上下文完全独立，讨论项目与日常随问互不打扰。」
- **项目入口打通（`AsabaShell.tsx`）**：
  - 在「项目与行动」列表卡和项目详情 `AsabaProjectPanel` 点击「问浅羽」或「结合本地文件夹分析」时，先调用 `agent.openProjectSession(project)` 再发送消息并切回「浅羽对话中枢」，使同一项目的多次追问天然复用独立专属会话！

---

## 三、验证与交付要求

### 自动化检查（每批必须全绿）
1. Rust：`cargo test --locked`（在 `sites-app/src-tauri` 运行，覆盖 SSE 流上限新测试、会话列表/重命名/删除与 `sessions.json` 向后兼容测试）。
2. 前端与类型：`npm run check`、`npm run test`（覆盖 `asabaNoteDraftStorage` 单测及输入框/会话相关逻辑测试）。
3. 桌面构建：`npm run desktop:build`（确认懒加载 chunk 预算不被破坏、无新增大包打入初始包）。

### 真实 Tauri 应用手测清单（主台与桌宠）
- [ ] **W5-A-1**：对话输入框连续输入 5 行以上长文本，输入框平滑撑高且全部可见；输入超 7 行出现细滚动条；发送后立即回弹单行。
- [ ] **W5-A-2**：新建/编辑笔记时，左侧无双层贴边与圆角错位，聚焦正文框光晕完整不被裁切。
- [ ] **W5-A-3**：粘贴超长竖图进笔记，编辑框内缩略限高显示且下方可直接流畅敲字；点击图片弹出原图灯箱可滚轮完整查看，`Esc` 关闭；保存后阅读页图片清晰无损。
- [ ] **W5-A-4**：向浅羽发起需要详细长回复或推理模型回复的问题（如选购推荐/长方案），完整接收回复不再误报 `DeepSeek 流式响应过长。`。
- [ ] **W5-A-5**：笔记编辑中输入内容后切去「浅羽对话中枢」/「项目与行动」/「日历与早报」再切回，未保存内容完好保留；关闭重启应用后再打开笔记页仍可看到草稿恢复入口；点取消有未保存改动时弹出确认框。
- [ ] **W5-B-1**：对话中枢左侧可一键展开/收起历史会话侧栏；点「+ 新对话」聊杂事后可随时切回旧会话，确认两边上下文完全独立。
- [ ] **W5-B-2**：在「项目与行动」点某项目「问浅羽」，自动进入带项目徽章的专属会话；再次从该项目发问复用同一会话。
- [ ] **W5-B-3**：会话 A 正在流式生成时切去会话 B 浏览或发送新消息，不串流、不报错；重命名与删除会话重启后持久化生效；桌宠窗口对话仍正常。
