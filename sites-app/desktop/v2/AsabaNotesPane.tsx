import "./asaba-notes.css";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { AttachmentRepository } from "../../app/data/attachment-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { Article, StoredArticle } from "../../app/types";
import { Button, useConfirmDialog } from "../DesktopControls";
import AsabaNotesGallery from "./AsabaNotesGallery";
import { createNoteDraft, prepareNoteForSave } from "./asabaNoteDraft";

const ArticleEditor = lazy(() => import("../ArticleEditor"));
const NoteDocument = lazy(async () => ({ default: (await import("../MarkdownDocument")).MarkdownDocument }));

type Props = {
  initialNoteId: string | null;
  repository: SqliteArticleRepository;
  attachmentRepository: AttachmentRepository;
  projects: ProjectSummary[];
  revision: number;
  onChanged: () => void;
  onNotice: (message: string) => void;
  onOpenProfile: () => void;
};

export default function AsabaNotesPane({ initialNoteId, repository, attachmentRepository, projects, revision, onChanged, onNotice, onOpenProfile }: Props) {
  const confirm = useConfirmDialog();
  const [opened, setOpened] = useState<StoredArticle | null>(null);
  const [draft, setDraft] = useState<Article | null>(null);
  const [reading, setReading] = useState(Boolean(initialNoteId));
  const [busy, setBusy] = useState(false);
  const readRequest = useRef(0);

  const openNote = useCallback(async (id: string) => {
    const request = ++readRequest.current;
    setReading(true);
    try {
      const note = await repository.get(id);
      if (request !== readRequest.current) return;
      if (!note) throw new Error("这条笔记已不可用。");
      setOpened(note);
    } catch (error) {
      if (request === readRequest.current) onNotice(error instanceof Error ? error.message : "读取笔记失败。");
    } finally {
      if (request === readRequest.current) setReading(false);
    }
  }, [repository, onNotice]);

  useEffect(() => {
    if (initialNoteId) void openNote(initialNoteId);
    else {
      setOpened(null);
      setDraft(null);
      setReading(false);
    }
    return () => { readRequest.current += 1; };
  }, [initialNoteId, openNote]);

  async function save() {
    if (!draft || busy) return;
    if (!draft.title.trim() || !draft.body.trim()) {
      onNotice("请填写标题与正文。");
      return;
    }
    setBusy(true);
    try {
      const saved = await repository.save(prepareNoteForSave(draft, opened), { attachments: attachmentRepository });
      setOpened(saved);
      setDraft(null);
      onChanged();
      onNotice(draft.id ? "修改已保存。" : "新笔记已保存。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "保存笔记失败。");
    } finally {
      setBusy(false);
    }
  }

  async function remove(note: StoredArticle) {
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

  const projectTitle = projects.find(({ id }) => id === opened?.projectId)?.title || opened?.project;

  return (
    <div className="asaba-notes-workspace">
      <div hidden={reading || !!draft || !!opened}>
        <AsabaNotesGallery repository={repository} projects={projects} revision={revision} onOpen={(id) => void openNote(id)}
          onCreate={() => setDraft(createNoteDraft())} onOpenProfile={onOpenProfile} />
      </div>
      {reading ? <p className="asaba-v2-card-meta" role="status">正在打开笔记…</p> : draft ? (
        <section className="asaba-v2-section asaba-note-editor document-stage">
          <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
            <ArticleEditor draft={draft} variant="asaba" attachmentRepository={attachmentRepository} projects={projects} saving={busy}
              onChange={setDraft} onCancel={() => { if (!busy) setDraft(null); }} onSave={() => void save()} />
          </Suspense>
        </section>
      ) : opened && (
        <section className="asaba-v2-section asaba-note-reading">
          <header className="asaba-note-reading-head">
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setOpened(null)}>← 返回笔记列表</Button>
            <div className="asaba-v2-page-head">
              <h1>{opened.title}</h1>
              <div className="asaba-v2-head-actions">
                <Button size="small" variant="secondary" disabled={busy} onClick={() => setDraft(opened)}>编辑</Button>
                <Button size="small" variant="danger" disabled={busy} onClick={() => void remove(opened)}>删除</Button>
              </div>
            </div>
            <div className="asaba-note-meta">
              <time dateTime={opened.updated}>{opened.updated.slice(0, 10)}</time>
              {projectTitle && <span className="asaba-note-project">{projectTitle}</span>}
              {opened.tags.map((tag, index) => <span key={index}>{tag}</span>)}
            </div>
          </header>
          <article className="asaba-note-document">
            <Suspense fallback={<p role="status">正在排版正文…</p>}>
              <NoteDocument body={opened.body} title={opened.title} attachmentRepository={attachmentRepository} />
            </Suspense>
          </article>
        </section>
      )}
    </div>
  );
}
