import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useState, type FormEvent } from "react";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { Milestone, MilestoneStatus, ProjectDetail, ProjectStatus } from "../../app/project-types";
import { companionApi } from "../companionApi";
import { Button, SelectMenu } from "../DesktopControls";

const projectStates: Record<ProjectStatus, string> = { active: "推进中", paused: "暂停", completed: "已归档" };
const milestoneStates: Record<MilestoneStatus, string> = { planned: "计划中", current: "进行中", completed: "已完成", superseded: "已替代" };
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

type Props = {
  detail: ProjectDetail;
  repository: SqliteProjectRepository;
  folder: string | null | undefined;
  agentBusy: boolean;
  onChange: () => void;
  onFolderChange: (folder: string | null) => void;
  onAnalyze: () => void;
  onClose: () => void;
  onNotice: (message: string) => void;
};

export default function AsabaProjectPanel({ detail, repository, folder, agentBusy, onChange, onFolderChange, onAnalyze, onClose, onNotice }: Props) {
  const { project, milestones, tasks, logs } = detail;
  const [goal, setGoal] = useState<string | null>(null);
  const [milestone, setMilestone] = useState<Milestone | null>(null);
  const [action, setAction] = useState("");
  const [log, setLog] = useState("");
  const [busy, setBusy] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const openTasks = tasks.filter(({ status }) => status !== "done" && status !== "cancelled");
  const desktop = isTauri();

  async function mutate(operation: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
      onChange();
    } catch (error) {
      onNotice(error instanceof Error ? error.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function saveGoal(event: FormEvent) {
    event.preventDefault();
    if (!goal?.trim()) return;
    void mutate(async () => {
      await repository.saveProject({ ...project, outcome: goal }, true);
      setGoal(null);
    }, "保存项目目标失败。");
  }

  function createMilestone() {
    setMilestone({
      id: "", projectId: project.id, title: "", definitionOfDone: "",
      status: milestones.some((item) => item.status === "current" || item.status === "planned") ? "planned" : "current",
      dueDate: "", dueDateKind: null, createdAt: "", updatedAt: "",
      sortOrder: Math.max(0, ...milestones.map(({ sortOrder }) => sortOrder)) + 10,
    });
  }

  async function updateMilestone(item: Milestone, status: MilestoneStatus) {
    if (item.status === status) return;
    await mutate(async () => {
      if (status === "completed") {
        await repository.completeMilestone(item.id, `完成里程碑「${item.title}」。`);
      } else {
        await repository.saveMilestone({ ...item, status });
      }
    }, "更新里程碑状态失败。");
  }

  function saveMilestone(event: FormEvent) {
    event.preventDefault();
    if (!milestone?.title.trim()) return;
    void mutate(async () => {
      await repository.saveMilestone(milestone);
      setMilestone(null);
    }, "保存里程碑失败。");
  }

  function addAction(event: FormEvent) {
    event.preventDefault();
    if (!action.trim()) return;
    const now = new Date().toISOString();
    const current = milestones.find(({ status }) => status === "current");
    const milestoneId = current?.id ?? null;
    const hasNext = openTasks.some((task) => task.status === "next" && (project.planningMode !== "adaptive" || task.milestoneId === milestoneId));
    void mutate(async () => {
      await repository.saveTask({
        id: "", projectId: project.id, milestoneId, direction: project.category,
        title: action.trim(), actionType: "organize", definitionOfDone: "", steps: [],
        currentFocus: "", details: "", benefit: "", dueDate: "", status: hasNext ? "later" : "next",
        waitingFor: "", resumeAction: "", context: "anywhere",
        sortOrder: Math.max(0, ...tasks.map(({ sortOrder }) => sortOrder)) + 10,
        createdAt: now, updatedAt: now, completedAt: null,
      });
      setAction("");
    }, "添加行动失败。");
  }

  function addLog(event: FormEvent) {
    event.preventDefault();
    if (!log.trim()) return;
    void mutate(async () => {
      await repository.addLog(project.id, log.trim());
      setLog("");
    }, "记录进展失败。");
  }

  async function changeFolder(remove = false) {
    if (folderBusy) return;
    setFolderBusy(true);
    try {
      const selected = remove ? "" : await open({ directory: true, multiple: false, title: "选择项目本地文件夹" });
      if (typeof selected !== "string") return;
      const saved = await companionApi.bindRepository(project.id, selected);
      onFolderChange(saved);
      onNotice(saved ? "项目文件夹已绑定。" : "项目文件夹已解除绑定。");
    } catch (error) {
      onNotice(typeof error === "string" ? error : "无法更新项目文件夹。");
    } finally {
      setFolderBusy(false);
    }
  }

  return (
    <aside className="asaba-v2-card asaba-v2-detail-panel" aria-label="项目详情">
      <header className="asaba-v2-card-head">
        <strong>{project.title}</strong>
        <Button size="small" variant="ghost" iconOnly aria-label="关闭项目详情" onClick={onClose}>×</Button>
      </header>
      <div className="asaba-v2-detail-group">
        <div className="asaba-v2-card-head">
          <h3>目标与状态</h3>
          <SelectMenu label="项目状态" value={project.status} options={options(projectStates)} disabled={busy} onChange={(value) => {
            const next = value as ProjectStatus;
            if (next !== project.status) void mutate(async () => {
              await repository.updateProjectStatus(project.id, next, `项目状态改为「${projectStates[next]}」。`);
            }, "更新项目状态失败。");
          }} />
        </div>
        {goal === null ? (
          <>
            <p className="asaba-v2-card-summary">{project.outcome || "暂无目标说明"}</p>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setGoal(project.outcome)}>编辑目标</Button>
          </>
        ) : (
          <form className="asaba-v2-inline-form" onSubmit={saveGoal}>
            <label className="asaba-v2-field">项目目标<textarea rows={3} value={goal} onChange={(event) => setGoal(event.target.value)} /></label>
            <div className="asaba-v2-card-actions">
              <Button size="small" type="submit" disabled={busy || !goal.trim()}>保存目标</Button>
              <Button size="small" variant="ghost" disabled={busy} onClick={() => setGoal(null)}>取消</Button>
            </div>
          </form>
        )}
      </div>
      <div className="asaba-v2-detail-group">
        <h3>本地文件夹</h3>
        <p className="asaba-v2-folder-path" title={folder || undefined}>{folder === undefined ? "正在读取绑定…" : folder || "尚未绑定"}</p>
        <div className="asaba-v2-card-actions">
          <Button size="small" disabled={!desktop || folderBusy} onClick={() => void changeFolder()}>{folder ? "更换文件夹" : "绑定文件夹"}</Button>
          {folder && <>
            <Button size="small" variant="ghost" disabled={folderBusy} onClick={() => void changeFolder(true)}>解除绑定</Button>
            <Button size="small" variant="ghost" disabled={agentBusy || folderBusy} onClick={onAnalyze}>让浅羽读文件夹分析</Button>
          </>}
        </div>
      </div>
      <div className="asaba-v2-detail-group">
        <div className="asaba-v2-card-head">
          <h3>里程碑</h3>
          <Button size="small" disabled={busy || !!milestone} onClick={createMilestone}>新增里程碑</Button>
        </div>
        {milestones.map((item) => (
          <div className="asaba-v2-task-row" key={item.id}>
            <div><strong>{item.title}</strong><small>{item.dueDate ? `${item.dueDateKind === "target" ? "目标日" : "截止日"} ${item.dueDate}` : "未设日期"}</small></div>
            <div className="asaba-v2-card-actions">
              <SelectMenu label={`${item.title}的状态`} value={item.status} disabled={busy || !!milestone} options={options(milestoneStates)}
                onChange={(value) => void updateMilestone(item, value as MilestoneStatus)} />
              <Button size="small" variant="ghost" disabled={busy || !!milestone} onClick={() => setMilestone(item)}>编辑</Button>
            </div>
          </div>
        ))}
        {milestone && (
          <form className="asaba-v2-inline-form" onSubmit={saveMilestone}>
            <label className="asaba-v2-field">里程碑名称<input required value={milestone.title} onChange={(event) => setMilestone({ ...milestone, title: event.target.value })} /></label>
            <label className="asaba-v2-field">{milestone.dueDateKind === "target" ? "目标日" : "截止日"}<input type="date" value={milestone.dueDate} onChange={(event) => {
              const dueDate = event.target.value;
              setMilestone({ ...milestone, dueDate, dueDateKind: dueDate ? milestone.dueDateKind ?? "deadline" : null });
            }} /></label>
            <div className="asaba-v2-card-actions">
              <Button size="small" type="submit" disabled={busy || !milestone.title.trim()}>保存里程碑</Button>
              <Button size="small" variant="ghost" disabled={busy} onClick={() => setMilestone(null)}>取消</Button>
            </div>
          </form>
        )}
      </div>
      <div className="asaba-v2-detail-group">
        <h3>待办行动</h3>
        {openTasks.length === 0 && <p className="asaba-v2-card-meta">暂无未完成行动</p>}
        {openTasks.map((task) => (
          <div key={task.id} className="asaba-v2-task-row">
            <div><strong>{task.title}</strong>{task.waitingFor && <small>等待：{task.waitingFor}</small>}</div>
            <div className="asaba-v2-card-actions">
              <Button size="small" variant="ghost" disabled={busy} onClick={() => void mutate(() => repository.completeTask(task.id, "在浅羽中枢完成该行动"), "完成行动失败。")}>完成</Button>
              <Button size="small" variant="ghost" disabled={busy} onClick={() => void mutate(() => repository.updateTaskStatus(task.id, "cancelled"), "取消行动失败。")}>取消行动</Button>
            </div>
          </div>
        ))}
        <form className="asaba-v2-quick-add" onSubmit={addAction}>
          <input aria-label="新行动" value={action} placeholder="下一步要做什么？" onChange={(event) => setAction(event.target.value)} />
          <Button size="small" type="submit" disabled={busy || !action.trim()}>添加行动</Button>
        </form>
      </div>
      <div className="asaba-v2-detail-group">
        <h3>进展日志</h3>
        <form className="asaba-v2-quick-add" onSubmit={addLog}>
          <input aria-label="新进展" value={log} placeholder="记一句实际进展…" onChange={(event) => setLog(event.target.value)} />
          <Button size="small" type="submit" disabled={busy || !log.trim()}>记录</Button>
        </form>
        {logs.slice(0, 3).map((item) => (
          <p className="asaba-v2-card-meta" key={item.id}>{item.createdAt.slice(0, 10)} · {item.kind === "plan_revision" ? "调整了里程碑" : item.kind === "goal_revision" ? "更新了项目目标" : item.body}</p>
        ))}
      </div>
    </aside>
  );
}
