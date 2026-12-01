import { useState } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { Article } from "../../app/types";
import { Button } from "../DesktopControls";
import { asabaCategoryLabels } from "./asabaNoteTaxonomy";
import { applyNoteTaxonomy, suggestNoteTaxonomy, taxonomyError, type NoteTaxonomySuggestion, type TaxonomyProject } from "./asabaNoteTaxonomyApi";

type Props = {
  note: Article;
  projects: TaxonomyProject[];
  repository: Pick<SqliteArticleRepository, "listSummaryFacets">;
  busy: boolean;
  onApply: (note: Article) => boolean | Promise<boolean>;
};

export function AsabaNoteTaxonomySuggestion({ note, projects, repository, busy, onApply }: Props) {
  const [suggestion, setSuggestion] = useState<{ draft: Article; value: NoteTaxonomySuggestion } | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const current = suggestion?.draft.body === note.body && suggestion.draft.title === note.title ? suggestion.value : null;
  const projectTitle = projects.find(({ id, status }) => id === current?.projectId && status !== "completed")?.title;

  async function suggest() {
    setLoading(true);
    setError("");
    setSuggestion(null);
    try {
      const [value] = await suggestNoteTaxonomy([{ ...note, id: note.id || "current-draft" }], projects, repository);
      if (!value) throw new Error("这一篇暂未返回可用建议。");
      setSuggestion({ draft: note, value });
    } catch (error) {
      setError(taxonomyError(error, "无法获取归类建议。"));
    } finally {
      setLoading(false);
    }
  }

  async function apply() {
    if (!current) return;
    setApplying(true);
    setError("");
    try {
      if (await onApply(applyNoteTaxonomy(note, current, projects))) setSuggestion(null);
    } catch (error) {
      setError(taxonomyError(error, "无法应用归类建议。"));
    } finally {
      setApplying(false);
    }
  }

  return <div className="asaba-note-ai">
    {!current && <Button size="small" variant="ghost" disabled={busy || loading || !note.body.trim()} onClick={() => void suggest()}>
      {loading ? "正在建议分类…" : "✦ AI 归类与标签"}
    </Button>}
    {current && <div className="asaba-note-suggestion">
      <div className="asaba-note-meta">
        <span className="asaba-note-category">{asabaCategoryLabels[current.category]}</span>
        {current.tags.map((tag) => <span key={tag}>{tag}</span>)}
        {projectTitle && <span className="asaba-note-project">关联 {projectTitle}</span>}
      </div>
      <div className="asaba-v2-card-actions">
        <Button size="small" variant="primary" disabled={busy || applying} onClick={() => void apply()}>一键应用</Button>
        <Button size="small" variant="ghost" disabled={applying} onClick={() => setSuggestion(null)}>忽略</Button>
      </div>
      {!note.summary.trim() && current.summary && <p className="asaba-v2-card-meta asaba-note-suggested-summary">建议摘要 {current.summary}</p>}
    </div>}
    {error && <p className="asaba-v2-card-meta" role="alert">{error}</p>}
  </div>;
}
