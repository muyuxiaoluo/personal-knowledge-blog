import { invoke } from "@tauri-apps/api/core";
import type { ProjectWorkspaceKind } from "../../app/project-types";
import type { FocusSession } from "../../app/work-types";

export type HubProject = { id: string; title: string; workspaceKind: ProjectWorkspaceKind };
export type HubTask = { id: string; projectId: string; projectTitle: string; title: string; status: "next" | "later" };
export type HubActivity = { enabled: boolean; application: string | null; minutes: number | null; recentWindowTitle: string | null };
export type HubSnapshot = {
  activeProjects: HubProject[];
  activeFocus: FocusSession | null;
  quickTasks: HubTask[];
  activitySummary: HubActivity;
};

export const companionHubApi = {
  snapshot: () => invoke<HubSnapshot>("companion_hub_snapshot"),
  startFocus: (projectId: string | null) => invoke<FocusSession>("companion_hub_start_focus", { projectId, label: null }),
  stopFocus: (sessionId: string) => invoke<FocusSession>("companion_hub_stop_focus", { sessionId }),
  completeTask: (taskId: string) => invoke<void>("companion_hub_complete_task", { taskId }),
};
