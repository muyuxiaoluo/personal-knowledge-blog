import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { ProjectSummary, ProjectTask } from "../../app/project-types";
import { Button, SelectMenu, useConfirmDialog } from "../DesktopControls";
import { newProjectAction, workspaceKindLabels } from "./asabaProjectList";

type Props = {
  repository: SqliteProjectRepository;
  projects: ProjectSummary[];
  revision: number;
  onChange: () => void;
  onChat: (title: string) => void;
  onNotice: (message: string) => void;
};

export function AsabaInboxActions({ repository, projects, revision, onChange, onChat, onNotice }: Props) {
  const confirm = useConfirmDialog();
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const destinations = projects.filter((project) => project.status !== "completed").map((project) => ({
    value: project.id, label: `${project.title} · ${workspaceKindLabels[project.workspaceKind ?? "goal"]}`,
  }));

  useEffect(() => {
    let active = true;
    void repository.listStandaloneTasks().then((rows) => {
      if (!active) return;
      setTasks(rows.filter(({ status }) => status !== "done" && status !== "cancelled"));
      setFailed(false);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [repository, revision]);

  async function mutate(operation: () => Promise<unknown>, message?: string) {
    if (busy) return false;
    setBusy(true);
    try {
      await operation();
      onChange();
      if (message) onNotice(message);
      return true;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "无法更新这条待办。");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (title.trim() && await mutate(() => repository.saveTask(newProjectAction(title)))) {
      setTitle("");
      if (details.current) details.current.open = true;
    }
  }

  async function remove(task: ProjectTask) {
    if (await confirm({ title: "删除这条待办？", subject: task.title, description: "将从顺手待办中移除。", confirmLabel: "删除", tone: "danger" })) {
      await mutate(() => repository.removeTask(task.id));
    }
  }

  return (
    <section className="asaba-v2-card asaba-v2-inbox" aria-label="顺手待办与随想">
      <form className="asaba-v2-quick-add" onSubmit={(event) => void add(event)}>
        <input aria-label="记一条随想或顺手小事" value={title} maxLength={160}
          placeholder="记一条随想或顺手小事…" onChange={(event) => setTitle(event.target.value)} />
        <Button size="small" type="submit" disabled={busy || !title.trim()}>记下</Button>
      </form>
      <details ref={details}>
        <summary>顺手待办与随想{tasks.length > 0 && `（${tasks.length}）`}</summary>
        {failed && <p role="status">无法读取顺手待办。</p>}
        {!failed && tasks.length === 0 && <p className="asaba-v2-card-meta">暂无未完成待办</p>}
        {tasks.map((task) => (
          <div key={task.id} className="asaba-v2-task-row">
            <strong>{task.title}</strong>
            <div className="asaba-v2-card-actions">
              <Button size="small" variant="ghost" disabled={busy} onClick={() => void mutate(() => repository.completeTask(task.id, `完成随想：${task.title}`))}>✓ 完成</Button>
              <Button size="small" variant="ghost" disabled={busy} onClick={() => onChat(task.title)}>交给浅羽聊</Button>
              {destinations.length > 0 && <SelectMenu label={`将「${task.title}」转入项目`} value=""
                options={[{ value: "", label: "转入项目", disabled: true }, ...destinations]} disabled={busy}
                onChange={(id) => { void mutate(() => repository.moveStandaloneTask(task.id, id), "已转入项目。"); }} />}
              <Button size="small" variant="ghost" disabled={busy} onClick={() => void remove(task)}>删除</Button>
            </div>
          </div>
        ))}
      </details>
    </section>
  );
}
