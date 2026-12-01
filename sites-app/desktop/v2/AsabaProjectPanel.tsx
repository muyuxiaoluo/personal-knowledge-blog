import { useState } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { Milestone, ProjectDetail, ProjectStatus, ProjectWorkspaceKind } from "../../app/project-types";
import { Button, SelectMenu } from "../DesktopControls";
import { AsabaProjectActions } from "./AsabaProjectActions";
import { AsabaProjectDocReader } from "./AsabaProjectDocReader";
import { AsabaProjectDocsSection } from "./AsabaProjectDocsSection";
import { AsabaProjectFolders } from "./AsabaProjectFolders";
import AsabaProjectMilestones from "./AsabaProjectMilestones";
import { AsabaProjectOverview } from "./AsabaProjectOverview";
import { AsabaProjectRunbook } from "./AsabaProjectRunbook";
import AsabaProjectTimeline from "./AsabaProjectTimeline";
import { lastCheckpointSyncAt, workspaceKindOptions, type ProjectQuestion } from "./asabaProjectList";

const projectStates: Record<ProjectStatus, string> = { active: "启用", paused: "暂停", completed: "已归档" };
const stateOptions = Object.entries(projectStates).map(([value, label]) => ({ value, label }));

type Props = {
  detail: ProjectDetail;
  repository: SqliteProjectRepository;
  articles: SqliteArticleRepository;
  lastProgressAt: string;
  revision: number;
  folders: string[] | undefined;
  agentBusy: boolean;
  onChange: () => void;
  onFolderChange: (folders: string[]) => void;
  onAsk: (question: ProjectQuestion) => void;
  onChat: (prompt: string, draft?: boolean) => void;
  onOpenNote: (id: string) => void;
  onClose: () => void;
  onNotice: (message: string) => void;
};

export default function AsabaProjectPanel({ detail, repository, articles, lastProgressAt, revision, folders,
  agentBusy, onChange, onFolderChange, onAsk, onChat, onOpenNote, onClose, onNotice }: Props) {
  const { project, milestones, logs } = detail;
  const kind = project.workspaceKind ?? "goal";
  const maintenance = kind === "maintenance";
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const [documentPath, setDocumentPath] = useState<string | null>(null);

  async function mutate(operation: () => Promise<unknown>, fallback: string) {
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

  function saveFields(fields: Parameters<SqliteProjectRepository["updateWorkspaceFields"]>[1], expected = project.updatedAt) {
    return mutate(() => repository.updateWorkspaceFields(project.id, fields, expected), "保存项目设置失败。");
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

  if (folders?.length && documentPath) {
    return <AsabaProjectDocReader projectId={project.id} path={documentPath} onClose={() => setDocumentPath(null)} />;
  }

  return (
    <section className="asaba-v2-section asaba-v2-project-detail-view" aria-label="项目详情">
      <header className="asaba-v2-page-head asaba-v2-project-detail-head">
        <div>
          <Button size="small" variant="ghost" onClick={onClose}>← 返回项目列表</Button>
          {name === null ? <div className="asaba-v2-project-title-line">
            <h1>{project.title}</h1>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setName(project.title)}>重命名项目</Button>
          </div> : <form className="asaba-v2-quick-add" onSubmit={async (event) => {
            event.preventDefault();
            if (name.trim() && await saveFields({ title: name })) setName(null);
          }}>
            <input autoFocus aria-label="项目名称" value={name} maxLength={160} onChange={(event) => setName(event.target.value)} />
            <Button size="small" type="submit" disabled={busy || !name.trim()}>保存</Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setName(null)}>取消</Button>
          </form>}
        </div>
        <div className="asaba-v2-head-actions">
          <SelectMenu label="项目形态" value={kind} options={workspaceKindOptions} disabled={busy}
            onChange={(value) => { if (value !== kind) void saveFields({ workspaceKind: value as ProjectWorkspaceKind }); }} />
          <SelectMenu label="项目状态" value={project.status} options={stateOptions} disabled={busy} onChange={(value) => {
            const next = value as ProjectStatus;
            if (next !== project.status) void mutate(() => repository.updateProjectStatus(project.id, next, `项目状态改为「${projectStates[next]}」。`), "更新项目状态失败。");
          }} />
          {!maintenance && <Button size="small" variant="secondary" disabled={agentBusy} onClick={() => onAsk("progress")}>问浅羽</Button>}
        </div>
      </header>
      <div className="asaba-v2-project-detail-layout">
        <div className="asaba-v2-project-column">
          <AsabaProjectOverview key={`overview-${kind}`} project={project} lastProgressAt={lastProgressAt} busy={busy} agentBusy={agentBusy} onAsk={onAsk}
            onSaveOutcome={(outcome) => saveFields({ outcome })}
            onSaveCheckpoint={(checkpoint, markChecked) => mutate(() => repository.updateWorkspaceCheckpoint({
              projectId: project.id, checkpoint, markChecked,
            }, project.updatedAt), "保存断点失败。")} />
          {maintenance && <AsabaProjectRunbook items={project.runbook ?? []} busy={busy} onNotice={onNotice} onSave={(runbook) => saveFields({ runbook })} />}
          <AsabaProjectFolders projectId={project.id} folders={folders} maintenance={maintenance} agentBusy={agentBusy} onNotice={onNotice}
            onChange={onFolderChange} onBusy={setFolderBusy} onAsk={() => onAsk("folder")}
            onCodex={() => onChat(`我想让 Codex 修改项目「${project.title}」（项目 ID：${project.id}）的功能，具体需求是：`, true)} />
          <AsabaProjectActions key={`actions-${kind}`} detail={detail} repository={repository} busy={busy} agentBusy={agentBusy} mutate={mutate} onChat={onChat} />
          {!maintenance && <AsabaProjectMilestones projectId={project.id} milestones={milestones} busy={busy} onSave={saveMilestone}
            onRemove={(id) => mutate(() => repository.removeMilestone(id), "删除里程碑失败。")} />}
        </div>
        <AsabaProjectTimeline projectId={project.id} projectTitle={project.title} logs={logs} repository={articles} revision={revision} busy={busy} maintenance={maintenance}
          afterNotes={(!!folders?.length || !!project.mountedDocs?.length) && <AsabaProjectDocsSection key={JSON.stringify(folders)} project={project} checkpointAt={lastCheckpointSyncAt(project, logs)}
            canMount={Boolean(folders?.length)} busy={busy || folderBusy} agentBusy={agentBusy} onOpen={setDocumentPath} onChat={onChat}
            onSave={(mountedDocs, expected) => saveFields({ mountedDocs }, expected)} />}
          onRecord={(body) => mutate(() => repository.addLog(project.id, body), "记录进展失败。")} onOpenNote={onOpenNote} />
      </div>
    </section>
  );
}
