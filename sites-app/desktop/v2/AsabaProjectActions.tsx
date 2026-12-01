import { useState, type FormEvent } from "react";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { ProjectDetail, ProjectTask } from "../../app/project-types";
import { Button, useConfirmDialog } from "../DesktopControls";
import { newProjectAction } from "./asabaProjectList";

type Props = {
  detail: ProjectDetail;
  repository: SqliteProjectRepository;
  busy: boolean;
  agentBusy: boolean;
  onChat: (prompt: string) => void;
  mutate: (operation: () => Promise<unknown>, fallback: string) => Promise<boolean>;
};

export function AsabaProjectActions({ detail, repository, busy, agentBusy, onChat, mutate }: Props) {
  const confirm = useConfirmDialog();
  const [action, setAction] = useState("");
  const { project, milestones, tasks } = detail;
  const maintenance = project.workspaceKind === "maintenance";
  const open = tasks.filter(({ status }) => status !== "done" && status !== "cancelled");
  const completed = tasks.filter(({ status }) => status === "done");

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!action.trim()) return;
    const task = newProjectAction(action, project);
    task.sortOrder = Math.max(0, ...tasks.map(({ sortOrder }) => sortOrder)) + 10;
    if (!maintenance) {
      task.milestoneId = milestones.find(({ status }) => status === "current")?.id ?? null;
      const hasNext = open.some((item) => item.status === "next" && (project.planningMode !== "adaptive" || item.milestoneId === task.milestoneId));
      task.status = hasNext ? "later" : "next";
    }
    if (await mutate(() => repository.saveTask(task), "添加行动失败。")) setAction("");
  }

  async function remove(task: ProjectTask) {
    if (await confirm({ title: "删除这条待改事项？", subject: task.title, description: "将从项目待改池中移除。", confirmLabel: "删除", tone: "danger" })) {
      await mutate(() => repository.removeTask(task.id), "删除待改事项失败。");
    }
  }

  return <section className="asaba-v2-card asaba-v2-detail-group">
    <h2 className="asaba-v2-card-title">{maintenance ? "想法与待改池" : "待办行动"}</h2>
    {!open.length && <p className="asaba-v2-card-meta">{maintenance ? "暂无待改事项" : "暂无未完成行动"}</p>}
    {open.map((task) => <div key={task.id} className="asaba-v2-task-row">
      <div><strong>{task.title}</strong>{task.waitingFor && <small>等待：{task.waitingFor}</small>}</div>
      <div className="asaba-v2-card-actions">
        <Button size="small" variant="ghost" disabled={busy} onClick={() => void mutate(() => repository.completeTask(task.id, `完成行动：${task.title}`), "完成行动失败。")}>
          {maintenance ? "✓ 完成" : "完成"}
        </Button>
        {maintenance ? <>
          <Button size="small" variant="ghost" disabled={agentBusy} onClick={() => onChat(`我想讨论维护项目「${project.title}」的一条待改事项：「${task.title}」。帮我理一理范围和下一步。`)}>交给浅羽聊聊</Button>
          <Button size="small" variant="ghost" disabled={busy} onClick={() => void remove(task)}>删除</Button>
        </> : <Button size="small" variant="ghost" disabled={busy} onClick={() => void mutate(() => repository.updateTaskStatus(task.id, "cancelled"), "取消行动失败。")}>取消行动</Button>}
      </div>
    </div>)}
    <form className="asaba-v2-quick-add" onSubmit={(event) => void add(event)}>
      <input aria-label={maintenance ? "新待改事项" : "新行动"} value={action} maxLength={160}
        placeholder={maintenance ? "随手记个新功能点子或小 Bug…" : "下一步要做什么？"} onChange={(event) => setAction(event.target.value)} />
      <Button size="small" type="submit" disabled={busy || !action.trim()}>{maintenance ? "添加" : "添加行动"}</Button>
    </form>
    {completed.length > 0 && <details>
      <summary>已完成（{completed.length}）</summary>
      <ul>{completed.map((task) => <li key={task.id}>{task.title}</li>)}</ul>
    </details>}
  </section>;
}
