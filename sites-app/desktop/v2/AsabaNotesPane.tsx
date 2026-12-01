import "./asaba-notes.css";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import type { AttachmentRepository } from "../../app/data/attachment-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { Article, StoredArticle } from "../../app/types";
import { Button, SelectMenu, useConfirmDialog } from "../DesktopControls";
import { AsabaImageLightbox, useAsabaImageLightbox } from "./AsabaImageLightbox";
import { AsabaNoteDraftBanner } from "./AsabaNoteDraftBanner";
import AsabaNotesGallery from "./AsabaNotesGallery";
import { AsabaNoteTaxonomySuggestion } from "./AsabaNoteTaxonomySuggestion";
import { asabaCategoryOptions, asabaNoteCategory, withAsabaNoteCategory, type AsabaNoteView } from "./asabaNoteTaxonomy";
import { taxonomyError } from "./asabaNoteTaxonomyApi";
import { createNoteDraft, prepareNoteForSave } from "./asabaNoteDraft";
import {
  clearNoteDraft, isNoteDraftDirty, listNoteDrafts, noteDraftKey, saveNoteDraft, type StoredNoteDraft,
} from "./asabaNoteDraftStorage";

const ArticleEditor = lazy(() => import("../ArticleEditor"));
const NoteDocument = lazy(async () => ({ default: (await import("../MarkdownDocument")).MarkdownDocument }));

type Edit = { draft: Article; baseline: Article };
type Props = {
  noteRequest: { id: string | null } | null;
  repository: SqliteArticleRepository;
  attachmentRepository: AttachmentRepository;
  projects: ProjectSummary[];
  revision: number;
  onChanged: () => void;
  onNotice: (message: string) => void;
  onDraftPresenceChange: (hasDraft: boolean) => void;
  onOpenProfile: () => void;
};

