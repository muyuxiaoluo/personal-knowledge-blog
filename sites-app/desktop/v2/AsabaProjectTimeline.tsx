import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectLog } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { Button } from "../DesktopControls";
import { projectLogText, projectTimelineHistory } from "./asabaProjectLogs";

type Props = {
  projectId: string;
  projectTitle: string;
  logs: ProjectLog[];
  repository: SqliteArticleRepository;
  revision: number;
  busy: boolean;
  maintenance?: boolean;
  afterNotes?: ReactNode;
  onRecord: (body: string) => Promise<boolean>;
  onOpenNote: (id: string) => void;
};

export default function AsabaProjectTimeline({ projectId, projectTitle, logs, repository, revision, busy, maintenance, afterNotes, onRecord, onOpenNote }: Props) {
  const [draft, setDraft] = useState("");
  const [notes, setNotes] = useState<StoredArticle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [showSystem, setShowSystem] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const timelineId = useId();
  const { entries, total, systemCount, canExpand } = projectTimelineHistory(logs, showSystem, expanded);

  useEffect(() => {
    let active = true;
    void repository.listProjectArticleSummaries(projectId, projectTitle).then((items) => {
      if (!active) return;
      setNotes(items);
      setFailed(false);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [projectId, projectTitle, repository, revision]);

  async function record(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() && await onRecord(draft.trim())) setDraft("");
  }

  return (
    <aside className="asaba-v2-project-column" aria-label="时间线与关联资料">
      <section className="asaba-v2-card asaba-v2-detail-group">
        <h2 className="asaba-v2-card-title">{maintenance ? "关联运维笔记" : "关联笔记"}</h2>
        {failed ? <p role="status">无法读取关联笔记。</p> : notes === null ? <p role="status">正在读取…</p>
          : notes.length ? <ul className="asaba-v2-project-note-list">
            {notes.map((note) => <li key={note.id}><Button wrap size="small" variant="ghost" onClick={() => onOpenNote(note.id)}>{note.title} ↗</Button></li>)}
          </ul> : <p className="asaba-v2-card-meta">暂无关联笔记</p>}
      </section>
      {afterNotes}
      <section className="asaba-v2-card asaba-v2-detail-group asaba-v2-project-timeline">
        <h2 className="asaba-v2-card-title">{maintenance ? "变更记录" : "项目时间线"}</h2>
        <form className="asaba-v2-quick-add" onSubmit={(event) => void record(event)}>
          <input aria-label={maintenance ? "新变更" : "新进展"} placeholder={maintenance ? "补记一句变更…" : "补记一句进展…"} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <Button size="small" type="submit" disabled={busy || !draft.trim()}>记录</Button>
        </form>
        {systemCount > 0 && (
          <label className="asaba-v2-project-timeline-filter asaba-v2-card-meta">
            <input type="checkbox" checked={showSystem} onChange={(event) => setShowSystem(event.target.checked)} />
            显示系统调整记录 ({systemCount})
          </label>
        )}
        {entries.length ? <ol className="asaba-v2-timeline" id={timelineId}>
          {entries.map((log) => (
            <li key={log.id}>
              <time dateTime={log.createdAt}>{log.createdAt.slice(0, 10)}</time>
              <p>{projectLogText(log)}</p>
            </li>
          ))}
        </ol> : <p className="asaba-v2-card-meta">暂无进展记录</p>}
        {canExpand && (
          <Button size="small" variant="ghost" className="asaba-v2-project-timeline-toggle"
            aria-controls={timelineId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起历史" : `展开全部历史（共 ${total} 条）`}
          </Button>
        )}
      </section>
    </aside>
  );
}
