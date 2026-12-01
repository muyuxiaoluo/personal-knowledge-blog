import "./asaba-projects.css";
import "./asaba-notes.css";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent } from "react";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import { localDate } from "../../app/date-helpers";
import type { Project, ProjectDetail, ProjectSummary, ProjectWorkspaceKind } from "../../app/project-types";
import { companionApi } from "../companionApi";
import { Button, SelectMenu, useConfirmDialog } from "../DesktopControls";
import { AsabaInboxActions } from "./AsabaInboxActions";
import { daysSince, upcomingProjectActions, workspaceKindLabels, workspaceKindOptions, type ProjectQuestion } from "./asabaProjectList";
import { cleanCheckpointText } from "./asabaProjectText";
import AsabaProjectPanel from "./AsabaProjectPanel";

type Group = ProjectWorkspaceKind | "archived";
type ProjectRef = Pick<Project, "id" | "title">;
const groups = ["goal", "maintenance", "archived"] as const;
const groupLabels = { ...workspaceKindLabels, archived: "已归档" };
const groupOf = (project: Project) => project.status === "completed" ? "archived" : project.workspaceKind ?? "goal";

type Props = {
  projects: ProjectSummary[];
  repository: SqliteProjectRepository;
  articles: SqliteArticleRepository;
  revision: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: () => void;
  onNotice: (message: string) => void;
  onAsk: (project: ProjectRef, question: ProjectQuestion) => void;
  onProjectChat: (project: ProjectRef, prompt: string, draft?: boolean) => void;
  onChat: (title: string) => void;
  onPlan: () => void;
  onOpenNote: (id: string) => void;
  isAgentBusy: (id: string) => boolean;
};

