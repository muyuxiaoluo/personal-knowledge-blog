# 浅羽（Asaba）Wave 10 工程施工规格：对话可视化双引擎（安全 SVG 示意图 + 通用搜图与精选配图）

> 本规格由总设计师（Antigravity）起草，供 Codex 工程落地与自动化验收。
> 遵循红线：通用只读 Tool Calling（不写死电商/购物场景）、严防巨石单文件、不污染 `sessions.json` 与 `mind-garden.db` 兼容、保持风格 A 克制排版。

---

## 一、目标与拆解

解决对话中“纯文字看商品没画面感、看空间结构/尺寸对比太抽象”的两类痛点，拆分为两个解耦子模块：

1. **W10-A · 对话原生「安全手账风 SVG 示意图」**：针对键盘前高坡度、掌托手腕角度、书桌摆放、结构对比与流程关系等抽象概念，让浅羽可直接输出受严格安全白名单过滤的轻量 SVG 示意图（零联网成本、秒出、绝不裂图）。
2. **W10-B · 通用只读「搜图工具」+ 对话参考图廊 + 精选推荐卡片配图 + Rust 安全抓图代理**：针对真实商品外观、配色与实物参考，提供开箱即用的零配置搜图与可选第三方 API Key 增强源，并通过 Rust 内存缓存代理解决防盗链与 CORS 裂图，点击复用现有 `AsabaImageLightbox` 看大图。

---

## 二、W10-A：安全手账风 SVG 示意图渲染

