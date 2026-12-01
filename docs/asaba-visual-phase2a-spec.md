# 视觉二期 A 施工单：新浅羽素材批量抠图与主台/图标接入

> **状态**：设计定稿，待下发 Codex 施工。
> **视觉依据**：`docs/asaba-visual-system.md`、`docs/asaba-character.md`。
> **素材来源**：`resource/` 目录下已就绪的 21 张绿幕 PNG 素材（扩展名为 `.jpg`，实际编码为 PNG，纯绿 `#00FF00` 背景）。
> **验证档位**：**一档**（资源处理脚本 + 纯前端接入 + Tauri 图标替换）：跑 `npm run check`；不跑 `cargo test` / `npm run desktop:build`；画面与图标由用户在 Tauri 开发窗口手测。
> **核心原则**：不改任何业务逻辑、后端接口与数据读写；**不触碰** `sites-app/desktop/asaba-motion/`（桌面悬浮桌宠 60fps 图集留给三期）。

---

## 〇、改动范围总览

| # | 文件 / 目录 | 改动 |
| --- | --- | --- |
| 1 | `sites-app/scripts/prepare-asaba-assets.mjs`（新建） | 调用本机 `ffmpeg`（`D:\ffmpeg\bin\ffmpeg.exe` 或 `PATH` 中的 `ffmpeg`）对 `resource/` 中 21 张绿幕图批量抠图、去绿边并缩放输出到 `sites-app/desktop/asaba-v2/` |
| 2 | `sites-app/desktop/asaba-v2/`（脚本生成） | 产物目录：`poses/*.webp`、`emotes/*.webp`、`empty/*.webp`、`app-icon.png` |
| 3 | `sites-app/src-tauri/icons/*` | 使用 `tauri icon` 从 `sites-app/desktop/asaba-v2/app-icon.png` 重新生成全套应用图标 |
| 4 | `sites-app/desktop/v2/asabaAssets.ts`（新建） | 集中导入并导出新浅羽立绘（按 `AgentMood \| "happy"` 映射）、8 张表情包与 2 张空状态插画 |
| 5 | `sites-app/desktop/v2/AsabaShell.tsx` | 侧栏浅羽改用 `asabaStageImage(displayMood, patBounce)` 动态切换姿态；更新 3 条摸头台词为轻傲娇语气 |
| 6 | `sites-app/desktop/v2/AsabaNotesGallery.tsx` | 空笔记状态展示 `empty-notes.webp` 插画 |
| 7 | `sites-app/desktop/v2/AsabaProjectsView.tsx` | 空项目分组状态展示 `empty-projects.webp` 插画 |
| 8 | `sites-app/desktop/v2/AsabaConversationHub.tsx` | 欢迎态快捷场景上方轻点缀 `rely.webp`，对话报错块轻点缀 `sorry.webp` |
| 9 | `sites-app/desktop/styles/asaba-shell.css` | 新增 `.asaba-v2-empty-state` 与 `.asaba-v2-emote-inline` 样式（仅用 `--v2-*` token） |

**禁止触碰**：`sites-app/desktop/asaba-motion/`、`sites-app/desktop/AsabaCharacter.tsx`、`sites-app/desktop/asaba.webp`（保留旧文件防回归）、`sites-app/desktop/companion/`、`sites-app/src-tauri/src/`、不新增任何 npm 或 Cargo 依赖。

---

## 一、批量抠图与规范化脚本（`sites-app/scripts/prepare-asaba-assets.mjs`）

### 1.1 运行环境与滤镜
- `ffmpeg` 查找顺序：`process.env.FFMPEG_BIN` → `PATH` 中的 `ffmpeg` → Windows 默认路径 `D:\ffmpeg\bin\ffmpeg.exe`。找不到时抛出明确错误。
- 使用 `execFileSync` 同步调用 `ffmpeg`，每张图使用同一套去绿幕+去绿边滤镜链：
  ```text
  format=rgba,colorkey=0x00FF00:0.24:0.08,despill=green:mix=0.5:expand=0
  ```
  说明：源图背景为纯 `#00FF00` 且无 JPEG 压缩噪点，`colorkey` 去绿幕后加 `despill=green` 可消除银白发边缘的极细微绿边。
- WebP 输出参数：`-c:v libwebp -quality 90 -compression_level 6`（透明通道保留）。
- `app-icon.png` 输出：1024×1024 透明 PNG（先抠图，再按 `scale=920:920:force_original_aspect_ratio=decrease,pad=1024:1024:(ow-iw)/2:(oh-ih)/2:color=0x00000000` 居中留约 5% 边距，确保 Windows 任务栏与圆角裁切不切呆毛和蝴蝶结）。

### 1.2 源文件名 → 目标路径映射表（共 21 张，跳过两张设定图）

源目录：`path.resolve(repoRoot, "resource")`
目标根目录：`path.resolve(repoRoot, "sites-app/desktop/asaba-v2")`