export default function AsabaProjectsView({ projects, repository, articles, revision, selectedId, onSelect, onChange,
  onNotice, onAsk, onProjectChat, onChat, onPlan, onOpenNote, isAgentBusy }: Props) {
  const confirm = useConfirmDialog();
  const [group, setGroup] = useState<Group>(() => {
    const selected = projects.find(({ id }) => id === selectedId);
    return selected ? groupOf(selected) : "goal";
  });
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [projectFolders, setProjectFolders] = useState(() => new Map<string, string[]>());
  const [draft, setDraft] = useState<{ title: string; kind: ProjectWorkspaceKind; outcome: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    setReadFailed(false);
    void repository.get(selectedId).then((result) => {
      if (!active) return;
      setDetail(result);
      setReadFailed(!result);
    }).catch(() => { if (active) { setDetail(null); setReadFailed(true); } });
    return () => { active = false; };
  }, [repository, revision, selectedId]);

  useEffect(() => {
    if (!selectedId || !isTauri()) return;
    let active = true;
    void companionApi.repositories(selectedId).then((folders) => {
      if (active) setProjectFolders((current) => new Map(current).set(selectedId, folders));
    }).catch(() => { if (active) onNotice("无法读取项目文件夹绑定。"); });
    return () => { active = false; };
  }, [selectedId, revision, onNotice]);

  async function mutate(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
      onChange();
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "无法更新项目。");
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent) {
    event.preventDefault();
    if (!draft?.title.trim() || !draft.outcome.trim()) return;
    void mutate(async () => {
      const saved = await repository.saveProject({
        id: crypto.randomUUID(), title: draft.title, outcome: draft.outcome, motivation: "", workspaceKind: draft.kind,
        projectType: "main", planningMode: "direct", parentProjectId: null, supportsMilestoneId: null,
        status: "active", category: "uncategorized", sortOrder: Math.max(0, ...projects.map(({ sortOrder }) => sortOrder)) + 10,
        isDraft: false, sourceNote: "", targetDate: "", reviewDate: "", completedAt: null, createdAt: "", updatedAt: "",
      });
      setGroup(draft.kind);
      setDraft(null);
      onSelect(saved.id);
    });
  }

  async function remove(project: ProjectSummary) {
    if (!await confirm({ title: "删除这个项目？", subject: project.title, description: "项目及其里程碑和行动将被移除。", confirmLabel: "确认删除", tone: "danger" })) return;
    await mutate(async () => {
      await repository.removeProject(project.id);
      onNotice(`已删除「${project.title}」。`);
    });
  }

  if (selectedId) {
    if (detail?.project.id !== selectedId) return (
      <section className="asaba-v2-section">
        <Button size="small" variant="ghost" onClick={() => onSelect(null)}>← 返回项目列表</Button>
        <p role="status">{readFailed ? "无法读取项目详情。" : "正在打开项目详情…"}</p>
      </section>
    );
    const { project } = detail;
    return <AsabaProjectPanel key={project.id} detail={detail} repository={repository} articles={articles}
      lastProgressAt={projects.find(({ id }) => id === project.id)?.lastProgressAt ?? project.updatedAt}
      revision={revision} folders={projectFolders.get(project.id)} agentBusy={isAgentBusy(project.id)} onChange={onChange} onNotice={onNotice}
      onClose={() => { setGroup(groupOf(project)); onSelect(null); }}
      onFolderChange={(folders) => setProjectFolders((current) => new Map(current).set(project.id, folders))}
      onAsk={(question) => onAsk(project, question)} onChat={(prompt, draft) => onProjectChat(project, prompt, draft)} onOpenNote={onOpenNote} />;
  }

  const visible = projects.filter((project) => groupOf(project) === group);
  const pendingActions = group === "goal" ? upcomingProjectActions(projects, localDate()) : [];

  return (
    <section className="asaba-v2-section">
      <header className="asaba-v2-page-head">
        <h1>项目与行动</h1>
        <div className="asaba-v2-head-actions">
          <Button size="small" variant="secondary" aria-expanded={Boolean(draft)} disabled={busy}
            onClick={() => setDraft(draft ? null : { title: "", kind: group === "maintenance" ? "maintenance" : "goal", outcome: "" })}>+ 手动新建</Button>
          <Button size="small" variant="primary" onClick={onPlan}>让浅羽立项</Button>
        </div>
      </header>
      <div className="asaba-v2-segment asaba-v2-project-groups" role="group" aria-label="项目分组">
        {groups.map((kind) => <Button key={kind} size="small" aria-pressed={group === kind} variant={group === kind ? "primary" : "ghost"} onClick={() => setGroup(kind)}>
          {groupLabels[kind]} ({projects.filter((item) => groupOf(item) === kind).length})
        </Button>)}
      </div>
      <div className="asaba-v2-projects-scroll">
        <AsabaInboxActions repository={repository} projects={projects} revision={revision} onChange={onChange} onChat={onChat} onNotice={onNotice} />
        {draft && <form className="asaba-v2-card asaba-v2-inline-form" onSubmit={create}>
          <label className="asaba-v2-field">项目名称<input required maxLength={160} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
          <SelectMenu label="项目形态" value={draft.kind} options={workspaceKindOptions} onChange={(kind) => setDraft({ ...draft, kind: kind as ProjectWorkspaceKind })} />
          <label className="asaba-v2-field">一句话简介<input required maxLength={1200} value={draft.outcome} onChange={(event) => setDraft({ ...draft, outcome: event.target.value })} /></label>
          <div className="asaba-v2-card-actions">
            <Button size="small" type="submit" variant="primary" disabled={busy || !draft.title.trim() || !draft.outcome.trim()}>创建项目</Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
          </div>
        </form>}
        {pendingActions.length > 0 && <details className="asaba-v2-card asaba-v2-project-queue">
          <summary>待推进 / 今日行动 · {pendingActions.length} 个项目</summary>
          <ul>{pendingActions.map(({ project, task, dueToday }) => (
            <li key={task.id} className="asaba-v2-task-row">
              <div><strong>{task.title}</strong><small>{project.title}{task.dueDate ? ` · ${dueToday ? "到期" : "日期"} ${task.dueDate}` : ""}</small></div>
              <Button size="small" variant="ghost" onClick={() => onSelect(project.id)}>查看项目</Button>
            </li>
          ))}</ul>
        </details>}
        <div className="asaba-v2-project-grid">
          {visible.length === 0 && <p className="asaba-v2-card asaba-v2-empty-card">暂无{groupLabels[group]}项目</p>}
          {visible.map((item) => <ProjectCard key={item.id} item={item} busy={busy} asking={isAgentBusy(item.id)}
            onOpen={() => onSelect(item.id)} onAsk={onAsk} onRemove={() => void remove(item)}
            onStatus={() => void mutate(async () => {
              const archived = item.status === "completed";
              await repository.updateProjectStatus(item.id, archived ? "active" : "completed", archived ? "从归档区重新激活" : "在浅羽中枢归档完成");
              onNotice(archived ? `已重新激活「${item.title}」。` : `已归档「${item.title}」。`);
            })} />)}
        </div>
      </div>
    </section>
  );
}

