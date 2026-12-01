import "./notes-entry.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { attachmentUri, type AttachmentRepository } from "../app/data/attachment-repository";
import { NOTE_SOURCE_OPTIONS, splitNoteTags } from "../app/article-helpers";
import { preserveCaptureSourceMetadata } from "../app/entertainment-capture";
import { toggleMarkdownHeading } from "../app/markdown-heading";
import { inferNoteCategory, NOTE_CATEGORY_OPTIONS } from "../app/note-taxonomy";
import type { ProjectSummary } from "../app/project-types";
import type { Article } from "../app/types";
import { Button, SelectMenu } from "./DesktopControls";
import { MarkdownDocument } from "./MarkdownDocument";
import { AsabaImageLightbox, transparentEditorPixel, useAsabaImageLightbox } from "./v2/AsabaImageLightbox";
import { asabaCategoryOptions, asabaNoteCategory, withAsabaNoteCategory, type AsabaNoteView } from "./v2/asabaNoteTaxonomy";

type ArticleEditorMode = "visual" | "markdown";
type ArticleEditorField = "title" | "body" | "tags" | "sourceUrl";
type ArticleEditorSelection = {
  field: ArticleEditorField;
  start: number;
  end: number;
  inputScrollTop: number;
  editorScrollTop: number;
};
type ArticleEditorHistoryEntry = { article: Article; selection: ArticleEditorSelection | null };