export default function AsabaNotesPane({ noteRequest, repository, attachmentRepository, projects, revision, onChanged, onNotice, onDraftPresenceChange, onOpenProfile }: Props) {
  const confirm = useConfirmDialog();
  const [opened, setOpened] = useState<StoredArticle | null>(null);
  const [editing, setEditing] = useState<Edit | null>(null);
  const [storedDrafts, setStoredDrafts] = useState(listNoteDrafts);
  const [reading, setReading] = useState(Boolean(noteRequest?.id));
  const [busy, setBusy] = useState(false);
  const readRequest = useRef(0);
  const handledNoteRequest = useRef<Props["noteRequest"]>(null);
  const persistedEdit = useRef<Edit | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lightbox = useAsabaImageLightbox(attachmentRepository);
  const dirty = Boolean(editing && isNoteDraftDirty(editing.draft, editing.baseline));
  const hasDraft = dirty || storedDrafts.length > 0;

  function refreshDrafts() {
    setStoredDrafts(listNoteDrafts());
  }

  function startEditing(baseline: Article, recovered?: StoredNoteDraft) {
    const edit = { baseline, draft: recovered ? { ...baseline, ...recovered.changes } : baseline };
    persistedEdit.current = recovered ? edit : null;
    setEditing(edit);
  }

  function leaveEditor() {
    clearTimeout(draftTimer.current);
    persistedEdit.current = null;
    setEditing(null);
    refreshDrafts();
  }

  async function openNote(id: string, recovered?: StoredNoteDraft) {
    const request = ++readRequest.current;
    setReading(true);
    try {
      const note = await repository.get(id);
      if (request !== readRequest.current) return;
      if (!note) throw new Error("这条笔记已不可用。");
      setOpened(note);
      if (recovered) startEditing(note, recovered);
    } catch (error) {
      if (request === readRequest.current) onNotice(error instanceof Error ? error.message : "读取笔记失败。");
    } finally {
      if (request === readRequest.current) setReading(false);
    }
  }

  function persistEdit(edit: Edit) {
    if (!isNoteDraftDirty(edit.draft, edit.baseline)) {
      if (persistedEdit.current?.baseline !== edit.baseline) return true;
      if (!clearNoteDraft(noteDraftKey(edit.draft.id))) return false;
      persistedEdit.current = null;
    } else if (persistedEdit.current !== edit) {
      if (!saveNoteDraft(edit.draft, edit.baseline)) return false;
      persistedEdit.current = edit;
    }
    return true;
  }

  const applyNoteRequest = useEffectEvent((request: NonNullable<Props["noteRequest"]>) => {
    if (!request.id) {
      if (editing) return;
      readRequest.current += 1;
      setOpened(null);
      setReading(false);
      return;
    }
    if (editing) {
      if (editing.draft.id === request.id) return;
      if (!persistEdit(editing)) {
        onNotice("无法暂存原笔记草稿。请保存修改后再打开其他笔记。");
        return;
      }
      leaveEditor();
      if (dirty) onNotice("原笔记草稿已暂存");
    }
    lightbox.closeImage();
    void openNote(request.id);
  });

  useEffect(() => {
    if (!noteRequest || busy || handledNoteRequest.current === noteRequest) return;
    handledNoteRequest.current = noteRequest;
    applyNoteRequest(noteRequest);
  }, [noteRequest, busy]);

  const persistCurrentEdit = useEffectEvent((reportFailure = false) => {
    if (editing && !persistEdit(editing) && reportFailure) {
      onNotice("本地草稿暂存失败，请保存笔记以保留修改。");
    }
  });

  useEffect(() => {
    if (!editing) return;
    if (!dirty) {
      persistCurrentEdit();
      return;
    }
    draftTimer.current = setTimeout(() => persistCurrentEdit(true), 500);
    return () => clearTimeout(draftTimer.current);
  }, [editing, dirty]);

  useEffect(() => {
    const onPageHide = () => persistCurrentEdit();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      persistCurrentEdit();
      readRequest.current += 1;
      handledNoteRequest.current = null;
    };
  }, []);

  useEffect(() => onDraftPresenceChange(hasDraft), [hasDraft, onDraftPresenceChange]);

  function editNote(note: Article) {
    if (storedDrafts.some(({ key }) => key === noteDraftKey(note.id))) {
      onNotice("这条笔记已有未保存草稿，请继续编辑或丢弃草稿。");
      return;
    }
    startEditing(note);
  }

  function resumeDraft(recovered: StoredNoteDraft) {
    if (!recovered.noteId) startEditing(createNoteDraft(), recovered);
    else if (opened?.id === recovered.noteId) startEditing(opened, recovered);
    else void openNote(recovered.noteId, recovered);
  }

  function discardDraft(recovered: StoredNoteDraft) {
    if (!clearNoteDraft(recovered.key)) onNotice("无法丢弃本地草稿。");
    refreshDrafts();
  }

  async function cancelEditing() {
    if (!editing || busy) return;
    if (dirty) {
      setBusy(true);
      try {
        if (!await confirm({
          title: "放弃本次未保存的修改？",
          subject: editing.draft.title.trim() || "未命名笔记",
          description: "确认后会退出编辑并移除这份本地草稿。",
          confirmLabel: "放弃修改",
        })) return;
      } finally {
        setBusy(false);
      }
      if (!clearNoteDraft(noteDraftKey(editing.draft.id))) {
        onNotice("无法清除本地草稿，编辑仍保留。");
        return;
      }
    } else if (!persistEdit(editing)) {
      onNotice("无法清除本地草稿，编辑仍保留。");
      return;
    }
    leaveEditor();
  }

  async function save() {
    if (!editing || busy) return;
    const { draft, baseline } = editing;
    if (!draft.title.trim() || !draft.body.trim()) {
      onNotice("请填写标题与正文。");
      return;
    }
    setBusy(true);
    try {
      const saved = await repository.save(prepareNoteForSave(draft, draft.id ? baseline : null), { attachments: attachmentRepository });
      const draftCleared = clearNoteDraft(noteDraftKey(draft.id));
      setOpened(saved);
      leaveEditor();
      onChanged();
      onNotice(draftCleared ? draft.id ? "修改已保存。" : "新笔记已保存。" : "笔记已保存，本地草稿暂时无法清除。");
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
      const draftCleared = clearNoteDraft(noteDraftKey(note.id));
      refreshDrafts();
      setOpened(null);
      onChanged();
      onNotice(draftCleared ? "笔记已删除。" : "笔记已删除，本地草稿暂时无法清除。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "删除笔记失败。");
    } finally {
      setBusy(false);
    }
  }

  const projectTitle = projects.find(({ id }) => id === opened?.projectId)?.title || opened?.project;

  async function saveReadingMetadata(note: Article) {
    if (busy) return false;
    setBusy(true);
    try {
      setOpened(await repository.save(note));
      onChanged();
      onNotice("笔记分类信息已保存。");
      return true;
    } catch (error) {
      onNotice(taxonomyError(error, "无法保存笔记分类信息。"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="asaba-notes-workspace">
      <div hidden={reading || !!editing || !!opened}>
        <AsabaNotesGallery repository={repository} projects={projects} revision={revision} onOpen={(id) => void openNote(id)}
          draftBanner={<AsabaNoteDraftBanner drafts={storedDrafts} busy={busy} onResume={resumeDraft} onDiscard={discardDraft} />}
          onCreate={() => editNote(createNoteDraft())} onOpenProfile={onOpenProfile} onChanged={onChanged} />
      </div>
      {reading ? <p className="asaba-v2-card-meta" role="status">正在打开笔记…</p> : editing ? (
        <section className="asaba-v2-section asaba-note-editor document-stage" inert={busy}>
          <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
            <ArticleEditor draft={editing.draft} variant="asaba" attachmentRepository={attachmentRepository} projects={projects} saving={busy}
              onChange={(draft) => setEditing((current) => current?.baseline === editing.baseline ? { ...current, draft } : current)}
              taxonomyAction={<AsabaNoteTaxonomySuggestion key={editing.draft.id} note={editing.draft} repository={repository} projects={projects} busy={busy}
                onApply={(draft) => { setEditing((current) => current?.baseline === editing.baseline ? { ...current, draft } : current); return true; }} />}
              onCancel={() => void cancelEditing()} onSave={() => void save()} />
          </Suspense>
        </section>
      ) : opened && (
        <section className="asaba-v2-section asaba-note-reading">
          <header className="asaba-note-reading-head">
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setOpened(null)}>← 返回笔记列表</Button>
            <div className="asaba-v2-page-head">
              <h1>{opened.title}</h1>
              <div className="asaba-v2-head-actions">
                <Button size="small" variant="secondary" disabled={busy} onClick={() => editNote(opened)}>编辑</Button>
                <Button size="small" variant="danger" disabled={busy} onClick={() => void remove(opened)}>删除</Button>
              </div>
            </div>
            <div className="asaba-note-meta">
              <SelectMenu label="主分类" value={asabaNoteCategory(opened)} options={asabaCategoryOptions} disabled={busy}
                onChange={(value) => {
                  if (value !== asabaNoteCategory(opened)) void saveReadingMetadata(withAsabaNoteCategory(opened, value as AsabaNoteView));
                }} />
              <time dateTime={opened.updated}>{opened.updated.slice(0, 10)}</time>
              {projectTitle && <span className="asaba-note-project">{projectTitle}</span>}
              {opened.tags.map((tag, index) => <span key={index}>{tag}</span>)}
            </div>
            <AsabaNoteTaxonomySuggestion key={opened.id} note={opened} repository={repository} projects={projects} busy={busy} onApply={saveReadingMetadata} />
          </header>
          <AsabaNoteDraftBanner drafts={storedDrafts.filter(({ noteId }) => noteId === opened.id)} reading busy={busy}
            onResume={resumeDraft} onDiscard={discardDraft} />
          <article className="asaba-note-document" onClickCapture={lightbox.openImage}>
            <Suspense fallback={<p role="status">正在排版正文…</p>}>
              <NoteDocument body={opened.body} title={opened.title} attachmentRepository={attachmentRepository} />
            </Suspense>
          </article>
        </section>
      )}
      <AsabaImageLightbox image={lightbox.image} status={lightbox.status} onClose={lightbox.closeImage} />
    </div>
  );
}
