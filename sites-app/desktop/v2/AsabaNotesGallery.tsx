import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ArticleSummaryFilter, SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { Button, SelectMenu } from "../DesktopControls";
import { AsabaNoteSummaryGrid } from "./AsabaNoteSummaryGrid";
import { noteProjectOptions } from "./asabaNoteCatalog";
import { asabaCategoryOptions, type AsabaNoteView } from "./asabaNoteTaxonomy";

const pageSize = 36;
const previewSize = 6;
const views = [{ value: "all", label: "全部" }, ...asabaCategoryOptions] as const;
const NoteTriageModal = lazy(() => import("./AsabaNoteTriageModal"));
type View = "all" | AsabaNoteView;

type Props = {
  repository: SqliteArticleRepository;
  projects: ProjectSummary[];
  revision: number;
  draftBanner: ReactNode;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onOpenProfile: () => void;
  onChanged: () => void;
};

const emptyFacets: Awaited<ReturnType<SqliteArticleRepository["listSummaryFacets"]>> = { projects: [], tags: [], categoryCounts: {} };

export default function AsabaNotesGallery({ repository, projects, revision, draftBanner, onOpen, onCreate, onOpenProfile, onChanged }: Props) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("all");
  const [projectKey, setProjectKey] = useState("");
  const [tag, setTag] = useState("");
  const [facets, setFacets] = useState(emptyFacets);
  const [notes, setNotes] = useState<StoredArticle[]>([]);
  const [previews, setPreviews] = useState<Awaited<ReturnType<SqliteArticleRepository["listCategoryPreviewSummaries"]>>>({});
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [triage, setTriage] = useState(false);
  const request = useRef(0);
  const filters = useRef<HTMLDivElement>(null);

  const options = useMemo(() => noteProjectOptions(facets.projects, projects), [facets.projects, projects]);
  const project = options.find(({ value }) => value === projectKey)?.project;
  const projectTitles = useMemo(() => new Map(projects.map(({ id, title }) => [id, title])), [projects]);
  const filter = useMemo<ArticleSummaryFilter>(() => ({
    view: view === "all" ? undefined : view, project, tag: tag || undefined,
  }), [view, project, tag]);
  const unclassified = facets.categoryCounts?.unclassified ?? 0;
  const grouped = view === "all" && !query.trim() && !projectKey && !tag;
  const hasNotes = grouped ? Object.values(previews).some((items) => items.length > 0) : notes.length > 0;

  useEffect(() => {
    let active = true;
    void repository.listSummaryFacets().then((next) => {
      if (active) {
        setFacets(next);
        setTag((selected) => next.tags.includes(selected) ? selected : "");
      }
    }).catch(() => {
      // Summary browsing stays available if the filter options fail to load.
    });
    return () => { active = false; };
  }, [repository, revision]);

  useEffect(() => {
    if (projectKey && !project) setProjectKey("");
  }, [projectKey, project]);

  useEffect(() => {
    const token = ++request.current;
    setLoading(true);
    setError("");
    setMore(false);
    async function load() {
      try {
        if (grouped) {
          const page = await repository.listCategoryPreviewSummaries(previewSize);
          if (request.current === token) setPreviews(page);
        } else {
          const page = await repository.listSummaries(pageSize + 1, 0, query, filter);
          if (request.current !== token) return;
          setNotes(page.slice(0, pageSize));
          setMore(page.length > pageSize);
        }
      } catch {
        if (request.current !== token) return;
        setNotes([]);
        setPreviews({});
        setError("无法读取本地笔记。");
      } finally {
        if (request.current === token) setLoading(false);
      }
    }
    const timeout = setTimeout(() => void load(), query.trim() ? 150 : 0);
    return () => { clearTimeout(timeout); request.current += 1; };
  }, [repository, revision, query, filter, grouped]);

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

  return (
    <section className="asaba-v2-section asaba-notes-gallery">
      <header className="asaba-v2-page-head">
        <h1>笔记与资料</h1>
        <div className="asaba-v2-head-actions">
          <Button size="small" variant="secondary" onClick={onOpenProfile}>编辑个人档案</Button>
          <Button size="small" variant="primary" onClick={onCreate}>+ 新建笔记</Button>
        </div>
      </header>
      {draftBanner}
      <div className="asaba-note-filters" ref={filters}>
        <div className="asaba-note-category-row">
          <div className="asaba-note-categories" role="group" aria-label="笔记分类">
            {views.map(({ value, label }) => (
              <Button key={value} size="small" variant="ghost" aria-pressed={view === value} onClick={() => setView(value)}>
                {value === "unclassified" && unclassified > 0 ? `${label}（${unclassified}）` : label}
              </Button>
            ))}
          </div>
          {unclassified > 0 && <Button size="small" variant="secondary" onClick={() => setTriage(true)}>✦ 整理未归类（{unclassified}）</Button>}
        </div>
        <div className="asaba-note-search-row">
          <input type="search" aria-label="搜索笔记" value={query} placeholder="搜索标题或内容…" onChange={(event) => setQuery(event.target.value)} />
          <SelectMenu label="按关联项目" value={projectKey} onChange={setProjectKey}
            options={[{ value: "", label: "按关联项目" }, ...options]} />
          {facets.tags.length > 0 && <SelectMenu label="按标签" value={tag} onChange={setTag}
            className={`asaba-note-tag-select${tag ? " asaba-note-tag-selected" : ""}`}
            options={[{ value: "", label: "全部标签" }, ...facets.tags.map((value) => ({ value, label: value }))]} />}
        </div>
      </div>
      {grouped ? <div className="asaba-note-groups" aria-busy={loading}>
        {asabaCategoryOptions.map(({ value, label }) => {
          const items = previews[value];
          if (!items?.length) return null;
          const count = facets.categoryCounts?.[value] ?? items.length;
          return <section className="asaba-note-group" key={value} aria-label={label}>
            <header className="asaba-note-group-head">
              <h2>{label} <span>{count} 篇</span></h2>
              <div className="asaba-v2-head-actions">
                {value === "unclassified" && <Button size="small" variant="ghost" onClick={() => setTriage(true)}>✦ AI 整理</Button>}
                {count > previewSize && <Button size="small" variant="ghost" onClick={() => {
                  setView(value);
                  filters.current?.scrollIntoView({ block: "start" });
                }}>查看全部 →</Button>}
              </div>
            </header>
            <AsabaNoteSummaryGrid notes={items} projectTitles={projectTitles} showCategory={false} onOpen={onOpen} />
          </section>;
        })}
      </div> : <AsabaNoteSummaryGrid notes={notes} projectTitles={projectTitles} loading={loading} onOpen={onOpen} />}
      {error && <p className="asaba-v2-card-meta" role="alert">{error}</p>}
      {!hasNotes && !error && <p className="asaba-v2-card-meta" role="status">{loading ? "正在加载笔记…" : "暂无匹配的本地笔记。"}</p>}
      {!grouped && more && <div className="asaba-note-more"><Button variant="secondary" size="small" disabled={loading} onClick={() => void loadMore()}>{loading ? "正在加载…" : "加载更多"}</Button></div>}
      {triage && <Suspense fallback={<p role="status">正在打开批量整理…</p>}>
        <NoteTriageModal repository={repository} projects={projects} existingTags={facets.tags} onChanged={onChanged} onClose={() => setTriage(false)} />
      </Suspense>}
    </section>
  );
}
