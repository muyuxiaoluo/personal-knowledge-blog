import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useState, type FormEvent } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { Milestone, ProjectDetail, ProjectStatus } from "../../app/project-types";
import { companionApi } from "../companionApi";
import { Button, SelectMenu } from "../DesktopControls";
import AsabaProjectMilestones from "./AsabaProjectMilestones";
import AsabaProjectTimeline from "./AsabaProjectTimeline";

const projectStates: Record<ProjectStatus, string> = { active: "推进中", paused: "暂停", completed: "已归档" };
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

type Props = {
  detail: ProjectDetail;
  repository: SqliteProjectRepository;
  articles: SqliteArticleRepository;
  revision: number;
  folder: string | null | undefined;
  agentBusy: boolean;
  onChange: () => void;
  onFolderChange: (folder: string | null) => void;
  onAnalyze: () => void;
  onAsk: () => void;
  onOpenNote: (id: string) => void;
  onClose: () => void;
  onNotice: (message: string) => void;
};

export default function AsabaProjectPanel({ detail, repository, articles, revision, folder, agentBusy, onChange, onFolderChange, onAnalyze, onAsk, onOpenNote, onClose, onNotice }: Props) {
  const { project, milestones, tasks, logs } = detail;
  const [goal, setGoal] = useState<string | null>(null);
  const [action, setAction] = useState("");
  const [busy, setBusy] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const openTasks = tasks.filter(({ status }) => status !== "done" && status !== "cancelled");
  const desktop = isTauri();

  async function mutate(operation: () => Promise<void>, fallback: string) {
    if (busy) return false;
    setBusy(true);
    try {
      await operation();
      onChange();
      return true;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : fallback);
      return false;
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

  function saveMilestone(draft: Milestone, original?: Milestone) {
    return mutate(async () => {
      if (original && original.status !== "completed" && draft.status === "completed") {
        const { title, dueDate, dueDateKind } = draft;
        await repository.completeMilestone(original.id, `完成里程碑「${title.trim()}」。`, { title, dueDate, dueDateKind });
      } else {
        await repository.saveMilestone(draft);
      }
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
    <section className="asaba-v2-section asaba-v2-project-detail-view" aria-label="项目详情">
      <header className="asaba-v2-page-head asaba-v2-project-detail-head">
        <div>
          <Button size="small" variant="ghost" onClick={onClose}>← 返回项目列表</Button>
          <h1>{project.title}</h1>
        </div>
        <div className="asaba-v2-head-actions">
          <SelectMenu label="项目状态" value={project.status} options={options(projectStates)} disabled={busy} onChange={(value) => {
            const next = value as ProjectStatus;
            if (next !== project.status) void mutate(async () => {
              await repository.updateProjectStatus(project.id, next, `项目状态改为「${projectStates[next]}」。`);
            }, "更新项目状态失败。");
          }} />
          <Button size="small" variant="secondary" disabled={agentBusy} onClick={onAsk}>问浅羽</Button>
        </div>
      </header>
      <div className="asaba-v2-project-detail-layout">
        <div className="asaba-v2-project-column">
          <section className="asaba-v2-card asaba-v2-detail-group">
            <h2 className="asaba-v2-card-title">项目目标</h2>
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
          </section>
          <section className="asaba-v2-card asaba-v2-detail-group">
            <h2 className="asaba-v2-card-title">本地文件夹</h2>
            <p className="asaba-v2-folder-path" title={folder || undefined}>{folder === undefined ? "正在读取绑定…" : folder || "尚未绑定"}</p>
            <div className="asaba-v2-card-actions">
              <Button size="small" disabled={!desktop || folderBusy} onClick={() => void changeFolder()}>{folder ? "更换文件夹" : "绑定文件夹"}</Button>
              {folder && <>
                <Button size="small" variant="ghost" disabled={folderBusy} onClick={() => void changeFolder(true)}>解除绑定</Button>
                <Button size="small" variant="ghost" disabled={agentBusy || folderBusy} onClick={onAnalyze}>让浅羽读文件夹分析</Button>
              </>}
            </div>
          </section>
          <section className="asaba-v2-card asaba-v2-detail-group">
            <h2 className="asaba-v2-card-title">待办行动</h2>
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
          </section>
          <AsabaProjectMilestones projectId={project.id} milestones={milestones} busy={busy} onSave={saveMilestone} />
        </div>
        <AsabaProjectTimeline projectId={project.id} logs={logs} repository={articles} revision={revision} busy={busy}
          onRecord={(body) => mutate(async () => { await repository.addLog(project.id, body); }, "记录进展失败。")}
          onOpenNote={onOpenNote} />
      </div>
    </section>
  );
}
