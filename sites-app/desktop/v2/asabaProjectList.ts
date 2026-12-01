import type { Project, ProjectLog, ProjectSummary, ProjectTask, ProjectWorkspaceKind } from "../../app/project-types";

export const workspaceKindLabels: Record<ProjectWorkspaceKind, string> = { goal: "正在推进", maintenance: "长期维护" };
export const workspaceKindOptions = Object.entries(workspaceKindLabels).map(([value, label]) => ({ value, label }));

export function daysSince(timestamp: string | null | undefined, now = Date.now()) {
  const time = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 86_400_000)) : null;
}

export function newProjectAction(title: string, project?: Pick<Project, "id" | "category">): ProjectTask {
  return {
    id: "", projectId: project?.id ?? null, milestoneId: null, direction: project?.category ?? "uncategorized",
    title: title.trim(), actionType: "organize", definitionOfDone: "", steps: [], currentFocus: "", details: "",
    benefit: "", dueDate: "", status: "later", waitingFor: "", resumeAction: "", context: "anywhere",
    sortOrder: 10, createdAt: "", updatedAt: "", completedAt: null,
  };
}

export type ProjectQuestion = "progress" | "folder" | "resume" | "inspect";

export function upcomingProjectActions(projects: ProjectSummary[], today: string) {
  return projects
    .flatMap((project) => {
      const task = project.nextTask;
      if (project.workspaceKind === "maintenance" || project.status !== "active" || !task || task.status === "waiting") return [];
      return [{ project, task, dueToday: Boolean(task.dueDate && task.dueDate <= today) }];
    })
    .sort((left, right) => Number(right.dueToday) - Number(left.dueToday)
      || (left.task.dueDate || "9999").localeCompare(right.task.dueDate || "9999"));
}

export function projectProgressPrompt(project: Pick<ProjectSummary, "id" | "title">, question: ProjectQuestion = "progress") {
  const reference = `项目「${project.title}」（项目 ID：${project.id}）`;
  switch (question) {
    case "folder": return `请只读巡检${reference}已绑定的文件夹，结合项目记录分析目前进展、卡点和下一步。请先查看目录，再读取需要的文件。`;
    case "resume": return `我想重新接上${reference}。请结合已有资料简短回顾上次停在哪里，先问我两三个小问题确认现在的情况。`;
    case "inspect": return `请对${reference}做一次只读日志和隐患排查，优先查看绑定目录的近期日志与配置变动。缺少日志时，请告诉我该提供什么。`;
    default: return `帮我看看${reference}现在的进度和卡点，建议下一步怎么做。`;
  }
}

export function lastCheckpointSyncAt(project: Pick<Project, "updatedAt">, logs: ProjectLog[]) {
  return logs.find(({ kind, taskId, body }) => kind === "general" && !taskId
    && /^(?:(?:更新项目断点|记录巡检结论)[：:]|(?:清空项目断点|记为今日已巡检)。$)/.test(body))?.createdAt ?? project.updatedAt;
}

export function projectDocSyncPrompt(project: Pick<Project, "id" | "title">, paths: string[], updatedPaths: string[]) {
  const updated = new Set(updatedPaths);
  const files = paths.map((path) => `- ${JSON.stringify(path)}${updated.has(path) ? "（刚更新）" : ""}`).join("\n");
  return `请同步项目「${project.title}」（项目 ID：${project.id}）的断点。请用该 projectId 优先调用 read_folder_file 读取以下挂载文档的最新版。带 @目录标识的路径完整传入 path，普通相对路径用 folder="1" 指向原挂载目录。再用 query_projects 对比当前断点与待办。用 2～3 句人话写清上次停在哪、下次先做什么，再调用 propose_project_change 的 update_checkpoint 生成轻确认卡。必要时附一条可单次着手的行动。\n${files}`;
}
