# 视觉一期施工单：「晨雾羽光」主台换肤与设置页一列化

> **状态**：设计定稿，待下发 Codex 施工。
> **视觉依据**：`docs/asaba-visual-system.md`（所有数值以该文件为准，本单已全部展开，无需再推导）。
> **验证档位**：**一档**（纯 CSS + 一处 TSX 结构微调）：只跑 `npm run check`，不跑 `cargo test` / `npm run desktop:build`；画面由用户在 Tauri 开发窗口手测。
> **核心原则**：只改外观与布局，不改任何业务逻辑、状态、接口与数据读写。

---

## 〇、改动范围总览

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `sites-app/desktop/styles/asaba-shell.css` | 替换 token；新增全局按钮/标题规则；替换硬编码色；侧栏、导航、卡片、生活卡样式；设置页一列化规则 |
| 2 | `sites-app/desktop/v2/AsabaShell.tsx` | 第 4 视图：section 加修饰类、移走「编辑个人档案」按钮、重写「后台传感器」卡片头 |
| 3 | `sites-app/desktop/v2/AsabaMcpSettingsCard.tsx` | 「添加 MCP」按钮改为主按钮 |
| 4 | `sites-app/desktop/v2/asaba-projects.css`、`asaba-handoff.css`、`asaba-visuals.css` | 替换少量硬编码色 / 回退色 |

**禁止触碰**：`controls.css`、`DesktopControls.tsx`、`desktop.css` 的 `@layer` 顺序、旧工作台与 `DesktopThemes.tsx`、`companion/`（桌宠）、`mobile/`、`notes-entry.css` 及所有 `styles/` 下非 `asaba-shell.css` 的文件、Rust 代码、`asaba-animation/` 与 `asaba-emotions/` 素材。不新增依赖。

> 层级说明（已核实）：`desktop.css` 声明 `@layer pages, visual, controls, asaba;`，`asaba-shell.css` 整体位于 `@layer asaba`，因此其中规则天然覆盖 `controls.css` 的 `.ui-button`，无需 `!important`。

---

## 一、`asaba-shell.css`

### 1.1 替换 token（第 43–70 行 `.asaba-v2-shell` 内的变量段）

将第 44–60 行变量与第 70 行 `--ui-radius` 替换为下列内容（`--ui-*` 映射段保留，并补 `--ui-focus`）：

```css
    --v2-bg: #f4f7fc;
    --v2-sidebar: #f0f5fd;
    --v2-sidebar-gradient: linear-gradient(180deg, #fbfcff 0%, #f0f5fd 55%, #dce8fa 100%);
    --v2-surface: #ffffff;
    --v2-soft: #f1f5fb;
    --v2-border: #dee6f2;
    --v2-border-strong: #c9d6ea;
    --v2-ink: #1f2a44;
    --v2-muted: #6b7790;
    --v2-faint: #98a3b8;
    --v2-accent: #3f6fd8;
    --v2-accent-hover: #325dc0;
    --v2-accent-soft: #e8f0fd;
    --v2-accent-ink: #2b55b3;
    --v2-frost: #a9c7f2;
    --v2-warm: #d4a24c;
    --v2-warm-soft: #fbf3e2;
    --v2-warm-ink: #9a6b1e;
    --v2-cream: #f8f1e6;
    --v2-cream-border: #eadfcc;
    --v2-blush: #f2a7b6;
    --v2-blush-soft: #fdeef1;
    --v2-blush-ink: #c4566c;
    --v2-success: #2f8f6b;
    --v2-success-soft: #e6f5ee;
    --v2-danger: #c8545a;
    --v2-danger-soft: #fdeff0;
    --v2-shadow: 0 1px 2px rgba(31, 42, 68, 0.04), 0 8px 24px rgba(63, 111, 216, 0.06);
    --v2-r-card: 20px;
    --v2-r-ctl: 12px;
```

`--ui-*` 映射段末尾：`--ui-radius: 12px;` 保持不变，紧接着新增一行：

```css
    --ui-focus: rgba(63, 111, 216, 0.22);
```