function ProjectCard({ item, busy, asking, onOpen, onAsk, onStatus, onRemove }: {
  item: ProjectSummary; busy: boolean; asking: boolean; onOpen: () => void;
  onAsk: Props["onAsk"]; onStatus: () => void; onRemove: () => void;
}) {
  const archived = item.status === "completed";
  const maintenance = item.workspaceKind === "maintenance";
  const days = daysSince(item.lastProgressAt);
  const inspection = daysSince(item.lastCheckedAt);
  const waiting = item.nextTask?.status === "waiting";
  const checkpoint = cleanCheckpointText(item.checkpoint ?? "");
  const snippet = checkpoint || (waiting ? item.nextTask?.waitingFor || item.nextTask?.title : item.nextTask?.title);
  return <article className="asaba-v2-card asaba-v2-project-card">
    <div className="asaba-v2-card-head">
      <span className="asaba-v2-pill">{archived ? "已归档" : item.status === "paused" ? "暂停" : maintenance ? "长期维护" : "推进中"}</span>
      {!archived && (maintenance
        ? <span className="asaba-v2-card-meta">{inspection === null ? "尚未巡检" : inspection === 0 ? "今日已巡检" : `距上次巡检 ${inspection} 天`}</span>
        : days !== null && days >= 10 && <span className="asaba-v2-project-warm">已隔 {days} 天未推进</span>)}
    </div>
    <h3 className="asaba-v2-card-title"><Button className="asaba-v2-project-card-title" size="small" variant="ghost" wrap onClick={onOpen}>{item.title}</Button></h3>
    <p className="asaba-v2-card-summary">{item.outcome || (maintenance ? "暂无运行简介" : "暂无目标说明")}</p>
    {!archived && (maintenance ? <>
      {checkpoint && <p className="asaba-v2-card-summary asaba-v2-project-snippet">{checkpoint}</p>}
      <p className="asaba-v2-card-meta">{item.runbook?.length ?? 0} 条常用指令 · {item.openTaskCount} 条待改</p>
    </> : snippet && <div className="asaba-v2-soft-box">
      <span className="asaba-v2-soft-label">{checkpoint ? "当前断点" : waiting ? "等待中" : "下一步"}</span>
      <p className="asaba-v2-project-snippet">{snippet}</p>
    </div>)}
    <div className="asaba-v2-card-actions">
      <Button size="small" variant="secondary" onClick={onOpen}>查看详情</Button>
      {!archived && <Button size="small" variant="ghost" disabled={asking} onClick={() => onAsk(item, maintenance ? "inspect" : "progress")}>{maintenance ? "排查日志" : "问浅羽"}</Button>}
      <Button size="small" variant="ghost" disabled={busy} onClick={onStatus}>{archived ? "重新激活" : "归档"}</Button>
      <Button size="small" variant="danger" disabled={busy} onClick={onRemove}>删除</Button>
    </div>
  </article>;
}