| 分类 | 源文件名（`resource/` 下） | 目标相对路径 | 输出尺寸（保持比例 fit + 透明居中 pad） |
| --- | --- | --- | --- |
| 姿态 | `浅羽桌宠 Q 版基准站姿.jpg` | `poses/idle.webp` | `512:640` |
| 姿态 | `浅羽待机微歪头.jpg` | `poses/dispatching.webp` | `512:640` |
| 姿态 | `浅羽自然眨眼.jpg` | `poses/blink.webp` | `512:640` |
| 姿态 | `浅羽托腮思考.jpg` | `poses/thinking.webp` | `512:640` |
| 姿态 | `浅羽举手伸懒腰.jpg` | `poses/stretch.webp` | `512:640` |
| 姿态 | `浅羽右向侧身.jpg` | `poses/turn-side.webp` | `512:640` |
| 姿态 | `浅羽背对镜头.jpg` | `poses/turn-back.webp` | `512:640` |
| 姿态 | `浅羽举拳欢呼.jpg` | `poses/happy.webp` | `512:640` |
| 姿态 | `浅羽抱羽毛枕头.jpg` | `poses/cuddle.webp` | `512:640` |
| 姿态 | `浅羽揉眼犯困.jpg` | `poses/sleepy.webp` | `512:640` |
| 表情 | `浅羽表情包哼.jpg` | `emotes/hmph.webp` | `320:320` |
| 表情 | `浅羽表情包才没有呢.jpg` | `emotes/not-really.webp` | `320:320` |
| 表情 | `浅羽表情包抱抱.jpg` | `emotes/hug.webp` | `320:320` |
| 表情 | `浅羽表情包笨蛋.jpg` | `emotes/baka.webp` | `320:320` |
| 表情 | `浅羽表情包乖巧盯.jpg` | `emotes/stare.webp` | `320:320` |
| 表情 | `浅羽表情包要依赖你.jpg` | `emotes/rely.webp` | `320:320` |
| 表情 | `浅羽表情包委屈道歉.jpg` | `emotes/sorry.webp` | `320:320` |
| 表情 | `浅羽表情包得意比耶.jpg` | `emotes/done.webp` | `320:320` |
| 空态 | `浅羽空白笔记.jpg` | `empty/notes.webp` | `480:360` |
| 空态 | `浅羽空白项目清单.jpg` | `empty/projects.webp` | `480:360` |
| 图标 | `浅羽应用图标.jpg` | `app-icon.png` | `1024:1024`（内缩放 920 + 居中透明 pad） |

（`浅羽日常私服设定图.jpg` 与 `浅羽正装设定图.jpg` 为设定参考资料，不打进前端包。）

### 1.3 执行脚本并生成应用图标
1. 运行 `node sites-app/scripts/prepare-asaba-assets.mjs`，确认 21 个目标文件全部生成且文件大小 > 0。
2. 在 `sites-app/` 目录运行：
   ```powershell
   npm --prefix sites-app run tauri -- icon desktop/asaba-v2/app-icon.png
   ```
   确认 `sites-app/src-tauri/icons/32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.png` 等已更新。

---

## 二、新建素材索引模块（`sites-app/desktop/v2/asabaAssets.ts`）

```ts
import type { AgentMood } from "../../app/asaba-agent-types";
import poseIdle from "../asaba-v2/poses/idle.webp";
import poseDispatching from "../asaba-v2/poses/dispatching.webp";
import poseThinking from "../asaba-v2/poses/thinking.webp";
import poseHappy from "../asaba-v2/poses/happy.webp";
import poseCuddle from "../asaba-v2/poses/cuddle.webp";
import emoteSorry from "../asaba-v2/emotes/sorry.webp";
import emoteDone from "../asaba-v2/emotes/done.webp";
import emoteRely from "../asaba-v2/emotes/rely.webp";
import emoteHmph from "../asaba-v2/emotes/hmph.webp";
import emoteNotReally from "../asaba-v2/emotes/not-really.webp";
import emoteHug from "../asaba-v2/emotes/hug.webp";
import emoteBaka from "../asaba-v2/emotes/baka.webp";
import emoteStare from "../asaba-v2/emotes/stare.webp";
import emptyNotes from "../asaba-v2/empty/notes.webp";
import emptyProjects from "../asaba-v2/empty/projects.webp";

export type AsabaStageMood = AgentMood | "happy";

export function asabaStageImage(mood: AsabaStageMood, patBounce: number): string {
  switch (mood) {
    case "thinking":
    case "searching":
      return poseThinking;
    case "dispatching":
      return poseDispatching;
    case "ready":
      return poseHappy;
    case "error":
      return emoteSorry;
    case "happy":
      return patBounce % 2 === 1 ? poseCuddle : poseHappy;
    case "idle":
    default:
      return poseIdle;
  }
}

export const ASABA_EMOTES = {
  hmph: emoteHmph,
  notReally: emoteNotReally,
  hug: emoteHug,
  baka: emoteBaka,
  stare: emoteStare,
  rely: emoteRely,
  sorry: emoteSorry,
  done: emoteDone,
} as const;

export const ASABA_EMPTY_ART = {
  notes: emptyNotes,
  projects: emptyProjects,
} as const;
```