注释 `/* Align shared DesktopControls tokens with Style A */` 改为 `/* Align shared DesktopControls tokens with 晨雾羽光 */`。

### 1.2 新增全局按钮规则（紧跟 `.asaba-v2-shell { … }` 块之后、`/* Sidebar */` 之前插入）

使用 `:where()` 把特异性压到与单类选择器相同，保证后文 `.asaba-v2-nav-item` 等组件规则仍能覆盖：

```css
  /* 晨雾羽光 · 按钮三级（胶囊形） */
  .asaba-v2-shell :where(.ui-button) {
    border-radius: 999px;
  }

  .asaba-v2-shell :where(.ui-button--secondary) {
    border-color: var(--v2-border-strong);
  }

  .asaba-v2-shell :where(.ui-button--secondary:hover:not(:disabled)) {
    border-color: var(--v2-accent);
    background: var(--v2-surface);
    color: var(--v2-accent);
  }

  .asaba-v2-shell :where(.ui-button--primary) {
    box-shadow: 0 2px 8px rgba(63, 111, 216, 0.25);
  }

  .asaba-v2-shell :where(.ui-button--ghost) {
    color: var(--v2-muted);
  }

  .asaba-v2-shell :where(.ui-button--ghost:hover:not(:disabled)) {
    color: var(--v2-accent);
    background: var(--v2-accent-soft);
  }
```

### 1.3 侧栏（第 84–93 行 `.asaba-v2-sidebar`）

`background: var(--v2-sidebar);` 改为 `background: var(--v2-sidebar-gradient);`，其余不变。

### 1.4 头像光晕与气泡

- 第 128 行 `.asaba-v2-free-aura` 的 `background` 改为：
  `radial-gradient(circle at 50% 48%, rgba(169, 199, 242, 0.32) 0%, rgba(248, 241, 230, 0.55) 54%, transparent 76%);`
- 第 156 行 `drop-shadow(0 8px 14px rgba(56, 74, 114, 0.14))` 改为 `drop-shadow(0 8px 14px rgba(31, 42, 68, 0.12))`。
- 第 170 行 `rgba(75, 123, 236, 0.28)` 改为 `rgba(63, 111, 216, 0.28)`。
- 第 191–198 行 `.asaba-v2-free-speech` 整块替换为：

```css
  .asaba-v2-free-speech {
    position: relative;
    width: 100%;
    margin-top: 4px;
    padding: 9px 12px;
    border-radius: 18px;
    background: var(--v2-surface);
    border: 1px solid var(--v2-border);
    box-shadow: var(--v2-shadow);
    text-align: center;
  }

  .asaba-v2-free-speech::before {
    content: "";
    position: absolute;
    top: -6px;
    left: 50%;
    width: 10px;
    height: 10px;
    background: var(--v2-surface);
    border-left: 1px solid var(--v2-border);
    border-top: 1px solid var(--v2-border);
    transform: translateX(-50%) rotate(45deg);
  }
```

- 第 204 行 `.asaba-v2-free-speech p` 的 `color: var(--v2-muted);` 改为 `color: var(--v2-ink);`。

### 1.5 导航（第 242–292 行）

- `.asaba-v2-nav-item`：`font-size: 13px;` 改为 `14px`；在块内追加 `position: relative;`。
- `.asaba-v2-nav-item.is-active` 整块替换为：

```css
  .asaba-v2-nav-item.is-active {
    background: var(--v2-surface);
    color: var(--v2-accent);
    font-weight: 600;
    border-color: transparent;
    box-shadow: var(--v2-shadow);
  }

  .asaba-v2-nav-item.is-active::before {
    content: "";
    position: absolute;
    left: -16px;
    top: 9px;
    bottom: 9px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--v2-warm);
  }

  .asaba-v2-nav-item:not(.is-active):hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.7);
    color: var(--v2-ink);
  }
```

（`left: -16px` 对应 `.asaba-v2-sidebar` 的左内边距 16px，使金线贴住侧栏左边缘。）

