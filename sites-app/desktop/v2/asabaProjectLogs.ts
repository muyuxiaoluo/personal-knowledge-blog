import { decodeContinuationLog } from "../../app/project-selectors";
import type { ProjectLog } from "../../app/project-types";

const recentLogLimit = 6;
const planPrefix = /^\s*(?:计划调整|主线规划)\s*[｜|]\s*\{/;
const progressPrefix = /^\s*行动推进\s*[｜|]\s*\{/;
const legacyStageChange = /^\s*(?:新增|调整|移除)阶段[：:]/;
const logLabels = {
  general: "项目记录",
  continuation: "续作记录",
  task_progress: "行动推进",
  task_completed: "行动完成",
  plan_revision: "计划调整",
  goal_revision: "更新项目目标",
} satisfies Record<ProjectLog["kind"], string>;

export function projectTimelineHistory(logs: ProjectLog[], showSystem: boolean, expanded: boolean) {
  const progress = logs.filter((log) => logKind(log) !== "plan_revision");
  const visible = showSystem ? logs : progress;
  return {
    entries: expanded ? visible : visible.slice(0, recentLogLimit),
    total: visible.length,
    systemCount: logs.length - progress.length,
    canExpand: visible.length > recentLogLimit,
  };
}

function logKind({ kind, body }: Pick<ProjectLog, "kind" | "body">): ProjectLog["kind"] {
  if (kind !== "general") return kind;
  if (planPrefix.test(body) || legacyStageChange.test(body)) return "plan_revision";
  if (progressPrefix.test(body)) return "task_progress";
  return kind;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function affectedTitles(changes: unknown[], previous: unknown[], label: string) {
  const oldTitles = new Map(previous.map((value) => {
    const item = record(value);
    return [text(item.id), text(item.title)] as const;
  }));
  const titles = [...new Set(changes.map((value) => {
    const item = record(value);
    return text(item.title) || oldTitles.get(text(item.id) || text(item.existingMilestoneId));
  }).filter(Boolean))];
  if (titles.length) {
    return `${label}：${titles.slice(0, 3).join("、")}${titles.length > 3 ? `等 ${titles.length} 项` : ""}`;
  }
  return changes.length ? `${label}：${changes.length} 项` : "";
}

function planRevisionText(data: Record<string, unknown>, label: string) {
  const accepted = record(data.accepted);
  const before = record(data.before);
  const milestones = [
    ...list(accepted.nodes).filter((node) => record(node).action !== "keep"),
    ...list(accepted.milestoneChanges),
    ...list(accepted.newMilestones),
    ...(text(accepted.title) ? [accepted] : []),
  ];
  const tasks = [...list(accepted.taskChanges), ...list(accepted.newTasks)];
  const projectPatch = record(accepted.projectPatch);
  const detached = new Set(list(data.detachedTaskIds).map(text).filter(Boolean)).size;
  return [
    text(data.trigger) || label,
    text(accepted.summary) || text(data.summary),
    affectedTitles(milestones, list(before.milestones), "里程碑"),
    affectedTitles(tasks, list(before.tasks), "行动"),
    detached ? `${detached} 项行动已解除里程碑关联` : "",
    text(projectPatch.outcome) && `新目标：${text(projectPatch.outcome)}`,
    text(accepted.dueDate) && `日期：${text(accepted.dueDate)}`,
  ].filter(Boolean).join("\n");
}

export function projectLogText(log: Pick<ProjectLog, "body" | "kind">): string {
  const kind = logKind(log);
  const continuation = kind === "continuation" ? decodeContinuationLog(log.body) : null;
  const body = continuation?.text || log.body;
  const structured = kind === "goal_revision" || kind === "task_progress" || kind === "plan_revision";
  const objectStart = body.search(/(?:^|[｜|])\s*\{|\{\s*(?:"|\}|[\p{L}\w-]+\s*:)/u);
  const start = objectStart >= 0 ? body.indexOf("{", objectStart) : structured ? body.indexOf("{") : -1;
  if (start < 0) return body;

  const label = body.slice(0, start).trim().replace(/[｜|]\s*$/, "").trim() || logLabels[kind] || "项目记录";
  let data: Record<string, unknown>;
  try {
    data = record(JSON.parse(body.slice(start)));
  } catch {
    return label;
  }

  if (kind === "goal_revision" && typeof data.after === "string") {
    return `更新项目目标\n原目标：${text(data.before) || "未填写"}\n新目标：${text(data.after) || "未填写"}`;
  }
  if (kind === "task_progress" && text(data.result)) {
    const title = text(data.title);
    const next = text(data.nextFocus);
    return `${title ? `推进「${title}」` : label}：${text(data.result)}${next ? `\n下一步：${next}` : ""}`;
  }
  if (kind === "plan_revision") return planRevisionText(data, label);
  return label;
}