export default function ArticleEditor({ draft, attachmentRepository, projects, saving, appendMode = false, variant, taxonomyAction, onChange, onCancel, onSave }: {
  draft: Article;
  attachmentRepository: AttachmentRepository;
  projects: ProjectSummary[];
  saving: boolean;
  appendMode?: boolean;
  variant?: "asaba";
  taxonomyAction?: ReactNode;
  onChange: (article: Article) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const richEditorRef = useRef<HTMLDivElement>(null);
  const richSeedRef = useRef<HTMLDivElement>(null);
  const lastRichBodyRef = useRef<string | null>(null);
  const tagsRef = useRef<HTMLInputElement>(null);
  const sourceUrlRef = useRef<HTMLInputElement>(null);
  const beforeInputSelectionRef = useRef<ArticleEditorSelection | null>(null);
  const pasteStatusTimerRef = useRef<number | null>(null);
  const undoHistoryRef = useRef<ArticleEditorHistoryEntry[]>([]);
  const redoHistoryRef = useRef<ArticleEditorHistoryEntry[]>([]);
  const [historyAvailability, setHistoryAvailability] = useState({ canUndo: false, canRedo: false });
  const [editorMode, setEditorMode] = useState<ArticleEditorMode>("visual");
  const [pasteStatus, setPasteStatus] = useState("");
  const [tagInput, setTagInput] = useState<string | null>(null);
  const lightbox = useAsabaImageLightbox(attachmentRepository);
  const category = inferNoteCategory(draft);
  const selectedProjectId = draft.projectId || projects.find((project) => project.title === draft.project)?.id || (draft.project ? `legacy-project:${draft.project}` : "");
  const projectOptions = [{ value: "", label: "不关联项目" }, ...projects.map(({ id, title }) => ({ value: id, label: title }))];
  if (selectedProjectId && !projectOptions.some(({ value }) => value === selectedProjectId)) {
    projectOptions.push({ value: selectedProjectId, label: draft.project || "原关联项目" });
  }
  const sourceUrl = draft.source.find((item) => /^https?:\/\//i.test(item)) || "";
  const sourceKind = draft.source.find((item) => !/^https?:\/\//i.test(item)) || "自写";

  const syncLoadedAttachments = useCallback(() => {
    window.requestAnimationFrame(() => {
      const seed = richSeedRef.current;
      const editor = richEditorRef.current;
      if (!seed || !editor) return;
      const targets = editor.querySelectorAll<HTMLElement>("[data-attachment-id]");
      for (const loaded of seed.querySelectorAll<HTMLElement>("[data-attachment-id]")) {
        for (const target of targets) {
          if (target.dataset.attachmentId !== loaded.dataset.attachmentId) continue;
          if (loaded instanceof HTMLImageElement && target instanceof HTMLImageElement) {
            if (loaded.src !== transparentEditorPixel && target.src !== loaded.src) target.src = loaded.src;
          } else if (loaded.tagName !== target.tagName) {
            target.replaceWith(loaded.cloneNode(true));
          }
        }
      }
    });
  }, []);

  useLayoutEffect(() => {
    if (editorMode !== "visual" || !richEditorRef.current || !richSeedRef.current) return;
    if (lastRichBodyRef.current === draft.body && richEditorRef.current.childNodes.length) return;
    const rendered = richSeedRef.current.querySelector<HTMLElement>(".desktop-markdown");
    richEditorRef.current.innerHTML = rendered?.innerHTML || "";
    lastRichBodyRef.current = draft.body;
  }, [draft.body, editorMode]);

  useEffect(() => {
    if (!appendMode) return;
    window.requestAnimationFrame(() => {
      if (editorMode === "visual" && richEditorRef.current) {
        richEditorRef.current.focus({ preventScroll: true });
        placeCaretAtEnd(richEditorRef.current);
        richEditorRef.current.scrollIntoView({ block: "end", behavior: "smooth" });
        return;
      }
      const input = bodyRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.scrollIntoView({ block: "end", behavior: "smooth" });
    });
  }, [appendMode, editorMode]);

  useEffect(() => () => {
    if (pasteStatusTimerRef.current) window.clearTimeout(pasteStatusTimerRef.current);
  }, []);

  function syncHistoryAvailability() {
    setHistoryAvailability({
      canUndo: undoHistoryRef.current.length > 0,
      canRedo: redoHistoryRef.current.length > 0,
    });
  }

  function inputForField(field: ArticleEditorField) {
    if (field === "title") return titleRef.current;
    if (field === "body") return bodyRef.current;
    if (field === "tags") return tagsRef.current;
    return sourceUrlRef.current;
  }

  function captureSelection(field: ArticleEditorField, input: HTMLInputElement | HTMLTextAreaElement) {
    return {
      field,
      start: input.selectionStart ?? 0,
      end: input.selectionEnd ?? input.selectionStart ?? 0,
      inputScrollTop: input.scrollTop,
      editorScrollTop: editorScrollRef.current?.scrollTop ?? 0,
    } satisfies ArticleEditorSelection;
  }

  function selectionForTarget(target: EventTarget | null) {
    if (target === titleRef.current && titleRef.current) return captureSelection("title", titleRef.current);
    if (target === bodyRef.current && bodyRef.current) return captureSelection("body", bodyRef.current);
    if (target === tagsRef.current && tagsRef.current) return captureSelection("tags", tagsRef.current);
    if (target === sourceUrlRef.current && sourceUrlRef.current) return captureSelection("sourceUrl", sourceUrlRef.current);
    return null;
  }

  function rememberSelection(field: ArticleEditorField, input: HTMLInputElement | HTMLTextAreaElement) {
    beforeInputSelectionRef.current = captureSelection(field, input);
  }

  function takePreviousSelection() {
    const selection = beforeInputSelectionRef.current ?? selectionForTarget(document.activeElement);
    beforeInputSelectionRef.current = null;
    return selection;
  }

  function commit(next: Article, previousSelection: ArticleEditorSelection | null = takePreviousSelection()) {
    undoHistoryRef.current.push({ article: draft, selection: previousSelection });
    if (undoHistoryRef.current.length > 150) undoHistoryRef.current.shift();
    redoHistoryRef.current = [];
    onChange(next);
    syncHistoryAvailability();
  }

  function restoreInputSelection(selection: ArticleEditorSelection | null) {
    if (!selection) return;
    window.requestAnimationFrame(() => {
      const input = inputForField(selection.field);
      if (!input) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(
        Math.min(selection.start, input.value.length),
        Math.min(selection.end, input.value.length),
      );
      input.scrollTop = selection.inputScrollTop;
      if (editorScrollRef.current) editorScrollRef.current.scrollTop = selection.editorScrollTop;
    });
  }

  function stepHistory(direction: "undo" | "redo", focusTarget: EventTarget | null = null) {
    const from = direction === "undo" ? undoHistoryRef.current : redoHistoryRef.current;
    const to = direction === "undo" ? redoHistoryRef.current : undoHistoryRef.current;
    const next = from.pop();
    if (!next) return false;
    to.push({ article: draft, selection: selectionForTarget(focusTarget) ?? selectionForTarget(document.activeElement) });
    setTagInput(null);
    onChange(next.article);
    syncHistoryAvailability();
    restoreInputSelection(next.selection);
    return true;
  }

  function handleEditorKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (variant === "asaba" && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!saving) onSave();
      return;
    }
    if ((event.target as HTMLElement).closest(".editor-rich-surface")) return;
    const currentSelection = selectionForTarget(event.target);
    if (currentSelection && !(event.ctrlKey || event.metaKey || event.altKey)) {
      beforeInputSelectionRef.current = currentSelection;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const direction = key === "y" || (key === "z" && event.shiftKey) ? "redo" : key === "z" ? "undo" : null;
    if (!direction) return;
    if (stepHistory(direction, event.target)) event.preventDefault();
  }

  function update<Key extends keyof Article>(key: Key, value: Article[Key]) {
    commit({ ...draft, [key]: value });
  }

  function updateSource(kind: string, url = sourceUrl) {
    update("source", preserveCaptureSourceMetadata(draft.source, kind, url));
  }

  function insertMarkdown(before: string, after = "") {
    const input = bodyRef.current;
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const previousSelection = captureSelection("body", input);
    const selected = draft.body.slice(start, end);
    commit(
      { ...draft, body: `${draft.body.slice(0, start)}${before}${selected}${after}${draft.body.slice(end)}` },
      previousSelection,
    );
    restoreInputSelection({
      ...previousSelection,
      start: start + before.length,
      end: end + before.length,
    });
  }

  function syncRichBody() {
    const editor = richEditorRef.current;
    if (!editor) return;
    const body = richTextToMarkdown(editor);
    lastRichBodyRef.current = body;
    if (body !== draft.body) onChange({ ...draft, body });
  }

  function runRichCommand(command: string, value?: string) {
    const editor = richEditorRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    document.execCommand(command, false, value);
    syncRichBody();
  }

  function toggleHeading(level: 1 | 2 | 3) {
    if (editorMode === "markdown") {
      const input = bodyRef.current;
      if (!input) return;
      const previousSelection = captureSelection("body", input);
      const result = toggleMarkdownHeading(draft.body, previousSelection, level);
      commit({ ...draft, body: result.body }, previousSelection);
      restoreInputSelection({ ...previousSelection, ...result.selection });
      return;
    }

    const editor = richEditorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    let currentElement = selection?.anchorNode instanceof Element
      ? selection.anchorNode
      : selection?.anchorNode?.parentElement ?? null;
    while (currentElement && currentElement !== editor && !currentElement.matches("h1, h2, h3, h4, h5, h6, p, blockquote, li, div")) {
      currentElement = currentElement.parentElement;
    }
    const targetTag = `h${level}`;
    const isTargetHeading = currentElement !== editor && currentElement?.tagName.toLowerCase() === targetTag;
    editor.focus({ preventScroll: true });
    document.execCommand("formatBlock", false, isTargetHeading ? "p" : targetTag);
    syncRichBody();
  }

  function applyFormat(markdownBefore: string, markdownAfter: string, richCommand: string, richValue?: string) {
    if (editorMode === "markdown") {
      insertMarkdown(markdownBefore, markdownAfter);
      return;
    }
    runRichCommand(richCommand, richValue);
  }

  function applyLink() {
    if (editorMode === "markdown") {
      insertMarkdown("[", "](https://)");
      return;
    }
    const selection = window.getSelection();
    if (!selection?.toString().trim()) {
      showPasteStatus("请先选中要添加链接的文字。");
      return;
    }
    const url = window.prompt("输入链接地址", "https://");
    if (url?.trim()) runRichCommand("createLink", url.trim());
  }

  function runEditorHistory(direction: "undo" | "redo") {
    const activeElement = document.activeElement;
    const richEditor = richEditorRef.current;
    if (richEditor && activeElement && richEditor.contains(activeElement)) {
      runRichCommand(direction);
      return;
    }
    if (!stepHistory(direction, activeElement) && editorMode === "visual") runRichCommand(direction);
  }

  function showPasteStatus(message: string) {
    setPasteStatus(message);
    if (pasteStatusTimerRef.current) window.clearTimeout(pasteStatusTimerRef.current);
    pasteStatusTimerRef.current = window.setTimeout(() => setPasteStatus(""), 3600);
  }

  async function pasteImages(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    const imageFiles = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
    if (!imageFiles.length) return;
    event.preventDefault();

    const supportedFiles = imageFiles.filter((file) => /^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(file.type));
    if (supportedFiles.length !== imageFiles.length) {
      showPasteStatus("暂不支持该图片格式，请使用 PNG、JPG、GIF、WebP 或 BMP。");
      return;
    }
    if (supportedFiles.some((file) => file.size > 25 * 1024 * 1024)) {
      showPasteStatus("单张原图不能超过 25 MiB。");
      return;
    }

    const input = event.currentTarget;
    const previousSelection = captureSelection("body", input);
    const bodyBeforePaste = draft.body;
    showPasteStatus("正在插入图片…");

    try {
      const attachments = await Promise.all(supportedFiles.map((file) => attachmentRepository.importImage(file, file.name)));
      const imageMarkdown = attachments
        .map((attachment, index) => `![粘贴图片${attachments.length > 1 ? index + 1 : ""}](${attachmentUri(attachment.id)})`)
        .join("\n\n");
      const insertedBody = `${bodyBeforePaste.slice(0, previousSelection.start)}${imageMarkdown}${bodyBeforePaste.slice(previousSelection.end)}`;
      commit({ ...draft, body: insertedBody }, previousSelection);
      restoreInputSelection({
        ...previousSelection,
        start: previousSelection.start + imageMarkdown.length,
        end: previousSelection.start + imageMarkdown.length,
      });
      showPasteStatus(attachments.length > 1 ? `已插入 ${attachments.length} 张图片。` : "图片已插入，可在右侧预览。");
    } catch (error) {
      showPasteStatus(error instanceof Error ? error.message : "图片读取失败，请重新复制后再试。");
    }
  }

  async function pasteIntoRichEditor(event: ReactClipboardEvent<HTMLDivElement>) {
    const imageFiles = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
    if (!imageFiles.length) {
      const text = event.clipboardData.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      document.execCommand("insertText", false, text);
      syncRichBody();
      return;
    }
    event.preventDefault();

    const supportedFiles = imageFiles.filter((file) => /^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(file.type));
    if (supportedFiles.length !== imageFiles.length) {
      showPasteStatus("暂不支持该图片格式，请使用 PNG、JPG、GIF、WebP 或 BMP。");
      return;
    }
    if (supportedFiles.some((file) => file.size > 25 * 1024 * 1024)) {
      showPasteStatus("单张原图不能超过 25 MiB。");
      return;
    }

    const editor = richEditorRef.current;
    const selection = window.getSelection();
    const activeRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const savedRange = editor && activeRange && editor.contains(activeRange.commonAncestorContainer)
      ? activeRange.cloneRange()
      : null;
    showPasteStatus("正在插入图片…");

    try {
      const attachments = await Promise.all(supportedFiles.map((file) => attachmentRepository.importImage(file, file.name)));
      if (!editor) return;
      editor.focus({ preventScroll: true });
      if (savedRange && selection) {
        selection.removeAllRanges();
        selection.addRange(savedRange);
      } else {
        placeCaretAtEnd(editor);
      }
      attachments.forEach((attachment, index) => {
        const suffix = attachments.length > 1 ? index + 1 : "";
        const source = attachmentUri(attachment.id);
        document.execCommand("insertHTML", false, `<img src="${transparentEditorPixel}" data-attachment-id="${attachment.id}" data-attachment-source="${source}" alt="粘贴图片${suffix}"><br>`);
      });
      syncRichBody();
      showPasteStatus(attachments.length > 1 ? `已插入 ${attachments.length} 张图片。` : "图片已插入正文。");
    } catch (error) {
      showPasteStatus(error instanceof Error ? error.message : "图片读取失败，请重新复制后再试。");
    }
  }

  return (
    <div className="workbench-editor immersive-editor" onKeyDown={handleEditorKeyDown}>
      <header className="editor-toolbar"><div><Button variant="ghost" size="small" type="button" onClick={onCancel}>← 取消</Button><span>{draft.id ? "编辑笔记" : "新建笔记"}</span></div><div className="editor-toolbar-actions"><div className="editor-history-actions" aria-label="编辑历史"><Button variant="ghost" size="small" type="button" disabled={editorMode === "markdown" && !historyAvailability.canUndo} onMouseDown={(event) => event.preventDefault()} onClick={() => runEditorHistory("undo")} title="撤回（Ctrl+Z）">↶ 撤回</Button><Button variant="ghost" size="small" type="button" disabled={editorMode === "markdown" && !historyAvailability.canRedo} onMouseDown={(event) => event.preventDefault()} onClick={() => runEditorHistory("redo")} title="重做（Ctrl+Shift+Z / Ctrl+Y）">↷ 重做</Button></div><small><kbd>Ctrl</kbd> + <kbd>S</kbd></small><Button variant="primary" disabled={saving} onClick={onSave}>{saving ? "保存中…" : "保存"}</Button></div></header>
      <div className="editor-scroll" ref={editorScrollRef}><div className="editor-paper">
        <section className="editor-writing-pane">
          <input ref={titleRef} className="editor-title" aria-label="笔记标题" autoFocus={!appendMode} value={draft.title} onBeforeInput={(event) => rememberSelection("title", event.currentTarget)} onChange={(event) => update("title", event.target.value)} placeholder="这篇笔记的标题" />
          <div className="markdown-toolbar" aria-label="正文格式工具">
            <div className="markdown-format-actions">
              <Button variant="ghost" size="small" type="button" title="一级标题（再次点击恢复正文）" onMouseDown={(event) => event.preventDefault()} onClick={() => toggleHeading(1)}>一级标题</Button>
              <Button variant="ghost" size="small" type="button" title="二级标题（再次点击恢复正文）" onMouseDown={(event) => event.preventDefault()} onClick={() => toggleHeading(2)}>二级标题</Button>
              <Button variant="ghost" size="small" type="button" title="三级标题（再次点击恢复正文）" onMouseDown={(event) => event.preventDefault()} onClick={() => toggleHeading(3)}>三级标题</Button>
              <Button variant="ghost" size="small" type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => applyFormat("**", "**", "bold")}>加粗</Button>
              <Button variant="ghost" size="small" type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => applyFormat("> ", "", "formatBlock", "blockquote")}>引用</Button>
              <Button variant="ghost" size="small" type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => applyFormat("- ", "", "insertUnorderedList")}>列表</Button>
              <Button variant="ghost" size="small" type="button" onMouseDown={(event) => event.preventDefault()} onClick={applyLink}>链接</Button>
            </div>
            <div className="editor-preview-toggle" aria-label="编辑模式">
              <Button variant={editorMode === "visual" ? "secondary" : "ghost"} size="small" aria-pressed={editorMode === "visual"} className={editorMode === "visual" ? "active" : ""} onClick={() => setEditorMode("visual")}>所见即所得</Button>
              <Button variant={editorMode === "markdown" ? "secondary" : "ghost"} size="small" aria-pressed={editorMode === "markdown"} className={editorMode === "markdown" ? "active" : ""} onClick={() => setEditorMode("markdown")}>Markdown 源码</Button>
            </div>
          </div>
          <div className={`editor-compose ${editorMode === "markdown" ? "with-preview markdown-mode" : "visual-mode"}`}
            onClickCapture={variant === "asaba" ? lightbox.openImage : undefined}>
            <div className={`editor-visual-pane ${editorMode === "visual" ? "" : "editor-pane-hidden"}`}>
              <div className="editor-pane-label"><strong>正文</strong><span className={pasteStatus ? "status" : ""}>{pasteStatus || "直接排版输入 · 支持 Ctrl+V 粘贴图片"}</span></div>
              <div ref={richEditorRef} className={`editor-rich-surface desktop-markdown ${draft.body.trim() ? "" : "empty"}`} contentEditable suppressContentEditableWarning role="textbox" aria-label="笔记正文，可直接排版编辑" aria-multiline="true" data-placeholder="从这里开始写。选中文字后可设置标题、加粗、引用、列表和链接。" onInput={syncRichBody} onPaste={(event) => void pasteIntoRichEditor(event)} />
            </div>
            <div className={`editor-source-pane ${editorMode === "markdown" ? "" : "editor-pane-hidden"}`}>
              <div className="editor-pane-label"><strong>正文</strong><span className={pasteStatus ? "status" : ""}>{pasteStatus || "支持直接 Ctrl+V 粘贴图片"}</span></div>
              <textarea ref={bodyRef} className="editor-body" aria-label="笔记正文 Markdown 源码" value={draft.body} onBeforeInput={(event) => rememberSelection("body", event.currentTarget)} onChange={(event) => update("body", event.target.value)} onPaste={(event) => void pasteImages(event)} placeholder="从这里开始写。可以直接使用标题、列表、引用、链接、表格和任务清单……" />
            </div>
            <section className={`editor-live-preview ${editorMode === "markdown" ? "" : "editor-pane-hidden"}`} aria-label="实时预览"><div className="editor-pane-label"><strong>实时预览</strong><span>与阅读页同步</span></div><div className="editor-preview-document"><h1>{draft.title || "未命名笔记"}</h1>{draft.body.trim() ? <MarkdownDocument body={draft.body} title={draft.title} attachmentRepository={attachmentRepository} /> : <p className="editor-preview-empty">开始输入后，这里会显示最终排版。</p>}</div></section>
            <div ref={richSeedRef} className="editor-rich-seed" aria-hidden="true"><MarkdownDocument body={draft.body} attachmentRepository={attachmentRepository} onAttachmentReady={syncLoadedAttachments} /></div>
          </div>
        </section>
        <aside className="editor-metadata new-note-metadata" aria-label="笔记信息">
          <header className="note-metadata-header"><div><span>笔记信息</span><strong>整理与关联</strong></div><p>写作时随手补充，留空也可以保存。</p></header>
          <fieldset>
            <legend><strong>主分类</strong></legend>
            {variant === "asaba" ? <SelectMenu label="主分类" value={asabaNoteCategory(draft)}
              onChange={(value) => commit(withAsabaNoteCategory(draft, value as AsabaNoteView))}
              options={asabaCategoryOptions} /> : (
              <div className="note-category-picker">
                {NOTE_CATEGORY_OPTIONS.map((option) => (
                  <button aria-pressed={category === option.value} className={category === option.value ? "active" : ""} type="button"
                    key={option.value} onClick={() => update("category", option.value)}>
                    <strong>{option.label}</strong><span>{option.description}</span><i className="note-category-status" aria-hidden="true">✓</i>
                  </button>
                ))}
              </div>
            )}
          </fieldset>
          {taxonomyAction}
          <label className="metadata-topic"><span><strong>自由标签</strong><small>可选，用逗号分隔</small></span><input ref={tagsRef} value={tagInput ?? draft.tags.join("，")} onBeforeInput={(event) => rememberSelection("tags", event.currentTarget)} onBlur={() => setTagInput(null)} onChange={(event) => { setTagInput(event.target.value); update("tags", splitNoteTags(event.target.value)); }} placeholder="沟通，边界，写作" /></label>
          <details className="metadata-more-relations">
            <summary><span><strong>项目与来源</strong><small>需要时再补充</small></span><i><span className="metadata-expand-label">展开</span><span className="metadata-collapse-label">收起</span></i></summary>
            <div className="metadata-grid">
              <label className="metadata-project"><span>关联项目</span><SelectMenu label="关联项目" value={selectedProjectId} onChange={(value) => { if (value === selectedProjectId) return; const project = projects.find((item) => item.id === value); commit({ ...draft, projectId: project?.id || "", project: project?.title || "" }); }} options={projectOptions} /></label>
              <label className="metadata-source"><span>来源</span><SelectMenu label="来源" value={sourceKind} onChange={updateSource} options={NOTE_SOURCE_OPTIONS.map((source) => ({ value: source, label: source }))} /></label>
              <label className="metadata-source-link"><span>来源链接</span><input ref={sourceUrlRef} type="url" value={sourceUrl} onBeforeInput={(event) => rememberSelection("sourceUrl", event.currentTarget)} onChange={(event) => updateSource(sourceKind, event.target.value)} placeholder="可选" /></label>
            </div>
          </details>
          <small className="metadata-auto-note">摘要与时间等信息由系统自动维护。</small>
        </aside>
      </div></div>
      {variant === "asaba" && <AsabaImageLightbox image={lightbox.image} status={lightbox.status} onClose={lightbox.closeImage} />}
    </div>
  );
}

