import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadAsabaProviderSettings } from "../app/asaba-provider-settings";
import type {
  ActionConfirmResult,
  AgentSessionView,
  AsabaActionEdits,
  AsabaAgentEvent,
  AsabaPersistedRef,
  AsabaRepositoryWrite,
} from "../app/asaba-agent-types";
import type { SqliteArticleRepository } from "../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import type { Milestone, Project, ProjectTask } from "../app/project-types";

type Repositories = {
  projects: Pick<SqliteProjectRepository, "get" | "list" | "saveWorkspace" | "saveTask">;
  articles: Pick<SqliteArticleRepository, "save">;
};

function newTask(id: string, title: string, now: string): ProjectTask {
  return {
    id, title, projectId: null, milestoneId: null, direction: "uncategorized",
    actionType: "organize", definitionOfDone: "", steps: [], currentFocus: "",
    details: "", benefit: "", dueDate: "", status: "later",
    waitingFor: "", resumeAction: "", context: "anywhere", sortOrder: 10,
    createdAt: now, updatedAt: now, completedAt: null,
  };
}

export async function persistAsabaAction(repositories: Repositories, request: AsabaRepositoryWrite): Promise<AsabaPersistedRef> {
  const { operation, actionId, persistedRef } = request;
  const receipt = { actionId, reference: persistedRef };
  const now = new Date().toISOString();
  if (operation.type === "save_note") {
    await repositories.articles.save({
      id: persistedRef.id, slug: "asaba-" + actionId, collection: "notes",
      collectionLabel: "笔记", title: operation.title, body: operation.markdown,
      created: now.slice(0, 10), updated: now, branch: "待分类", subbranch: "",
      stage: "种子", validity: "待验证", category: "uncategorized",
      tags: [], type: "想法", project: "", confidence: "低",
      source: ["浅羽随手记", ...operation.sources],
      reviewDate: "", summary: operation.markdown.slice(0, 88), next: "",
    }, receipt);
  } else if (operation.change.mode === "new_project") {
    const { projectTitle, outcome, actionTitle, milestones = [] } = operation.change;
    const projects = await repositories.projects.list();
    const project: Project = {
      id: persistedRef.id, title: projectTitle, outcome, motivation: "",
      projectType: "main", planningMode: milestones.length ? "staged" : "direct",
      parentProjectId: null, supportsMilestoneId: null, status: "active",
      category: "uncategorized", sortOrder: projects.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10,
      isDraft: false, sourceNote: "浅羽规划", targetDate: "", reviewDate: "",
      completedAt: null, createdAt: now, updatedAt: now,
    };
    const stages: Milestone[] = milestones.map((title, index) => ({
      id: project.id + "-milestone-" + (index + 1), projectId: project.id, title,
      definitionOfDone: "", status: index === 0 ? "current" : "planned",
      dueDate: "", sortOrder: (index + 1) * 10, createdAt: now, updatedAt: now,
    }));
    const task = actionTitle ? { ...newTask("task-asaba-" + actionId, actionTitle, now), status: "next" as const } : null;
    await repositories.projects.saveWorkspace(project, stages, task, [], receipt);
  } else {
    const { projectId, actionTitle } = operation.change;
    const detail = await repositories.projects.get(projectId);
    if (!detail || !operation.expectedProjectUpdatedAt) throw new Error("项目已变化，请重新生成建议。");
    const task = newTask(persistedRef.id, actionTitle, now);
    task.projectId = projectId;
    task.direction = detail.project.category;
    task.sortOrder = detail.tasks.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10;
    await repositories.projects.saveTask(task, operation.expectedProjectUpdatedAt, receipt);
  }
  return persistedRef;
}

function confirmAction(actionId: string, editedPayload?: AsabaActionEdits) {
  return invoke<ActionConfirmResult>("asaba_agent_confirm_action", { actionId, editedPayload: editedPayload ?? null });
}

function markActionCommitted(actionId: string, persistedRef: AsabaPersistedRef) {
  return invoke<void>("asaba_agent_mark_action_committed", { actionId, persistedRef });
}

export const asabaAgentApi = {
  async send(sessionId: string, input: string, attachments: readonly string[] = [], options?: { model?: string }) {
    const provider = loadAsabaProviderSettings();
    const model = options?.model ?? provider.model;
    if (!model) throw new Error("请在「快捷入口与工具」选择或填写此服务商的模型 ID。");
    return invoke<string>("asaba_agent_send", { sessionId, input, attachments, model, apiBaseUrl: provider.apiBaseUrl });
  },
  cancel(runId: string) {
    return invoke<void>("asaba_agent_cancel", { runId });
  },
  confirmAction,
  markActionCommitted,
  async confirmAndApply(repositories: Repositories, actionId: string, editedPayload?: AsabaActionEdits) {
    const result = await confirmAction(actionId, editedPayload);
    if (result.kind !== "repository_write") return result;
    const persistedRef = await persistAsabaAction(repositories, result);
    await markActionCommitted(actionId, persistedRef);
    return { kind: "already_committed", persistedRef } as const;
  },
  history(sessionId?: string) {
    return invoke<AgentSessionView>("asaba_agent_history", { sessionId: sessionId ?? null });
  },
  readProfile() {
    return invoke<string>("asaba_profile_read");
  },
  writeProfile(markdown: string) {
    return invoke<void>("asaba_profile_write", { markdown });
  },
  listen(handler: (event: AsabaAgentEvent) => void) {
    return listen<AsabaAgentEvent>("asaba-agent-event", (event) => handler(event.payload));
  },
};