---

## 三、前端 4 处接入

### 3.1 `sites-app/desktop/v2/AsabaShell.tsx`
- 第 4 行：`import asabaAvatar from "../asaba.webp";` 替换为 `import { asabaStageImage } from "./asabaAssets";`。
- 第 81–85 行 `PAT_LINES` 替换为（轻傲娇，不喧宾夺主）：
  ```ts
  const PAT_LINES = [
    "才、才不是特意在等你摸头的……刚才那件事可以往前推了。",
    "哼，先喝口水，别等到嘴比文档还干。",
    "纠结半天了？挑个最小步骤试一下，我帮你盯着。",
  ];
  ```
- 第 372 行：`<img src={asabaAvatar} alt="浅羽" className="asaba-v2-free-img" />` 改为：
  ```tsx
  <img src={asabaStageImage(displayMood, patBounce)} alt="浅羽" className="asaba-v2-free-img" />
  ```

### 3.2 `sites-app/desktop/v2/AsabaNotesGallery.tsx`
- 顶部导入 `import { ASABA_EMPTY_ART } from "./asabaAssets";`。
- 第 168 行：
  ```tsx
  {!hasNotes && !error && <p className="asaba-v2-card-meta" role="status">{loading ? "正在加载笔记…" : "暂无匹配的本地笔记。"}</p>}
  ```
  替换为：
  ```tsx
  {!hasNotes && !error && (loading ? (
    <p className="asaba-v2-card-meta" role="status">正在加载笔记…</p>
  ) : (
    <div className="asaba-v2-empty-state" role="status">
      <img src={ASABA_EMPTY_ART.notes} alt="" loading="lazy" />
      <p>还没有匹配的本地笔记，随时让我帮你记一笔。</p>
    </div>
  ))}
  ```

### 3.3 `sites-app/desktop/v2/AsabaProjectsView.tsx`
- 顶部导入 `import { ASABA_EMPTY_ART } from "./asabaAssets";`。
- 第 165 行：
  ```tsx
  {visible.length === 0 && <p className="asaba-v2-card asaba-v2-empty-card">暂无{groupLabels[group]}项目</p>}
  ```
  替换为：
  ```tsx
  {visible.length === 0 && (
    <div className="asaba-v2-card asaba-v2-empty-card asaba-v2-empty-state">
      <img src={ASABA_EMPTY_ART.projects} alt="" loading="lazy" />
      <p>暂无{groupLabels[group]}项目，点右上角「让浅羽立项」就能开动。</p>
    </div>
  )}
  ```

### 3.4 `sites-app/desktop/v2/AsabaConversationHub.tsx`
- 顶部导入 `import { ASABA_EMOTES } from "./asabaAssets";`。
- 第 155–156 行 `.asaba-v2-starters` 标题改为带小表情贴纸的行：
  ```tsx
  <div className="asaba-v2-emote-inline">
    <img src={ASABA_EMOTES.rely} alt="" loading="lazy" />
    <span className="asaba-v2-soft-label">直接试试这些真实场景，交给我来筛就好～</span>
  </div>
  ```
- 若本文件中有渲染 `run.error` 的错误提示块（查找 `.asaba-v2-error-line`），在文字前增加 `<img src={ASABA_EMOTES.sorry} alt="" className="asaba-v2-emote-mini" loading="lazy" />`；若无则略过。

### 3.5 `sites-app/desktop/styles/asaba-shell.css`
在 `@media (max-width: 960px)` 之前追加：

```css
  /* 晨雾羽光 · 空状态插画与轻量表情贴纸 */
  .asaba-v2-empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 28px 20px;
    text-align: center;
    color: var(--v2-muted);
    font-size: 13.5px;
  }

  .asaba-v2-empty-state img {
    width: 156px;
    height: auto;
    object-fit: contain;
    pointer-events: none;
    filter: drop-shadow(0 6px 14px rgba(31, 42, 68, 0.08));
  }

  .asaba-v2-empty-state p {
    margin: 0;
  }

  .asaba-v2-emote-inline {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .asaba-v2-emote-inline img {
    width: 36px;
    height: 36px;
    object-fit: contain;
    flex-shrink: 0;
  }

  .asaba-v2-emote-mini {
    width: 28px;
    height: 28px;
    object-fit: contain;
    vertical-align: middle;
    margin-right: 6px;
  }
```

---

## 四、验证与交付

1. 确认 `sites-app/desktop/asaba-v2/` 下 21 个透明产物齐全，`sites-app/src-tauri/icons/` 图标已更新。
2. 跑 `npm run check`，须全绿（不跑 `cargo test`、`npm run desktop:build`）。
3. 回报改动文件列表、脚本执行结果、`npm run check` 结果；画面抠图边缘干净度、摸头切姿态、空态插画与任务栏新图标由用户在 Tauri 开发窗口手测验收。
