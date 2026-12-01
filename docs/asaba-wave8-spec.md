# Wave 8 · 浅羽原生文件夹挂载、Agent 级只读探索三件套与极简 `+` 输入栏规格

> 定位：面向 Codex 的可执行施工规格（由总设计师 Antigravity 制定，单批一次交付并验收）。
> 核心目标：让浅羽直接基于用户已配置的 DeepSeek 高速 API 拥有类似 DeepSeek Harness 的自主只读目录探索能力（挂载本机目录 → 看目录树 → 关键词检索 → 分段读源码与进度笔记 → 结合档案规划并一键立项绑定目录），不消耗 Codex 额度，同时把输入框左侧按钮收拢为清爽的单个 `+` 菜单。
>
> 红线约束：
> 1. 严守**风格 A** 与 **4 主视图**，不新增侧栏主入口；
> 2. 坚持 **DeepSeek 原生 Tool Calling + 只读全自动 / 写入一键轻确认卡片**，**禁止场景硬编码**；
> 3. **模块化拆分不膨胀巨石单文件**：Rust 侧新拆 `sites-app/src-tauri/src/asaba_tools/folder_explore.rs`，前端 `AsabaComposer.tsx` 保持简洁（弹出菜单可抽子组件或独立样式）；
> 4. **严格本地只读安全边界**：仅允许读取用户显式挂载的会话目录或项目已绑定目录；拦截磁盘根目录、系统目录、敏感凭据目录/文件与符号链接逃逸；立项自动绑定目录时，严禁绑定非本轮用户挂载的任意路径。

---

## 一、W8-1：输入框左侧收拢为单 `+` 弹出菜单 + 会话级文件夹挂载

### 1. 极简 `+` 菜单重构（`AsabaComposer.tsx` + `asaba-shell.css`）
- **现状问题**：输入框左侧并排「📎 附件」「📷 看当前屏」两个文字按钮，占去大量横向空间，导致中间输入框占位文字被迫换行。
- **修改目标**：
  1. 将左侧操作收拢为 **1 个克制的 `+` 图标按钮**（`iconOnly`、`aria-haspopup="menu"`、`aria-expanded`、`aria-label="添加附件或文件夹"`，提示文案 `添加文件、文件夹或截图`）。
  2. 点击 `+` 后在按钮正上方弹出风格 A 轻浮层菜单（`role="menu"`，支持 `Esc` 关闭、点击菜单外部关闭、选中菜单项后自动收起并把焦点还回输入框）：
     - `📎 添加文件 / 图片`：触发 `media.pick()`（附件达到 5 个上限时禁用并标注已满）；
     - `📁 挂载只读文件夹`：触发目录选择（`media.pickFolder()`，若当前会话已挂载则文案显示「更换挂载文件夹」）；
     - `📷 截取当前屏`（仅 Windows Tauri 可用）：触发 `media.capture()`，附小字提示 `Ctrl+Shift+A`；截屏进行中在按钮旁或菜单项内给出清晰状态反馈。
  3. 保持右侧 `🎙 语音` 与 `发送 / 停止` 按钮以及自动增高多行输入、IME 组词保护、`Enter` 发送 / `Shift+Enter` 换行完全不变。

### 2. 会话级只读文件夹挂载与胶囊展示（`useAsabaComposerMedia.ts` + `AsabaShell.tsx` + `useAsabaAgent.ts`）
- **交互语义（与单轮文件附件区分）**：
  - 文件/图片/截图仍是**单轮附件**（发送后随消息清空）；
  - 挂载文件夹是**当前会话的只读工作目录**（多轮追问持续生效，发送消息后**不清空**；切到其他会话各自独立，点击胶囊上的 `×` 卸载）。
- **挂载来源**：
  1. 通过 `+ → 📁 挂载只读文件夹` 调用 Tauri `open({ directory: true, multiple: false, title: "选择供浅羽只读浏览的文件夹" })`；
  2. 若用户直接拖入本地文件夹到对话区，通过后端轻量校验区分文件与目录（或识别目录自动设为当前会话挂载目录，避免把目录当成坏附件报错）。
- **展示样式**：
  - 在输入框上方 `.asaba-v2-attachment-bar` 中，优先展示挂载目录胶囊（风格 A 浅冰蓝微区分，如 `📁 <末级目录名>`，`title` 显示完整路径 + `本会话只读`，右侧带 `×` 卸载按钮），其后并排展示本轮文件/截图附件胶囊。
- **会话记忆**：
  - 后端 `SessionMeta` 新增可选字段 `#[serde(default, skip_serializing_if = "Option::is_none")] workspace_folder: Option<String>`（向后 100% 兼容旧 `sessions.json`），在 `AgentSessionSummary` / `AgentSessionView` 中透出 `workspaceFolder`，切回历史会话时前端自动恢复该会话的挂载目录胶囊（并在后端命令中支持清除挂载目录或每次发送覆盖同步）。

---

## 二、W8-2：Rust 原生 Agent 级只读目录探索三件套（`asaba_tools/folder_explore.rs`）

