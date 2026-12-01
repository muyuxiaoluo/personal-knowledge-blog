import type { AsabaNoteCategory } from "../desktop/v2/asabaNoteTaxonomy";
import type { ProjectWorkspaceKind } from "./project-types";

type NoteTaxonomyFields = { category?: AsabaNoteCategory; tags?: string[]; projectId?: string };

export type AsabaProjectChange =
  | { mode: "new_project"; projectTitle: string; outcome: string; workspaceKind?: ProjectWorkspaceKind; actionTitle?: string; milestones?: string[]; boundFolder?: string; boundFolders?: string[] }
  | { mode: "update_project"; projectId: string; projectTitle?: string; outcome?: string; workspaceKind?: ProjectWorkspaceKind; addMilestones?: string[] }
  | { mode: "add_action"; projectId: string; actionTitle: string }
  | { mode: "update_checkpoint"; projectId: string; checkpoint: string; actionTitle?: string; markChecked?: boolean };

export type AsabaPick = { title: string; reason: string; priceOrTag?: string; url: string; imageUrl?: string };
export type AsabaVisualItem = { title: string; imageUrl: string; thumbnailUrl?: string; sourceUrl: string; domain: string };

export type AsabaActionCard =
  | { id: string; type: "project_proposal"; title: string; summary: string; payload: AsabaProjectChange; confirmed: boolean }
  | ({ id: string; type: "note_proposal"; title: string; markdown: string; confirmed: boolean } & NoteTaxonomyFields)
  | { id: string; type: "profile_proposal"; summary: string; markdown: string; confirmed: boolean }
  | {
    id: string; type: "mcp_tool_call"; serverId: string; serverName: string;
    toolName: string; displayName: string; summary: string; argumentsPreview: string;
    destructive: boolean; confirmed: boolean; ok?: boolean; resultSummary?: string;
  }
  | { id: string; type: "curated_picks"; badge: string; items: AsabaPick[]; noteContentToSave?: string; confirmed: boolean }
  | { id: string; type: "visual_gallery"; query: string; caption?: string; items: AsabaVisualItem[] }
  | { id: string; type: "worker_dispatch"; title: string; repository: string; taskBrief: string; confirmed: boolean }
  | { jobId: string; type: "worker_result"; summary: string; diffPreview?: string; testPassed?: boolean; applied: boolean };

export type AsabaAgentEvent = { sessionId: string } & (
  | { kind: "state"; runId: string; mood: "thinking" | "searching" | "dispatching" | "ready" | "error"; statusText: string }
  | { kind: "tool_activity"; runId: string; tool: string; label: string; done: boolean }
  | { kind: "delta"; runId: string; textOffset: number; text: string }
  | { kind: "action_card"; runId: string; card: AsabaActionCard }
  | { kind: "worker_progress"; jobId: string; summary: string; state: "running" | "review" | "completed" | "failed" }
  | { kind: "workspace_changed" }
  | { kind: "session_title_updated"; title: string }
  | { kind: "done"; runId: string }
  | { kind: "error"; runId: string; message: string }
);

export type AgentSessionSummary = {
  workspaceFolder?: string;
  workspaceFolders: string[];
  sourceSessionId?: string;
  sessionId: string;
  title: string;
  projectId: string | null;
  projectTitle: string | null;
  turnCount: number;
  running: boolean;
  createdAt: string;
  updatedAt: string;
  preview: string;
};

export type AsabaReasoningEffort = "none" | "low" | "high" | "max";

type AsabaTokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens?: number;
};

export type AsabaCallUsage = AsabaTokenUsage & {
  round: number;
  tools?: string[];
  toolResultChars?: number;
};

export type AsabaRunUsage = AsabaTokenUsage & {
  model: string;
  officialProvider?: boolean;
  deepThinking: boolean;
  reasoningEffort?: AsabaReasoningEffort;
  apiCalls: number;
  calls?: AsabaCallUsage[];
};

export type AgentSessionView = {
  workspaceFolder?: string;
  workspaceFolders?: string[];
  handoffBrief?: string;
  sourceSessionId?: string;
  sessionId: string | null;
  runs: Array<{
    runId: string;
    input: string;
    assistantText: string;
    status: "running" | "completed" | "cancelled" | "interrupted" | "failed";
    createdAt: string;
    updatedAt: string;
    error: string | null;
    cards: AsabaActionCard[];
    usage?: AsabaRunUsage;
  }>;
};

export type AsabaHandoffSessionResult = {
  sessionId: string;
  title: string;
  handoffBrief: string;
  sourceSessionId: string;
  workspaceFolder?: string;
  workspaceFolders?: string[];
  projectId?: string;
  projectTitle?: string;
};

export type AsabaPersistedRef = { type: "project" | "task" | "note"; id: string };

export type AsabaActionEdits =
  | { projectTitle?: string; outcome?: string; workspaceKind?: ProjectWorkspaceKind; actionTitle?: string | null; milestones?: string[] }
  | { actionTitle: string }
  | { checkpoint: string; actionTitle?: string | null }
  | { title?: string; markdown?: string; category?: AsabaNoteCategory | null; tags?: string[] }
  | { taskBrief: string };

export type AsabaRepositoryWrite = {
  kind: "repository_write";
  actionId: string;
  persistedRef: AsabaPersistedRef;
  operation:
    | { type: "project"; change: AsabaProjectChange; expectedProjectUpdatedAt: string | null }
    | ({ type: "save_note"; title: string; markdown: string; sources: string[] } & NoteTaxonomyFields);
};

export type ActionConfirmResult =
  | AsabaRepositoryWrite
  | { kind: "already_committed"; persistedRef: AsabaPersistedRef }
  | { kind: "profile_updated" }
  | { kind: "mcp_executed"; ok: boolean; summary: string }
  | { kind: "worker_dispatched"; jobId: string };
