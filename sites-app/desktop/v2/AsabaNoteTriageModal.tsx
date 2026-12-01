import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { StoredArticle } from "../../app/types";
import { Button, SelectMenu } from "../DesktopControls";
import { asabaCategoryOptions, asabaNoteCategory, isAsabaNoteCategory, splitAsabaNoteTags } from "./asabaNoteTaxonomy";
import { applyNoteTaxonomy, suggestNoteTaxonomy, taxonomyError, type NoteTaxonomySuggestion, type TaxonomyProject } from "./asabaNoteTaxonomyApi";

const batchSize = 12;
const categories = asabaCategoryOptions.filter(({ value }) => isAsabaNoteCategory(value));

type Row = {
  note: StoredArticle;
  suggestion: NoteTaxonomySuggestion;
  tags: string;
  selected: boolean;
  error?: string;
};

type Props = {
  repository: SqliteArticleRepository;
  projects: TaxonomyProject[];
  existingTags: string[];
  onChanged: () => void;
  onClose: () => void;
};

async function batchNotes(repository: SqliteArticleRepository, visited: Set<string>) {
  const notes: StoredArticle[] = [];
  for (let offset = 0; notes.length < batchSize; offset += batchSize) {
    const page = await repository.listSummaries(batchSize, offset, "", { view: "unclassified" });
    const ids = page.filter(({ id }) => !visited.has(id)).slice(0, batchSize - notes.length);
    const loaded = await Promise.all(ids.map(({ id }) => repository.get(id)));
    notes.push(...loaded.filter((note): note is StoredArticle => note !== null && asabaNoteCategory(note) === "unclassified"));
    if (page.length < batchSize) break;
  }
  return notes;
}

export default function AsabaNoteTriageModal({ repository, projects, existingTags, onChanged, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const visited = useRef(new Set<string>());
  const titleId = useId();
  const [rows, setRows] = useState<Row[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "saving">("loading");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const selected = rows.filter((row) => row.selected);

  async function load() {
    setPhase("loading");
    setError("");
    setMessage("");
    try {
      const notes = await batchNotes(repository, visited.current);
      if (!notes.length) {
        setRows([]);
        setFinished(true);
        setMessage("当前没有下一批可整理笔记。");
        return;
      }
      const suggestions = await suggestNoteTaxonomy(notes, projects, repository);
      const byId = new Map(suggestions.map((suggestion) => [suggestion.id, suggestion]));
      setRows(notes.flatMap((note) => {
        const suggestion = byId.get(note.id);
        return suggestion ? [{ note, suggestion, tags: suggestion.tags.join("，"), selected: true }] : [];
      }));
      for (const { id } of notes) visited.current.add(id);
      if (suggestions.length < notes.length) setMessage(`${notes.length - suggestions.length} 篇暂未得到建议，可单独重试。`);
    } catch (cause) {
      setError(taxonomyError(cause, "无法获取批量归类建议。"));
    } finally {
      setPhase("ready");
    }
  }

  const loadFirst = useEffectEvent(load);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const initial = setTimeout(() => void loadFirst(), 0);
    return () => { clearTimeout(initial); if (element?.open) element.close(); };
  }, []);

  function change(id: string, patch: Partial<Omit<Row, "note">>) {
    setRows((current) => current.map((row) => row.note.id === id ? { ...row, ...patch } : row));
  }

  async function apply() {
    if (phase !== "ready" || !selected.length) return;
    setPhase("saving");
    setError("");
    setMessage("");
    const saved = new Set<string>();
    const errors = new Map<string, string>();
    for (const { note, suggestion, tags } of selected) {
      try {
        // The preview's storage version protects newer edits made while the suggestions were open.
        await repository.save(applyNoteTaxonomy(note, { ...suggestion, tags: splitAsabaNoteTags(tags, existingTags) }, projects));
        saved.add(note.id);
      } catch (cause) {
        errors.set(note.id, taxonomyError(cause, "保存失败。"));
        visited.current.delete(note.id);
      }
    }
    setRows((current) => current.filter(({ note }) => !saved.has(note.id)).map((row) => ({
      ...row, error: errors.get(row.note.id) ?? row.error, selected: errors.has(row.note.id) ? false : row.selected,
    })));
    if (saved.size > 0) onChanged();
    setMessage(`已整理 ${saved.size} 篇。${errors.size ? ` ${errors.size} 篇保存失败，可重新载入后再试。` : ""}`);
    setPhase("ready");
  }

  return <dialog className="asaba-note-triage" ref={dialog} aria-labelledby={titleId} onCancel={(event) => {
    event.preventDefault();
    if (phase !== "saving") onClose();
  }}>
    <header className="asaba-v2-card-head">
      <h2 id={titleId}>整理未归类笔记</h2>
      <Button size="small" variant="ghost" disabled={phase === "saving"} onClick={onClose}>关闭</Button>
    </header>
    {phase === "loading" && <p role="status">正在生成本批归类建议…</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {rows.length > 0 && <ul className="asaba-note-triage-rows" inert={phase !== "ready"}>
      {rows.map(({ note, suggestion, tags, selected, error }) => {
        const project = projects.find(({ id }) => id === suggestion.projectId);
        return <li key={note.id}>
          <label className="asaba-note-triage-choice">
            <input type="checkbox" checked={selected} disabled={Boolean(error)} onChange={(event) => change(note.id, { selected: event.target.checked })} />
            <strong>{note.title}</strong>
          </label>
          {project && <p className="asaba-v2-card-meta">建议关联 {project.title}</p>}
          {!note.summary.trim() && suggestion.summary && <p className="asaba-v2-card-meta">建议摘要 {suggestion.summary}</p>}
          {error ? <p role="alert">{error}</p> : <div className="asaba-note-triage-fields">
            <SelectMenu label={`${note.title}的主分类`} value={suggestion.category} options={categories}
              onChange={(category) => { if (isAsabaNoteCategory(category)) change(note.id, { suggestion: { ...suggestion, category } }); }} />
            <input aria-label={`${note.title}的标签`} value={tags} maxLength={120} placeholder="多个标签用逗号分隔"
              onChange={(event) => change(note.id, { tags: event.target.value })} />
          </div>}
        </li>;
      })}
    </ul>}
    <footer className="asaba-v2-card-actions">
      {!finished && <Button size="small" variant="ghost" disabled={phase !== "ready"} onClick={() => void load()}>
        {error ? "重试" : "继续下一批"}
      </Button>}
      {rows.length > 0 && <Button size="small" variant="primary" disabled={!selected.length || phase !== "ready"} onClick={() => void apply()}>
        {phase === "saving" ? "正在保存…" : `一键应用已选（${selected.length} 篇）`}
      </Button>}
    </footer>
  </dialog>;
}