- `.asaba-v2-nav-count`：`background: var(--v2-surface);` 改为 `background: var(--v2-accent-soft);`，`color: var(--v2-accent-ink);` 保持。

### 1.6 快捷胶囊与侧栏底部生活卡

- 第 316–321 行 `.asaba-v2-quick-pill` 块内追加 `border: 1px solid var(--v2-border);`（`rgba(255,255,255,0.8)` 保留）。
- 第 330–338 行 `.asaba-v2-ambient-box`：`border-radius: 14px;` → `18px`；`background: var(--v2-soft);` → `var(--v2-cream)`；`border: 1px solid var(--v2-border);` → `1px solid var(--v2-cream-border)`。
- 第 343 行 `.asaba-v2-life-links` 的 `border-bottom` 颜色改为 `var(--v2-cream-border)`。
- 第 389–406 行 `.asaba-v2-balance-val`、`.asaba-v2-balance-big` 的 `color: var(--v2-accent-ink);` 均改为 `color: var(--v2-warm-ink);`。

### 1.7 页面头与卡片（第 455–535 行）

- `.asaba-v2-page-head h1`：`font-size: 20px; font-weight: 600;` → `font-size: 22px; font-weight: 650;`。
- `.asaba-v2-card`：`border-radius: 18px;` → `border-radius: var(--v2-r-card);`。
- `.asaba-v2-card-title`：`font-weight: 600;` → `650`。
- `.asaba-v2-segment`：`border-radius: 12px;` → `999px`。

### 1.8 替换剩余硬编码色

| 行 | 原值 | 新值 |
| --- | --- | --- |
| 7 | `var(--v2-surface, #f8f6f2)`；`1px solid #e6e0d6` | `var(--v2-surface, #ffffff)`；`1px solid var(--v2-border, #dee6f2)` |
| 8 | `#27252214` | `rgba(31, 42, 68, 0.08)` |
| 11 | `#827b70` | `var(--v2-muted)` |
| 12 | `#edf4ff` / `#cfdff8` / `#496788` | `var(--v2-accent-soft)` / `var(--v2-border-strong)` / `var(--v2-accent-ink)` |
| 13 | `#496788` | `var(--v2-accent-ink)` |
| 14 | `#edf4ff` / `#496788` | `var(--v2-accent-soft)` / `var(--v2-accent-ink)` |
| 736 | `#f0ebe2` | `var(--v2-soft)` |
| 752 | `#fcfaf6` | `var(--v2-bg)` |
| 795 | `rgba(181, 71, 71, 0.25)` | `rgba(200, 84, 90, 0.25)` |
| 1356 | `#405f9f` | `var(--v2-accent-ink)` |
| 1357 | `#e8effe` | `var(--v2-accent-soft)` |
| 1475 | `rgba(39, 37, 34, 0.36)` | `rgba(31, 42, 68, 0.32)` |
| 1514 | `#f2efe9` | `#eef3fc` |
| 1515 | `#e6e0d6` | `#dee6f2` |
| 1516 | `#272522` | `#1f2a44` |

第 1370–1372 行（快捷链接图标 `data-tone` 1–3 的识别色）**保持不变**。第 1514–1516 行位于 `.asaba-v2-legacy-bar`，可能渲染在 `.asaba-v2-shell` 之外，因此用字面值而不是变量。

### 1.9 设置页一列化（第 4 视图）

**(a)** 第 1445–1449 行 `.asaba-v2-sensors-grid` 中
`grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));` 改为 `grid-template-columns: minmax(0, 1fr);`。

**(b)** 在文件末尾 `@media (max-width: 960px)` 之前追加以下整段：