### 2.1 前端模块化实现
- **新建 `sites-app/desktop/AiSvgDiagram.tsx`**（及配套样式，禁止堆入 `AsabaShell.tsx` / `AsabaConversationHub.tsx`）：
  - 接收 `code: string` 与可选 `onPreview?: (src: string, alt: string) => void`。
  - **流式输出友好**：当 `DOMParser`（`image/svg+xml`）检测到未闭合或解析错误时，不渲染报错红字；若处于明显未闭合的 `<svg` 开头状态，展示温和占位（`正在绘制示意图…`），否则优雅降级为普通代码块。
  - **严格安全白名单净化（防 XSS 与外部请求）**：
    - 仅允许元素：`svg`, `g`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path`, `text`, `tspan`, `defs`, `marker`, `linearGradient`, `radialGradient`, `stop`, `title`, `desc`。
    - 严禁并直接剥离：`script`, `foreignObject`, `image`, `iframe`, `object`, `embed`, `style`, `a`, `use`, `animate`, `set` 等一切可能执行脚本或发起外链请求的节点。
    - 属性过滤：剔除所有 `on*` 事件属性、`href`、`xlink:href`、`style`（或仅允许无 `url(`/`expression` 的纯安全内联样式）；`fill` / `stroke` / `marker-start` / `marker-end` 等属性中若包含 `url(...)`，**仅允许同文档 `#id` 引用**，严禁 `http:`/`https:`/`data:`/`javascript:`。
  - **排版与风格 A 适配**：
    - 若根 `<svg>` 缺少 `viewBox` 但有数值型 `width`/`height`，自动补全 `viewBox="0 0 W H"`；移除固定超大像素宽高，统一约束 `max-width: 100%; max-height: 340px; height: auto;`。
    - 外层包裹风格 A 柔和卡片（暖象牙纸底 `#f8f6f2` / 纯白轻卡 + `#e6e0d6` 细边），顶部轻栏展示标题（取 `<title>` 或默认「结构示意图」）及「放大查看」「查看代码」两个小按钮；点击放大可将净化后的 SVG 序列化为 `Blob URL` 交给现有 [AsabaImageLightbox.tsx](file:///d:/Personal%20Blog/sites-app/desktop/v2/AsabaImageLightbox.tsx) 预览（组件卸载或关闭时及时 `revokeObjectURL`）。
- **接入 [AiMarkdown.tsx](file:///d:/Personal%20Blog/sites-app/desktop/AiMarkdown.tsx)**：
  - 通过 `ReactMarkdown` 的 `components.code` 拦截 `language-svg` / `language-asaba-svg` 代码块，渲染 `AiSvgDiagram`；其余代码块行为完全不变。

### 2.2 后端 System Prompt 轻指引
- 在 `sites-app/src-tauri/src/asaba_agent.rs` 的 `INSTRUCTIONS` 中增补简洁规则：
  - 当用户询问物理尺寸、结构坡度、空间摆放、对比原理或流程关系，且配图比纯文字明显直观时，可在回复中附带一个简洁的 ```` ```svg ```` 标注示意图（明确 `viewBox`，元素克制、文字简短不重叠，优先使用柔和手账配色 `#f8f6f2`、`#4b7bec`、`#d99b43`、`#2c3340`）。
  - 严禁用 SVG 伪造真实商品照片或实拍外观；真实商品外观改用 `search_images` 检索参考图。

---

## 三、W10-B：通用只读搜图、参考图廊、精选配图与 Rust 安全抓图代理

### 3.1 核心架构原则（重要）
1. **绝不把图片 Base64 写入 `sessions.json`**：持久化数据（`ActionCard::VisualGallery` 与 `Pick.image_url`）**仅保存校验后的公开 `https/http` URL 与元数据**，避免会话文件膨胀。
2. **Rust 端安全抓图代理（解决防盗链 & CORS 裂图）**：
   - 新增 Tauri 命令 `asaba_fetch_image_proxy(url: String) -> Result<ProxiedImage, String>`（或返回 `{ mime: String, dataBase64: String }`，前端转 `Blob URL` 并缓存）。
   - **SSRF 与安全校验**：复用公开域名校验（仅允许 `http/https` 公开域名，解析 IP 后拒绝回环 `127.0.0.0/8`、`::1`、私网 `10/8`, `172.16/12`, `192.168/16`, 链路本地 `169.254/16`）；限制重定向次数（最多 3 次且每次复检公开域名）；限制单张响应体上限 **2 MiB**、超时 **6 秒**；校验响应字节魔数或 `Content-Type` 必须为安全位图（`image/jpeg`, `image/png`, `image/webp`, `image/gif`，**禁止 `image/svg+xml`** 通过图片代理加载）。
   - **内存 LRU 缓存**：在 Rust 端维护轻量内存缓存（例如上限 64 张 / 总计约 24 MiB），同一会话翻看历史记录秒开，不重复发起外网请求。
   - 请求头携带标准浏览器 `User-Agent` 及按目标域适配的 `Referer`（或空 `Referer` 兜底重试一次），显著降低国内图文站防盗链裂图率。

### 3.2 后端模块拆分
- **新建 `sites-app/src-tauri/src/asaba_image_search.rs`**（禁止把搜图、HTML 解析与代理逻辑堆入 `asaba_web_search.rs` 或 `asaba_tools.rs`）：
  - **可选搜图源配置（开箱即用 + 可选增强）**：
    - `ImageSearchProvider` 枚举：`Auto`（默认，零配置）、`Bocha`（博查 AI 搜索，国内直连）、`Serper`（Serper.dev Google Images）、`Tavily`（Tavily `include_images`）。
    - 提供商选择保存在轻量本地设置中；对应的第三方 API Key（可选）复用现有系统凭据管理器（keyring）存储，绝不明文写入配置文件或日志。未配置 Key 时自动回退到 `Auto` 零配置模式。
  - **各源实现**：
    - `Auto`（零配置默认）：使用 `reqwest` 检索公开图片源（如 Bing 图片公开页解析真实图 `murl` / 缩略图 `turl` / 来源页 `purl`，自动过滤广告与无效链接）；若主源无结果或失败，降级尝试从当前 `web_search` 公开页抓取 `og:image` / `twitter:image`。
    - `Bocha`：`POST https://api.bochaai.com/v1/web-search`（Bearer Key），提取返回的多模态 `images` 结果。
    - `Serper`：`POST https://google.serper.dev/images`（`X-API-KEY`），提取 `images[].imageUrl` / `thumbnailUrl` / `link`。
    - `Tavily`：`POST https://api.tavily.com/search`（`include_images: true`, `include_image_descriptions: true`），提取 `images` 结果。
  - **页面主图提取辅助**：提供 `extract_og_image(client, url)`（并发限流、单页超时 2.5s、读取前 128 KiB HTML 提取 `og:image` / `twitter:image`），供 `present_curated_picks` 自动补图，失败静默返回 `None`，绝不阻塞或导致推荐失败。

### 3.3 通用 Tool Calling 与数据结构扩展
- **扩展 `ActionCard`（向后 100% 兼容历史 `sessions.json`）**：
  - `Pick`（Rust `asaba_tools.rs` & TS `asaba-agent-types.ts`）新增可选字段：
    ```rust
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) image_url: Option<String>,
    ```
  - 新增纯展示卡片 `ActionCard::VisualGallery`（不需要用户写入确认）：
    ```rust
    VisualGallery {
        id: String,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
        items: Vec<VisualItem>,
    }
    ```
    其中 `VisualItem { title: String, image_url: String, thumbnail_url: Option<String>, source_url: String, domain: String }`。
- **新增只读工具 `search_images`**（在 `asaba_tools.rs` 注册）：
  - 参数：`query: string`（必填，精准公开关键词，如 `"雷柏 9350S 键盘 实物"`）、`caption?: string`（可选短说明）、`count?: number`（默认 4，上限 4）。
  - 行为：
    1. 执行只读搜图，返回至多 4 张通过公开 URL 校验的参考图；
    2. 同时向当前 run 推送一张 `ActionCard::VisualGallery`（前端即时展示，无需写入确认）；
    3. 把精简后的图片标题、来源域名和 URL 返回给模型，便于模型结合文字做解说；同时记录到本轮已验证图片池，防止模型编造不存在的图片链接。
  - 工具活动标签：`"search_images" => "检索参考图"`。
- **增强 `present_curated_picks`**：
  - 生成精选卡片时，若某条 `Pick` 尚未带图，后端并发尝试从其 `url` 提取 `og:image`（或匹配本轮已验证图池），成功则填入 `image_url`；失败保持 `None`。
- **更新 `INSTRUCTIONS`**：
  - 当用户询问某款具体商品/物品长什么样、想直观对比外观，或在给出具体商品型号推荐需要视觉参考时，可自动调用 `search_images` 展示 2~4 张真实参考图；不要在正文里凭空编造 Markdown 图片链接。

### 3.4 前端组件拆分（严防巨石单文件）
1. **新建 `sites-app/desktop/v2/AsabaProxyImage.tsx`**：
   - 负责调用 `desktopApi` 的 `asaba_fetch_image_proxy` 拉取图片并生成 `Blob URL`（带组件级防竞态清理与模块级短缓存）；
   - 加载时展示柔和的骨架占位，加载失败时触发 `onError` 回调静默隐藏（**绝不显示浏览器默认裂图图标**）；
   - 支持点击回调直接打开现有 [AsabaImageLightbox.tsx](file:///d:/Personal%20Blog/sites-app/desktop/v2/AsabaImageLightbox.tsx)。
2. **新建 `sites-app/desktop/v2/AsabaVisualGalleryCard.tsx`**：
   - 渲染 `visual_gallery` 卡片：风格 A 柔和边框、顶部显示查询主题与张数，下方横向 2~4 列固定宽高比（如 `4 / 3`）缩略图网格，每张图下方显示单行截断标题与来源域名（可点开原链接），点击图片直接灯箱放大；若全部图片均因网络原因加载失败，优雅退化为「去浏览器查看实拍图 ↗」外链按钮。
3. **更新 [AsabaActionCardView.tsx](file:///d:/Personal%20Blog/sites-app/desktop/v2/AsabaActionCardView.tsx)**：
   - 挂载 `AsabaVisualGalleryCard` 处理 `card.type === "visual_gallery"`；
   - 在 `curated_picks` 条目中：若存在 `item.imageUrl`，渲染限高缩略图（通过 `AsabaProxyImage`，失败则自动隐藏不留白框，点击可灯箱放大）；同时为每个精选条目保留「打开原链接 ↗」，并增加轻量「看实拍图 ↗」外链按钮（按条目标题打开必应/百度图片搜索，兜底强反爬电商）。
4. **新建 `sites-app/desktop/v2/AsabaImageSearchCard.tsx`**（挂入「快捷入口与工具」设置区，与 `AsabaModelCard.tsx` 并列，不膨胀旧组件）：
   - 极简配置卡片「参考图检索（可选增强）」：
     - 模式下拉：`自动零配置（免费，默认）` / `博查 AI 搜索（国内直连）` / `Serper（Google 图搜）` / `Tavily`；
     - 仅当选择非 `自动零配置` 时显示密码框输入 API Key（保存到系统凭据管理器，支持清除 Key 退回默认模式）及一句简短获取说明。

---

## 四、验收标准与测试清单

### 自动化检查
1. `cargo test --locked`（在 `sites-app/src-tauri` 下）：
   - `asaba_image_search` 单元测试：URL/SSRF 校验（拦截 `127.0.0.1`、私网、非 `http/https`）、图片魔数校验（放行 JPEG/PNG/WebP/GIF，拦截 SVG/HTML）、`og:image` 提取、历史 `sessions.json` 无 `imageUrl` 反序列化兼容、新 `VisualGallery` 序列化兼容。
   - `asaba_tools` 单元测试：`search_images` 工具 schema 与分发、`CuratedPicks` 兼容测试。
2. `npm run check`（在 `sites-app` 下）：
   - TypeScript 类型检查 + 前端单元测试（重点覆盖 `AiSvgDiagram` 安全净化：剥离 `<script>`、`onclick`、`foreignObject`、`image`、外链 `url(http...)`，保留合法几何/文字与 `#id` 引用，以及未闭合 SVG 的流式占位态）。
3. `npm run desktop:build`（在 `sites-app` 下）：
   - 验证前端构建通过且未明显膨胀初始包体。

### 真机交互验收（Tauri 桌面应用）
1. 问浅羽“解释一下键盘前高和掌托是什么，画个示意图看看” → 对话流中直接渲染清晰的手账风 SVG 剖面图，点击可放大，无 XSS/排版溢出。
2. 问浅羽“雷柏 9350S 键盘长什么样，给我看看图” → 自动调用 `search_images`，展示 2~4 张真实参考图缩略图，点击灯箱可看大图，无裂图图标。
3. 触发精选推荐（`curated_picks`）→ 有图条目自动显示缩略图，无图条目平滑降级且提供「看实拍图 ↗」兜底，不留丑陋空框。
4. 切走会话再切回、重启应用 → 历史 `visual_gallery` 与 `curated_picks` 配图正常显示，且 `sessions.json` 中不含 base64 图片数据。
5. 设置页切换搜图源：默认零配置可用；填错/清空 Key 时平滑退回默认模式不崩溃。
