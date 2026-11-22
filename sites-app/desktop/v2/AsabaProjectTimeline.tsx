import { useEffect, useState, type FormEvent } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectLog } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { Button } from "../DesktopControls";

type Props = {
  projectId: string;
  logs: ProjectLog[];
  repository: SqliteArticleRepository;
  revision: number;
  busy: boolean;
  onRecord: (body: string) => Promise<boolean>;
  onOpenNote: (id: string) => void;
};

function logText(log: ProjectLog) {
  try {
    if (log.kind === "goal_revision") {
      const revision = JSON.parse(log.body) as { before?: string; after?: string };
      if (revision.after) return `更新项目目标\n原目标：${revision.before || "未填写"}\n新目标：${revision.after}`;
    }
    if (log.kind === "plan_revision" && log.body.startsWith("计划调整｜")) {
      const revision = JSON.parse(log.body.slice("计划调整｜".length)) as { trigger?: string; accepted?: { title?: string; dueDate?: string } };
      if (revision.trigger) return [revision.trigger, revision.accepted?.title, revision.accepted?.dueDate].filter(Boolean).join(" · ");
    }
  } catch { /* Older records may contain plain text. */ }
  return log.body;
}

export default function AsabaProjectTimeline({ projectId, logs, repository, revision, busy, onRecord, onOpenNote }: Props) {
  const [draft, setDraft] = useState("");
  const [notes, setNotes] = useState<StoredArticle[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void repository.listProjectArticleSummaries(projectId).then((items) => {
      if (!active) return;
      setNotes(items);
      setFailed(false);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [projectId, repository, revision]);

  async function record(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() && await onRecord(draft.trim())) setDraft("");
  }

  return (
    <aside className="asaba-v2-project-column" aria-label="时间线与关联资料">
      <section className="asaba-v2-card asaba-v2-detail-group">
        <h2 className="asaba-v2-card-title">项目时间线</h2>
        <form className="asaba-v2-quick-add" onSubmit={(event) => void record(event)}>
          <input aria-label="新进展" placeholder="补记一句进展…" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <Button size="small" type="submit" disabled={busy || !draft.trim()}>记录</Button>
        </form>
        {logs.length ? <ol className="asaba-v2-timeline">
          {logs.map((log) => (
            <li key={log.id}>
              <time dateTime={log.createdAt}>{log.createdAt.slice(0, 10)}</time>
              <p>{logText(log)}</p>
            </li>
          ))}
        </ol> : <p className="asaba-v2-card-meta">暂无进展记录</p>}
      </section>
      <section className="asaba-v2-card asaba-v2-detail-group">
        <h2 className="asaba-v2-card-title">关联笔记</h2>
        {failed ? <p role="status">无法读取关联笔记。</p> : notes === null ? <p role="status">正在读取…</p>
          : notes.length ? <ul className="asaba-v2-project-note-list">
            {notes.map((note) => <li key={note.id}><Button wrap size="small" variant="ghost" onClick={() => onOpenNote(note.id)}>{note.title} ↗</Button></li>)}
          </ul> : <p className="asaba-v2-card-meta">暂无关联笔记</p>}
      </section>
    </aside>
  );
}