```css
  /* 晨雾羽光 · 设置页一列分组（A 方案） */
  .asaba-v2-section.asaba-v2-settings-section {
    max-width: 860px;
  }

  .asaba-v2-settings-section h2.asaba-v2-card-title {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .asaba-v2-settings-section h2.asaba-v2-card-title::before {
    content: "";
    flex: 0 0 8px;
    width: 8px;
    height: 8px;
    border-radius: 50% 50% 50% 0;
    background: linear-gradient(135deg, var(--v2-frost), var(--v2-accent));
    transform: rotate(-45deg);
  }

  .asaba-v2-settings-section .asaba-v2-card {
    padding: 20px;
  }

  .asaba-v2-settings-section .asaba-v2-field {
    display: grid;
    grid-template-columns: 132px minmax(0, 1fr);
    align-items: center;
    column-gap: 16px;
    row-gap: 4px;
    font-size: 13.5px;
    color: var(--v2-ink);
  }

  .asaba-v2-settings-section .asaba-v2-field:has(textarea) {
    align-items: start;
  }

  .asaba-v2-settings-section .asaba-v2-field > small {
    grid-column: 2;
    font-size: 12px;
    color: var(--v2-muted);
  }

  .asaba-v2-settings-section .asaba-v2-field input,
  .asaba-v2-settings-section .asaba-v2-field textarea,
  .asaba-v2-settings-section .asaba-v2-quick-add input,
  .asaba-v2-settings-section .asaba-v2-add-link-row input {
    border-radius: var(--v2-r-ctl);
    background: var(--v2-soft);
    font-size: 13.5px;
  }

  .asaba-v2-settings-section .asaba-v2-ambient-row {
    font-size: 13.5px;
  }

  .asaba-v2-settings-section .asaba-v2-sensor-rows {
    padding: 0;
    background: none;
    border: 0;
    border-radius: 0;
  }

  .asaba-v2-settings-section .asaba-v2-sensor-rows > * + * {
    padding-top: 8px;
    border-top: 1px solid var(--v2-border);
  }
```

**(c)** 第 1524–1527 行媒体查询内追加：窄屏时表单行回退为上下排列——在 `@media (max-width: 960px) { … }` 内新增：

```css
    .asaba-v2-settings-section .asaba-v2-field {
      grid-template-columns: 1fr;
    }
    .asaba-v2-settings-section .asaba-v2-field > small {
      grid-column: 1;
    }
```

---

## 二、`AsabaShell.tsx`（第 545–600 行，第 4 视图）

**(a)** 第 547 行：

```tsx
<section className="asaba-v2-section">
```
改为
```tsx
<section className="asaba-v2-section asaba-v2-settings-section">
```

**(b)** 删除第 553–557 行整个 `<div className="asaba-v2-head-actions">…编辑个人档案…</div>`。第 551 行副标题文案改为：`常用网址、AI 服务、外部工具与数据安全，都在这里。`

**(c)** 第 575–578 行卡片头：

```tsx
<div className="asaba-v2-card-head">
  <span className="asaba-v2-pill">后台传感器与数据安全</span>
  <span className="asaba-v2-card-meta">原有数据 100% 保留</span>
</div>
```
替换为
```tsx
<header className="asaba-v2-card-head">
  <h2 className="asaba-v2-card-title">浅羽与数据安全</h2>
  <span className="asaba-v2-pill asaba-v2-pill--blush">♡ 原有数据 100% 保留</span>
</header>
```

并在 `asaba-shell.css` 的 `.asaba-v2-pill` 块之后追加：

```css
  .asaba-v2-pill--blush {
    background: var(--v2-blush-soft);
    color: var(--v2-blush-ink);
  }
```

**(d)** 在第 579 行 `<div className="asaba-v2-sensor-rows">` 内、`<AsabaHeartbeatSetting …/>` **之前**插入个人档案行（`setProfileOpen` 已在作用域内）：

```tsx
<div className="asaba-v2-ambient-row">
  <span>个人档案</span>
  <Button size="small" variant="secondary" onClick={() => setProfileOpen(true)}>编辑档案</Button>
</div>
```

其余（传感器行、底部按钮组、Suspense 结构、各卡片顺序）保持不变。

---

## 三、`AsabaMcpSettingsCard.tsx`

第 195 行「添加 MCP」按钮：`variant="secondary"` 改为 `variant="primary"`。其他按钮不动。

---

## 四、v2 子样式回退色