type RichMarkdownState = {
  images: Array<{ id: string; source: string }>;
  imageIds: Map<string, string>;
};

function richTextToMarkdown(root: HTMLElement) {
  const state: RichMarkdownState = { images: [], imageIds: new Map() };
  const content = Array.from(root.childNodes).map((node) => serializeRichNode(node, state)).join("");
  const body = content
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!state.images.length) return body;
  const references = state.images.map((image) => `[${image.id}]: ${image.source}`).join("\n");
  return `${body}${body ? "\n\n" : ""}${references}`;
}

function serializeRichNode(node: Node, state: RichMarkdownState): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeRichText(node.textContent || "");
  if (!(node instanceof HTMLElement)) return "";
  const tag = node.tagName.toLowerCase();
  const children = () => Array.from(node.childNodes).map((child) => serializeRichNode(child, state)).join("");
  const block = (prefix = "") => {
    const value = children().trim();
    return value ? `${prefix}${value}\n\n` : "";
  };

  if (tag === "br") return "\n";
  if (tag === "p" || tag === "div") return block();
  if (/^h[1-6]$/.test(tag)) return block(`${"#".repeat(Number(tag[1]))} `);
  if (tag === "strong" || tag === "b") return `**${children()}**`;
  if (tag === "em" || tag === "i") return `*${children()}*`;
  if (tag === "del" || tag === "s") return `~~${children()}~~`;
  if (tag === "blockquote") {
    const value = children().trim();
    return value ? `${value.split("\n").map((line) => `> ${line}`).join("\n")}\n\n` : "";
  }
  if (tag === "ul" || tag === "ol") return serializeRichList(node, state, tag === "ol");
  if (tag === "li") return children();
  if (tag === "a") {
    const href = node.getAttribute("href")?.trim();
    const label = children() || escapeRichText(href || "链接");
    return href ? `[${label}](${href.replace(/\s/g, "%20").replace(/\)/g, "%29")})` : label;
  }
  if (tag === "img" || node.classList.contains("attachment-missing")) {
    const alt = (node.getAttribute("alt") || node.getAttribute("aria-label") || "图片").replace(/[\[\]]/g, "");
    const attachmentSource = node.dataset.attachmentSource
      || (node.dataset.attachmentId ? attachmentUri(node.dataset.attachmentId) : "");
    if (attachmentSource) return `![${alt}](${attachmentSource})`;
    const source = node.getAttribute("src")?.trim() || "";
    if (!source) return "";
    if (/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(source)) {
      let id = state.imageIds.get(source);
      if (!id) {
        id = `visual-image-${state.images.length + 1}`;
        state.imageIds.set(source, id);
        state.images.push({ id, source });
      }
      return `![${alt}][${id}]`;
    }
    return `![${alt}](${source.replace(/\s/g, "%20").replace(/\)/g, "%29")})`;
  }
  if (tag === "pre") return `\`\`\`\n${node.textContent || ""}\n\`\`\`\n\n`;
  if (tag === "code") return `\`${(node.textContent || "").replace(/`/g, "\\`")}\``;
  if (tag === "hr") return "---\n\n";
  if (tag === "table") return serializeRichTable(node, state);
  if (tag === "input") return "";
  return children();
}

