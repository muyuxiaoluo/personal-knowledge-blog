import { useEffect, useMemo, useRef, useState } from "react";
import type { ArticleSummaryFilter, SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { Button, SelectMenu } from "../DesktopControls";
import { noteProjectOptions, plainNoteExcerpt } from "./asabaNoteCatalog";

const pageSize = 36;
const views = [
  { value: "all", label: "全部" },
  { value: "unclassified", label: "未归类" },
  { value: "sources", label: "资料收藏" },
] as const;
type View = typeof views[number]["value"];

type Props = {
  repository: SqliteArticleRepository;
  projects: ProjectSummary[];
  revision: number;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onOpenProfile: () => void;
};

const emptyFacets: Awaited<ReturnType<SqliteArticleRepository["listSummaryFacets"]>> = { projects: [], tags: [] };

export default function AsabaNotesGallery({ repository, projects, revision, onOpen, onCreate, onOpenProfile }: Props) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("all");
  const [projectKey, setProjectKey] = useState("");
  const [tag, setTag] = useState("");
  const [facets, setFacets] = useState(emptyFacets);
  const [notes, setNotes] = useState<StoredArticle[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);

  const options = useMemo(() => noteProjectOptions(facets.projects, projects), [facets.projects, projects]);
  const project = options.find(({ value }) => value === projectKey)?.project;
  const projectTitles = useMemo(() => new Map(projects.map(({ id, title }) => [id, title])), [projects]);
  const filter = useMemo<ArticleSummaryFilter>(() => ({
    view: view === "all" ? undefined : view, project, tag: tag || undefined,
  }), [view, project, tag]);

  useEffect(() => {
    let active = true;
    void repository.listSummaryFacets().then((next) => {
      if (active) setFacets(next);
    }).catch(() => {
      // Summary browsing stays available if the filter options fail to load.
    });
    return () => { active = false; };
  }, [repository, revision]);

  useEffect(() => {
    const token = ++request.current;
    setLoading(true);
    setError("");
    setMore(false);
    const timeout = setTimeout(() => {
      void repository.listSummaries(pageSize + 1, 0, query, filter).then((page) => {
        if (request.current !== token) return;
        setNotes(page.slice(0, pageSize));
        setMore(page.length > pageSize);
      }).catch(() => {
        if (request.current !== token) return;
        setNotes([]);
        setError("无法读取本地笔记。");
      }).finally(() => {
        if (request.current === token) setLoading(false);
      });
    }, query ? 150 : 0);
    return () => { clearTimeout(timeout); request.current += 1; };
  }, [repository, revision, query, filter]);

  async function loadMore() {
    if (loading) return;
    const token = ++request.current;
    setLoading(true);
    setError("");
    try {
      const page = await repository.listSummaries(pageSize + 1, notes.length, query, filter);
      if (request.current !== token) return;
      setNotes((current) => [...current, ...page.slice(0, pageSize)]);
      setMore(page.length > pageSize);
    } catch {
      if (request.current === token) setError("无法加载更多笔记，请重试。");
    } finally {
      if (request.current === token) setLoading(false);
    }
  }

  function chooseView(next: View) {
    setView(next);
    setProjectKey("");
    setTag("");
  }

  return (
    <section className="asaba-v2-section asaba-notes-gallery">
      <header className="asaba-v2-page-head">
        <h1>笔记与资料</h1>
        <div className="asaba-v2-head-actions">
          <Button size="small" variant="secondary" onClick={onOpenProfile}>编辑个人档案</Button>
          <Button size="small" variant="primary" onClick={onCreate}>+ 新建笔记</Button>
        </div>
      </header>
      <div className="asaba-note-filters">
        <input type="search" aria-label="搜索笔记" value={query} placeholder="搜索标题或内容…" onChange={(event) => setQuery(event.target.value)} />
        <div className="asaba-note-categories" role="group" aria-label="笔记分类">
          {views.map(({ value, label }) => (
            <Button key={value} size="small" variant="ghost" aria-pressed={view === value && !projectKey && !tag} onClick={() => chooseView(value)}>{label}</Button>
          ))}
          <SelectMenu label="按关联项目" value={projectKey} onChange={(value) => { chooseView("all"); setProjectKey(value); }}
            options={[{ value: "", label: "按关联项目" }, ...options]} />
          <SelectMenu label="常用标签" value={tag} onChange={(value) => { chooseView("all"); setTag(value); }}
            options={[{ value: "", label: "常用标签" }, ...facets.tags.map((value) => ({ value, label: value }))]} />
        </div>
      </div>
      <div className="asaba-note-grid" aria-busy={loading}>
        {notes.map((note) => {
          const title = projectTitles.get(note.projectId ?? "") || note.project;
          return <Button key={note.id} className="asaba-note-card" variant="ghost" aria-label={note.title}
            onClick={() => onOpen(note.id)}>
            <strong>{note.title}</strong>
            <span className="asaba-note-excerpt">{plainNoteExcerpt(note.summary) || "暂无摘要"}</span>
            <span className="asaba-note-meta">
              {title && <span className="asaba-note-project">{title}</span>}
              {note.tags.slice(0, 3).map((value, index) => <span key={index}>{value}</span>)}
              <time dateTime={note.updated}>{note.updated.slice(0, 10)}</time>
            </span>
          </Button>;
        })}
      </div>
      {error && <p className="asaba-v2-card-meta" role="alert">{error}</p>}
      {!notes.length && !error && <p className="asaba-v2-card-meta" role="status">{loading ? "正在加载笔记…" : "暂无匹配的本地笔记。"}</p>}
      {more && <div className="asaba-note-more"><Button variant="secondary" size="small" disabled={loading} onClick={() => void loadMore()}>{loading ? "正在加载…" : "加载更多"}</Button></div>}
    </section>
  );
}
