import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { Button, SelectMenu, useConfirmDialog } from "../DesktopControls";
import { buildNoteDraft, noteDraftFields } from "./asabaNoteDraft";

const AiMarkdown = lazy(async () => ({ default: (await import("../AiMarkdown")).AiMarkdown }));

type Props = {
  initialNoteId: string | null;
  repository: SqliteArticleRepository;
  notes: StoredArticle[];
  projects: ProjectSummary[];
  query: string;
  onSearch: (query: string) => void;
  onChanged: (created?: boolean) => void;
  onNotice: (message: string) => void;
  onOpenProfile: () => void;
};

export default function AsabaNotesPane({ initialNoteId, repository, notes, projects, query, onSearch, onChanged, onNotice, onOpenProfile }: Props) {
  const confirm = useConfirmDialog();
  const [opened, setOpened] = useState<StoredArticle | null>(null);
  const [draft, setDraft] = useState<{ original: StoredArticle | null; fields: ReturnType<typeof noteDraftFields> } | null>(null);
  const [busy, setBusy] = useState(false);
  const readRequest = useRef(0);

  const openNote = useCallback(async (id: string) => {
    const request = ++readRequest.current;
    try {
      const note = await repository.get(id);
      if (readRequest.current !== request) return;
      if (!note) throw new Error("这条笔记已不可用。");
      setOpened(note);
    } catch (error) {
      if (readRequest.current === request) onNotice(error instanceof Error ? error.message : "读取笔记失败。");
    }
  }, [repository, onNotice]);

  useEffect(() => {
    if (initialNoteId) void openNote(initialNoteId);
    return () => { readRequest.current += 1; };
  }, [initialNoteId, openNote]);

  function edit(original: StoredArticle | null) {
    readRequest.current += 1;
    setDraft({ original, fields: noteDraftFields(original, projects) });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    try {
      const saved = await repository.save(buildNoteDraft(draft.original, draft.fields, projects));
      setOpened(saved);
      setDraft(null);
      onChanged(!draft.original);
      onNotice(draft.original ? "修改已保存。" : "新笔记已保存。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "保存笔记失败。");
    } finally {
      setBusy(false);
    }
  }

  async function remove(note: StoredArticle) {
    readRequest.current += 1;
    setBusy(true);
    try {
      if (!await confirm({ title: "删除这条笔记？", subject: note.title,
        description: "删除后将从笔记与资料列表移除，并随账户同步。",
        confirmLabel: "确认删除", tone: "danger" })) return;
      await repository.remove(note.id);
      setOpened(null);
      onChanged();
      onNotice("笔记已删除。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "删除笔记失败。");
    } finally {
      setBusy(false);
    }
  }

  function changeField(field: keyof ReturnType<typeof noteDraftFields>, value: string) {
    setDraft((current) => current && { ...current, fields: { ...current.fields, [field]: value } });
  }

  const projectOptions = [
    { value: "", label: "不关联项目" },
    ...projects.map(({ id, title }) => ({ value: id, label: title })),
  ];
  if (draft?.fields.projectId && !projectOptions.some(({ value }) => value === draft.fields.projectId)) {
    projectOptions.push({ value: draft.fields.projectId, label: draft.original?.project || "原关联项目" });
  }

  return (
    <section className="asaba-v2-section">
      <header className="asaba-v2-page-head">
        <h1>笔记与资料</h1>
        <div className="asaba-v2-head-actions">
          <Button size="small" variant="secondary" onClick={onOpenProfile}>编辑个人档案</Button>
          <Button size="small" variant="primary" disabled={busy || !!draft} onClick={() => edit(null)}>+ 新建笔记</Button>
        </div>
      </header>
      <div className="asaba-v2-notes-workspace">
        <aside className="asaba-v2-card asaba-v2-notes-list-pane">
          <div className="asaba-v2-note-search">
            <input aria-label="搜索笔记" value={query} placeholder="搜索笔记标题或内容…" onChange={(event) => onSearch(event.target.value)} />
          </div>
          <div className="asaba-v2-note-list">
            {notes.map((note) => (
              <div key={note.id} className={`asaba-v2-note-row${opened?.id === note.id ? " is-selected" : ""}`}>
                <div className="asaba-v2-note-meta">
                  <strong>{note.title}</strong>
                  <small>{note.summary || note.updated.slice(0, 10)}</small>
                </div>
                <Button size="small" variant="ghost" disabled={busy || !!draft} aria-label={`阅读 ${note.title}`} onClick={() => void openNote(note.id)}>阅读</Button>
              </div>
            ))}
            {notes.length === 0 && <p className="asaba-v2-card-meta">暂无匹配的本地笔记。</p>}
          </div>
        </aside>
        <article className="asaba-v2-card asaba-v2-notes-reader-pane">
          {draft ? (
            <form className="asaba-v2-inline-form" onSubmit={(event) => void save(event)}>
              <h2 className="asaba-v2-card-title">{draft.original ? "编辑笔记" : "新建笔记"}</h2>
              <label className="asaba-v2-field">标题<input required value={draft.fields.title} onChange={(event) => changeField("title", event.target.value)} /></label>
              <label className="asaba-v2-field">正文（支持 Markdown）<textarea required rows={10} value={draft.fields.body} onChange={(event) => changeField("body", event.target.value)} /></label>
              <div className="asaba-v2-field">关联项目<SelectMenu label="关联项目" value={draft.fields.projectId} options={projectOptions} onChange={(value) => changeField("projectId", value)} /></div>
              <label className="asaba-v2-field">标签（用逗号分隔）<input value={draft.fields.tags} onChange={(event) => changeField("tags", event.target.value)} /></label>
              <div className="asaba-v2-card-actions">
                <Button size="small" variant="primary" type="submit" disabled={busy || !draft.fields.title.trim() || !draft.fields.body.trim()}>保存笔记</Button>
                <Button size="small" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消编辑</Button>
              </div>
            </form>
          ) : opened ? (
            <>
              <header className="asaba-v2-card-head">
                <div>
                  <h2 className="asaba-v2-card-title">{opened.title}</h2>
                  <span className="asaba-v2-card-meta">{[opened.updated.slice(0, 10), opened.project, ...opened.tags].filter(Boolean).join(" · ")}</span>
                </div>
                <div className="asaba-v2-card-actions">
                  <Button size="small" variant="secondary" disabled={busy} onClick={() => edit(opened)}>编辑</Button>
                  <Button size="small" variant="danger" disabled={busy} onClick={() => void remove(opened)}>删除</Button>
                  <Button size="small" variant="ghost" disabled={busy} onClick={() => { readRequest.current += 1; setOpened(null); }}>关闭</Button>
                </div>
              </header>
              <div className="asaba-v2-note-reader">
                <Suspense fallback={<p className="asaba-v2-prewrap">{opened.body}</p>}>
                  <div className="asaba-v2-markdown"><AiMarkdown>{opened.body}</AiMarkdown></div>
                </Suspense>
              </div>
            </>
          ) : <div className="asaba-v2-reader-empty"><p>选择一篇笔记阅读，或新建笔记。</p></div>}
        </article>
      </div>
    </section>
  );
}