function serializeRichList(list: HTMLElement, state: RichMarkdownState, ordered: boolean) {
  const items = Array.from(list.children).filter((child) => child.tagName.toLowerCase() === "li");
  const lines = items.map((item, index) => {
    const checkbox = Array.from(item.children).find((child) => (
      child instanceof HTMLInputElement && child.type === "checkbox"
    )) as HTMLInputElement | undefined;
    const content = Array.from(item.childNodes)
      .filter((child) => child !== checkbox)
      .map((child) => serializeRichNode(child, state))
      .join("")
      .trim()
      .replace(/\n{2,}/g, "\n")
      .replace(/\n/g, "\n  ");
    const marker = ordered ? `${index + 1}. ` : checkbox ? `- [${checkbox.checked ? "x" : " "}] ` : "- ";
    return `${marker}${content}`;
  });
  return lines.length ? `${lines.join("\n")}\n\n` : "";
}

function serializeRichTable(table: HTMLElement, state: RichMarkdownState) {
  const rows = Array.from(table.querySelectorAll("tr")).map((row) => Array.from(row.children)
    .filter((cell) => ["th", "td"].includes(cell.tagName.toLowerCase()))
    .map((cell) => Array.from(cell.childNodes).map((child) => serializeRichNode(child, state)).join("").replace(/\s+/g, " ").trim()));
  if (!rows.length || !rows[0].length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const renderRow = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => row[index] || "").join(" | ")} |`;
  return `${renderRow(rows[0])}\n${renderRow(Array.from({ length: width }, () => "---"))}\n${rows.slice(1).map(renderRow).join("\n")}\n\n`;
}

function escapeRichText(value: string) {
  return value
    .replace(/\u00a0/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\*/g, "\\*")
    .replace(/_/g, "\\_")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\|/g, "\\|")
    .replace(/(^|\n)(\s*)([#>+\-])(?=\s)/g, "$1$2\\$3")
    .replace(/(^|\n)(\s*)(\d+)\.(?=\s)/g, "$1$2$3\\.");
}

function placeCaretAtEnd(element: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