> 将原散落在 `asaba_tools.rs` 中的 `inspect_project_folder` 及路径安全辅助迁移整合至独立子模块 `sites-app/src-tauri/src/asaba_tools/folder_explore.rs`，统一一套路径安全与敏感文件过滤规则。

### 1. 严格路径隔离与安全过滤
- **授权根解析**：
  - 传入 `projectId` 时：解析该项目的 `bound_repositories` 目录；
  - 省略 `projectId` 时：解析当前会话挂载的 `workspace_folder`（若两者皆无，返回清晰中文提示：`尚未挂载文件夹。请点击输入框左下角「+ → 挂载只读文件夹」，或在项目中绑定本地目录。`）。
- **根目录安全拒绝（防误挂系统盘或隐私根目录）**：
  - 经 `std::fs::canonicalize` 规范化后，必须为真实存在的目录；
  - 拒绝磁盘根目录（如 `C:\`、`D:\`、`/`）及常见系统/敏感根目录（如 `C:\Windows`、`C:\Program Files`、`C:\Program Files (x86)`、用户主目录直接根路径如 `C:\Users\<name>` 本身、`.ssh`、`.aws`、`.gnupg`、`AppData`）。
- **子路径防逃逸与敏感文件排除**：
  - 所有子路径经 `canonicalize` 并验证仍以授权根路径为严格前缀（防 `..` 与符号链接逃逸）；
  - 默认跳过构建/依赖噪音目录：`.git`、`node_modules`、`target`、`build`、`install`、`log`、`dist`、`desktop-dist`、`__pycache__`、`.venv`、`venv`、`.next`、`.cache`、`.pytest_cache`、`.idea`、`.vscode`；
  - 严格屏蔽常见密钥/凭据文件（目录列表、检索与读取三处统一拦截）：`.env`、`.env.*`（`.env.example` / `.env.sample` 除外）、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`id_rsa*`、`id_ed25519*`、`*secret*`、`*credential*`、`*.kdbx`。

### 2. 三把通用只读工具（DeepSeek 原生 Tool Calling）
1. **`list_folder_tree`（递归目录树）**
   - 参数：`projectId?: string`、`subPath?: string`、`maxDepth?: integer`（1~4，默认 3）。
   - 行为：
     - 递归遍历至多 `maxDepth` 层，目录优先、按名称稳定排序，最多返回 `150` 个条目（扫描上限 `1500` 防超巨目录卡顿）；
     - 每条包含：`path`（相对路径，统一 `/` 分隔）、`kind`（`"dir" | "file"`）、`size`（文件字节数，目录可省）、`modifiedAt`（RFC3339 时间）；
     - 若浏览授权根目录且存在 `README.md` / `readme.md`，附带前 `1500` 字符预览；返回 `truncated: bool` 表示是否还有更多条目。
2. **`search_folder_content`（高速全文关键词检索）**
   - 参数：`query: string`（1~120 字符，必填）、`projectId?: string`、`subPath?: string`、`fileExt?: string`（可选扩展名过滤，如 `md`、`cpp`、`py`、`txt`，可带或不带 `.`）。
   - 行为：
     - Rust 原生递归检索（零外部二进制依赖）：忽略大小写匹配 UTF-8 文本文件，跳过排除目录、敏感文件、单文件 `> 512 KiB` 及含 `\0` 的二进制文件，最多扫描 `1200` 个文本文件；
     - 返回最多 `30` 条命中，每条含 `path`、`lineNumber`（1-based）、`line`（裁剪至 ≤ 240 字符的匹配行内容），以及 `scannedFiles` 与 `truncated`。
3. **`read_folder_file`（按行区间分段读取文件）**
   - 参数：`path: string`（相对路径，必填）、`projectId?: string`、`startLine?: integer`（1-based，默认 1）、`maxLines?: integer`（1~260，默认 160）。
   - 行为：
     - 若为 `.docx` 文件：复用现有 DOCX 文本提取（截断至 8000 字符）；
     - 若为普通 UTF-8 文本/代码/Markdown 文件（单文件大小上限放宽至 2 MiB，仅读取指定行段，防止一次性加载超大文件）：返回 `path`、`startLine`、`endLine`、`totalLines`、`hasMore`、`content`（单次返回总字符上限 `8000`，确保不会撑爆上下文）。
4. **向后兼容 `inspect_project_folder`**：
   - 可保留 `inspect_project_folder` 工具名作为轻量兼容（或全部项目提示词切向三件套并在工具层兼容转发），保证已有单元测试与历史习惯零回归；同时更新 `asaba_tools::activity()` 的中文动态胶囊文案：
     - `list_folder_tree` → `"浏览文件夹目录树"`
     - `search_folder_content` → `"检索文件夹内容"`
     - `read_folder_file` → `"读取文件夹文件"`

---

## 三、W8-3：步数放宽、会话上下文透传与立项一键绑定目录

1. **放宽浅羽自主探索步数（`asaba_agent.rs`）**：
   - `MAX_TOOL_ROUNDS`: `6` → `10`
   - `MAX_TOOL_CALLS`: `8` → `16`
   - 同步确保相关单元测试全部通过。
2. **会话目录透传与提示（`asaba_agent.rs` + `asabaAgentApi.ts` + `useAsabaAgent.ts`）**：
   - `asaba_agent_send` 新增可选参数 `workspace_folder: Option<String>`（若传入，先用 `folder_explore::validate_workspace_root` 校验，校验不通过立即返回清晰中文错误而不启动空跑）；
   - 当会话已挂载 `workspace_folder` 时，将目录末级名称及“当前会话已挂载只读文件夹，可直接调用 `list_folder_tree` / `search_folder_content` / `read_folder_file`（无需传 `projectId`）自主了解目录结构和文件”注入本轮上下文提示；
   - 更新 `INSTRUCTIONS`：
     - 当会话已挂载只读目录或项目已绑定目录时，优先调用 `list_folder_tree` 摸清骨架和近期修改文件，再按需用 `search_folder_content` 和 `read_folder_file` 查证进度笔记与关键代码，基于真实内容规划；
     - 若用户提到某个本机路径希望浅羽分析、但当前会话未挂载目录且未命中已绑定项目目录，不要盲猜或编造文件内容，先用一句话引导用户点输入框左下角「`+ → 挂载只读文件夹`」把该目录挂进来。
3. **立项确认卡顺手绑定目录（`asaba_tools.rs` + `asaba-agent-types.ts` + `asabaAgentApi.ts` + `AsabaActionCardView.tsx`）**：
   - `ProjectChange::NewProject` 新增可选 `bound_folder: Option<String>`（`#[serde(default, skip_serializing_if = "Option::is_none")]`）；
   - **严格安全校验**：调用 `propose_project_change(mode = "new_project")` 若传入 `boundFolder`，Rust 后端必须校验其经 `canonicalize` 后**严格等于当前会话挂载的 `workspace_folder`**（或允许模型传 `bindMountedFolder: true` 由后端自动填入已校验的会话目录——推荐使用 `bindMountedFolder: boolean` 布尔开关由后端填入真实路径，彻底杜绝模型幻觉或伪造路径！）；
   - 生成的 `ProjectProposal` 卡片中展示 `boundFolder` 软提示条（`同时绑定本地目录：D:\ROS`）；
   - 用户点击「一键加入「项目与行动」」落库成功后，前端 `persistAsabaAction` 自动调用 `companionApi.bindRepository(persistedRef.id, boundFolder)` 完成绑定（若绑定偶发失败不回滚已建项目，给出明确提示即可）。

