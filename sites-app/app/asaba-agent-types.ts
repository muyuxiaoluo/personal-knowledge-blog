export type AsabaProjectChange =
  | { mode: "new_project"; projectTitle: string; outcome: string; actionTitle?: string; milestones?: string[] }
  | { mode: "add_action"; projectId: string; actionTitle: string };

export type AsabaPick = { title: string; reason: string; priceOrTag?: string; url: string };

export type AsabaActionCard =
  | { id: string; type: "project_proposal"; title: string; summary: string; payload: AsabaProjectChange; confirmed: boolean }
  | { id: string; type: "note_proposal"; title: string; markdown: string; confirmed: boolean }
  | { id: string; type: "curated_picks"; badge: string; items: AsabaPick[]; noteContentToSave?: string; confirmed: boolean }
  | { id: string; type: "worker_dispatch"; title: string; repository: string; taskBrief: string; confirmed: boolean }
  | { jobId: string; type: "worker_result"; summary: string; diffPreview?: string; testPassed?: boolean; applied: boolean };

export type AsabaAgentEvent =
  | { kind: "state"; runId: string; mood: "thinking" | "searching" | "dispatching" | "ready" | "error"; statusText: string }
  | { kind: "tool_activity"; runId: string; tool: string; label: string; done: boolean }
  | { kind: "delta"; runId: string; text: string }
  | { kind: "action_card"; runId: string; card: AsabaActionCard }
  | { kind: "worker_progress"; jobId: string; summary: string; state: "running" | "review" | "completed" | "failed" }
  | { kind: "done"; runId: string }
  | { kind: "error"; runId: string; message: string };

export type AgentSessionView = {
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
  }>;
};

export type AsabaPersistedRef = { type: "project" | "task" | "note"; id: string };

export type AsabaActionEdits =
  | { projectTitle?: string; outcome?: string; actionTitle?: string | null; milestones?: string[] }
  | { actionTitle: string }
  | { title?: string; markdown?: string }
  | { taskBrief: string };

export type AsabaRepositoryWrite = {
  kind: "repository_write";
  actionId: string;
  persistedRef: AsabaPersistedRef;
  operation:
    | { type: "project"; change: AsabaProjectChange; expectedProjectUpdatedAt: string | null }
    | { type: "save_note"; title: string; markdown: string; sources: string[] };
};

export type ActionConfirmResult =
  | AsabaRepositoryWrite
  | { kind: "already_committed"; persistedRef: AsabaPersistedRef }
  | { kind: "worker_dispatched"; jobId: string };