| 文件:行 | 原值 | 新值 |
| --- | --- | --- |
| `asaba-projects.css:62` | `var(--v2-warm-ink, #8a5520)` | `var(--v2-warm-ink, #9a6b1e)` |
| `asaba-projects.css:63` | `#fff7ea` | `var(--v2-warm-soft)` |
| `asaba-handoff.css:6` | `var(--v2-bg, #f8f6f2)` | `var(--v2-bg, #f4f7fc)` |
| `asaba-handoff.css:7` | `var(--v2-border, #e6e0d6)` | `var(--v2-border, #dee6f2)` |
| `asaba-visuals.css:6,65,84,97` | `#e6e0d6`（回退值） | `#dee6f2` |
| `asaba-visuals.css:8` | `#f8f6f2`（回退值） | `#f4f7fc` |
| `asaba-visuals.css:67` | `#f5f3ee`（回退值） | `#f1f5fb` |
| `asaba-visuals.css:87` | `#2c3340`（回退值） | `#1f2a44` |

`asaba-projects.css:84` 的 `#cbe5f8` 保持不变。

---

## 五、验证与交付

1. 跑 `npm run check`，须全绿（`ui-contract.test.ts` 校验 `@layer` 顺序，本单未改动，应直接通过）。
2. 自查：`git grep -n "f8f6f2\|e6e0d6\|4b7bec" -- sites-app/desktop/styles/asaba-shell.css sites-app/desktop/v2` 应无结果。
3. 回报内容：改动文件列表、`npm run check` 结果、与本单前提不符之处（如行号偏移导致找不到原值，按"原值"文本定位；若原值文本也不存在，停手回报，不要自行发挥）。
4. 用户在 Tauri 开发窗口手测，重点看：侧栏渐变与金线、导航选中态、「快捷入口与工具」一列排版是否还有大片空白、按钮是否为三级胶囊、对话中枢与项目页是否有颜色"跑偏"的残留块。

## 六、已知不在本期范围（勿顺手修改）
- 主台内嵌的旧生活模块（早报/健康/财富，`.asaba-v2-life-content` 内）沿用旧样式，可能与新配色略不协调——二期处理。
- 桌宠气泡、手机端 PWA、AI 回复里的示意 SVG 配色（Rust 提示词）——二期/三期处理。

---

## 七、补丁 1：文字清晰度（2026-12-01 终审追加）

> **背景**：一期已按单落地（终审通过）。用户反馈"字太淡、黑字不突出"。实测对比度：`--v2-muted #6B7790` 在侧栏渐变底部 `#DCE8FA` 上仅 3.64:1、在奶油卡上 4.01:1，低于 4.5:1；侧栏未选中导航是 `ghost` 按钮，被一期规则染成 `muted`，且 `font-weight: 500` 在微软雅黑下没有中粗字重，实际按常规体渲染，两者叠加显得发虚。
> **验证档位**：一档，只跑 `npm run check`。只改 `sites-app/desktop/styles/asaba-shell.css`。

| # | 位置（按原文本定位） | 原值 | 新值 |
| --- | --- | --- | --- |
| 1 | `.asaba-v2-shell` 内 `--v2-ink` | `#1f2a44` | `#18223a` |
| 2 | `.asaba-v2-shell` 内 `--v2-muted` | `#6b7790` | `#5a6680` |
| 3 | `.asaba-v2-nav-item { … }` 块 | （无 color） | 在 `font-weight: 500;` 后追加 `color: var(--v2-ink);` |
| 4 | `.asaba-v2-nav-item small { … }` 块 | `opacity: 0.72;` | 删除该行，改为 `color: var(--v2-muted);` |
| 5 | `.asaba-v2-free-speech p { … }` 块 | `font-size: 12px;` | `font-size: 13px;` |

调整后对比度：正文 15.8:1（白底）；说明文字 5.76:1（白底）/ 4.65:1（侧栏最深处）/ 5.13:1（奶油卡），均达到 4.5:1。
其他不动：`--v2-faint` 只用于占位符，维持原值；`.is-active` 选中态与 hover 规则不变。
