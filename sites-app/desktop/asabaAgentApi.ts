import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { companionApi } from "./companionApi";
import { loadAsabaProviderSettings, supportsAsabaDeepThinking } from "../app/asaba-provider-settings";
import type {
  ActionConfirmResult,
  AgentSessionSummary,
  AgentSessionView,
  AsabaActionEdits,
  AsabaAgentEvent,
  AsabaHandoffSessionResult,
  AsabaPersistedRef,
  AsabaReasoningEffort,
  AsabaRepositoryWrite,
} from "../app/asaba-agent-types";
import type { SqliteArticleRepository } from "../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import type { Milestone, Project, ProjectTask } from "../app/project-types";

export type AsabaMemorySnapshot = {
  markdown: string;
  updatedAt: string | null;
  revision: string;
};

type Repositories = {
  projects: Pick<SqliteProjectRepository, "get" | "list" | "saveWorkspace" | "saveTask" | "updateWorkspaceCheckpoint" | "applyProjectUpdateProposal">;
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

export async function persistAsabaAction(repositories: Repositories, request: AsabaRepositoryWrite, options: {
  bindRepository?: typeof companionApi.bindRepository;
  bindRepositories?: typeof companionApi.bindRepositories;
  onNotice?: (message: string) => void;
} = {}): Promise<{ persistedRef: AsabaPersistedRef; projectUpdatedAt?: string }> {
  const { operation, actionId, persistedRef } = request;
  const receipt = { actionId, reference: persistedRef };
  const now = new Date().toISOString();
  if (operation.type === "save_note") {
    const linked = operation.projectId ? (await repositories.projects.get(operation.projectId))?.project : undefined;
    if (operation.projectId && (!linked || linked.isDraft || linked.status === "completed")) {
      throw new Error("笔记关联项目不可用，请重新生成建议。");
    }
    await repositories.articles.save({
      id: persistedRef.id, slug: "asaba-" + actionId, collection: "notes",
      collectionLabel: "笔记", title: operation.title, body: operation.markdown,
      created: now.slice(0, 10), updated: now, branch: operation.category ? "已整理" : "待分类", subbranch: "",
      stage: "种子", validity: "待验证", category: operation.category ?? "uncategorized",
      tags: operation.tags ?? [], type: "想法", project: linked?.title ?? "", projectId: linked?.id ?? "", confidence: "低",
      source: ["浅羽随手记", ...operation.sources],
      reviewDate: "", summary: operation.markdown.slice(0, 88), next: "",
    }, receipt);
  } else if (operation.change.mode === "new_project") {
    const { projectTitle, outcome, actionTitle, workspaceKind = "goal" } = operation.change;
    const milestones = workspaceKind === "maintenance" ? [] : operation.change.milestones ?? [];
    const projects = await repositories.projects.list();
    const project: Project = {
      id: persistedRef.id, title: projectTitle, outcome, motivation: "",
      projectType: "main", workspaceKind, planningMode: milestones.length ? "staged" : "direct",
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
    const { boundFolders, boundFolder } = operation.change;
    if (boundFolders?.length || boundFolder) {
      try {
        if (boundFolders?.length) await (options.bindRepositories ?? companionApi.bindRepositories)(persistedRef.id, boundFolders);
        else if (boundFolder) await (options.bindRepository ?? companionApi.bindRepository)(persistedRef.id, boundFolder);
      } catch (error) {
        options.onNotice?.(`项目已创建，本地目录绑定失败：${String(error)}。可在项目详情重新绑定。`);
      }
    }
  } else if (operation.change.mode === "update_project") {
    if (!operation.expectedProjectUpdatedAt) throw new Error("项目已变化，请重新生成建议。");
    const projectUpdatedAt = await repositories.projects.applyProjectUpdateProposal(operation.change, operation.expectedProjectUpdatedAt, receipt);
    return { persistedRef, projectUpdatedAt };
  } else if (operation.change.mode === "update_checkpoint") {
    if (!operation.expectedProjectUpdatedAt) throw new Error("项目已变化，请重新生成建议。");
    const projectUpdatedAt = await repositories.projects.updateWorkspaceCheckpoint(operation.change, operation.expectedProjectUpdatedAt, receipt);
    return { persistedRef, projectUpdatedAt };
  } else {
    const { projectId, actionTitle } = operation.change;
    const detail = await repositories.projects.get(projectId);
    if (!detail || !operation.expectedProjectUpdatedAt) throw new Error("项目已变化，请重新生成建议。");
    const task = newTask(persistedRef.id, actionTitle, now);
    task.projectId = projectId;
    task.direction = detail.project.category;
    task.sortOrder = detail.tasks.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10;
    const { projectUpdatedAt } = await repositories.projects.saveTask(task, operation.expectedProjectUpdatedAt, receipt);
    return { persistedRef, projectUpdatedAt };
  }
  return { persistedRef };
}

function confirmAction(actionId: string, editedPayload?: AsabaActionEdits) {
  return invoke<ActionConfirmResult>("asaba_agent_confirm_action", { actionId, editedPayload: editedPayload ?? null });
}

function markActionCommitted(actionId: string, persistedRef: AsabaPersistedRef, projectUpdatedAt?: string) {
  return invoke<void>("asaba_agent_mark_action_committed", { actionId, persistedRef, projectUpdatedAt: projectUpdatedAt ?? null });
}

// A sibling must be revalidated after the previous write has advanced its proposal.
let pendingConfirmation: Promise<unknown> = Promise.resolve();

async function confirmAndApply(repositories: Repositories, actionId: string, editedPayload?: AsabaActionEdits) {
  const result = await confirmAction(actionId, editedPayload);
  if (result.kind !== "repository_write") return result;
  let warning: string | undefined;
  const { persistedRef, projectUpdatedAt } = await persistAsabaAction(repositories, result, { onNotice: (message) => { warning = message; } });
  await markActionCommitted(actionId, persistedRef, projectUpdatedAt);
  return { kind: "already_committed", persistedRef, warning } as const;
}

export const asabaAgentApi = {
  async send(sessionId: string, input: string, attachments: readonly string[] = [], options?: {
    model?: string; projectId?: string; projectTitle?: string; workspaceFolder?: string | null; workspaceFolders?: string[]; reasoningEffort?: AsabaReasoningEffort;
  }) {
    const provider = loadAsabaProviderSettings();
    const model = options?.model ?? provider.model;
    if (!model) throw new Error("请在「快捷入口与工具」选择或填写此服务商的模型 ID。");
    return invoke<string>("asaba_agent_send", {
      sessionId, input, attachments, model, apiBaseUrl: provider.apiBaseUrl,
      projectId: options?.projectId ?? null, projectTitle: options?.projectTitle ?? null,
      workspaceFolder: options?.workspaceFolder ?? null,
      workspaceFolders: options?.workspaceFolders ?? null,
      reasoningEffort: supportsAsabaDeepThinking({ ...provider, model }) ? (options?.reasoningEffort ?? "none") : null,
    });
  },
  cancel(runId: string) {
    return invoke<void>("asaba_agent_cancel", { runId });
  },
  confirmAction,
  markActionCommitted,
  confirmAndApply(repositories: Repositories, actionId: string, editedPayload?: AsabaActionEdits) {
    const confirmation = pendingConfirmation.then(() => confirmAndApply(repositories, actionId, editedPayload));
    pendingConfirmation = confirmation.catch(() => undefined);
    return confirmation;
  },
  history(sessionId?: string) {
    return invoke<AgentSessionView>("asaba_agent_history", { sessionId: sessionId ?? null });
  },
  async handoffSession(sourceSessionId: string) {
    const { model, apiBaseUrl } = loadAsabaProviderSettings();
    if (!model) throw new Error("请在「快捷入口与工具」选择或填写此服务商的模型 ID。");
    return invoke<AsabaHandoffSessionResult>("asaba_agent_handoff_session", { sourceSessionId, model, apiBaseUrl });
  },
  listSessions() {
    return invoke<AgentSessionSummary[]>("asaba_agent_list_sessions");
  },
  renameSession(sessionId: string, title: string) {
    return invoke<void>("asaba_agent_rename_session", { sessionId, title });
  },
  deleteSession(sessionId: string) {
    return invoke<void>("asaba_agent_delete_session", { sessionId });
  },
  setWorkspaceFolder(sessionId: string, workspaceFolder: string | null) {
    return invoke<string | null>("asaba_agent_set_workspace_folder", { sessionId, workspaceFolder });
  },
  setWorkspaceFolders(sessionId: string, workspaceFolders: string[]) {
    return invoke<string[]>("asaba_agent_set_workspace_folders", { sessionId, workspaceFolders });
  },
  readProfile() {
    return invoke<string>("asaba_profile_read");
  },
  writeProfile(markdown: string) {
    return invoke<void>("asaba_profile_write", { markdown });
  },
  readMemory: () => invoke<AsabaMemorySnapshot>("asaba_memory_read"),
  writeMemory: (markdown: string) => invoke<AsabaMemorySnapshot>("asaba_memory_write", { markdown }),
  clearMemory: () => invoke<AsabaMemorySnapshot>("asaba_memory_clear"),
  listen(handler: (event: AsabaAgentEvent) => void) {
    return listen<AsabaAgentEvent>("asaba-agent-event", (event) => handler(event.payload));
  },
};
