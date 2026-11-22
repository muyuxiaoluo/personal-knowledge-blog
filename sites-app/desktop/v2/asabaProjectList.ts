import type { ProjectSummary } from "../../app/project-types";

export function upcomingProjectActions(projects: ProjectSummary[], today: string) {
  return projects
    .flatMap((project) => {
      const task = project.nextTask;
      if (project.status !== "active" || !task || task.status === "waiting") return [];
      return [{ project, task, dueToday: Boolean(task.dueDate && task.dueDate <= today) }];
    })
    .sort((left, right) => Number(right.dueToday) - Number(left.dueToday)
      || (left.task.dueDate || "9999").localeCompare(right.task.dueDate || "9999"));
}

export function projectProgressPrompt(project: Pick<ProjectSummary, "id" | "title">, inspectFolder = false) {
  const reference = `项目「${project.title}」（项目 ID：${project.id}）`;
  return inspectFolder
    ? `请只读巡检${reference}已绑定的文件夹，结合项目记录分析目前进展、卡点和下一步。请先查看目录，再读取需要的文件。`
    : `帮我看看${reference}现在的进度和卡点，建议下一步怎么做。`;
}