---

## 四、验证与交付门禁

### 自动化验证（全部必跑）
1. `cd sites-app/src-tauri && cargo test --locked`
2. `cd sites-app && npm run check`
3. `cd sites-app && npm run desktop:build`

### 重点单元测试清单
- **`folder_explore.rs` Rust 单测**：
  - 根目录安全拒绝（盘符根、系统目录、不存在路径、普通文件当目录）；
  - 符号链接逃逸与 `..` 路径遍历拦截；
  - 噪音目录（`build/`、`node_modules/`、`.git/`）与敏感文件（`.env`、`*.key`、`id_rsa`）在 tree / search / read 三处均被排除；
  - `list_folder_tree` 深度控制、排序、`truncated` 与 `README.md` 预览；
  - `search_folder_content` 大小写无关匹配、扩展名过滤、跳过二进制文件与超限文件；
  - `read_folder_file` 按 `startLine` / `maxLines` 分段读取、`totalLines` 与 `hasMore` 计算。
- **`asaba_tools.rs` & `asaba-agent.test.ts` 单测**：
  - `propose_project_change(new_project)` 开启 `bindMountedFolder: true` 时在有挂载目录下自动携带规范路径、无挂载目录时报错拒绝；
  - 确认写入新项目后自动触发目录绑定回调（及绑定失败时不吞项目创建成功状态）。
- **前端组件/Hook 单测**：
  - `useAsabaComposerMedia` / 会话挂载目录：按 `sessionId` 隔离、发送消息不清空挂载目录、卸载目录生效。

### 真机 Tauri 验收要点（复用「启动开发调试」真实窗口）
1. 输入框左侧仅见清爽的单个 `+` 按钮，占位提示单行舒展不折行；点击 `+` 向上弹出「添加文件 / 图片」「挂载只读文件夹」「截取当前屏」三项，按 `Esc` / 点外部正常关闭；
2. 点击 `+ → 挂载只读文件夹` 选择真实目录（如 `D:\ROS`），输入框上方出现目录胶囊；发送“帮我看看这个目录里的学习进度并规划一下秋招学习路线”，观察工具动态依次自动调用 `list_folder_tree` → `search_folder_content` / `read_folder_file` 并基于真实文件内容回复；
3. 第二轮继续追问时确认 `D:\ROS` 仍保持挂载；点 `×` 后解除挂载；
4. 让浅羽基于该目录生成立项建议卡，确认卡片显示「同时绑定本地目录」，一键确认后到「项目与行动」核对新项目已自动绑定该本地目录。
