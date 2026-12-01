import type { LifeDomain } from "./domain-taxonomy";

export type ProjectStatus = "active" | "paused" | "completed";

export type ProjectCategory = LifeDomain;

export type ProjectType = "main" | "side" | "experiment";

export type ProjectPlanningMode = "direct" | "staged" | "adaptive";
export type ProjectWorkspaceKind = "goal" | "maintenance";
export type ProjectRunbookItem = { id: string; label: string; command: string; note?: string; privateOnly?: boolean };
export type ProjectDateKind = "deadline" | "target";

export type MilestoneStatus = "current" | "planned" | "completed" | "superseded";

export type ProjectTaskStatus = "next" | "later" | "waiting" | "done" | "cancelled";

export type ProjectLogKind = "general" | "continuation" | "task_progress" | "task_completed" | "plan_revision" | "goal_revision";

export type ProjectTaskStep = {
  id: string;
  title: string;
  completed: boolean;
};

export type ProposalStatus =
  | "pending"
  | "experiment"
  | "accepted"
  | "deferred"
  | "rejected";

export type ActionType =
  | "read"
  | "write"
  | "experiment"
  | "decide"
  | "organize"
  | "communicate"
  | "life";

export type Project = {
  id: string;
  title: string;
  outcome: string;
  motivation: string;
  projectType: ProjectType;
  planningMode: ProjectPlanningMode;
  workspaceKind?: ProjectWorkspaceKind;
  checkpoint?: string;
  runbook?: ProjectRunbookItem[];
  mountedDocs?: string[];
  lastCheckedAt?: string | null;
  parentProjectId: string | null;
  supportsMilestoneId: string | null;
  status: ProjectStatus;
  category: ProjectCategory;
  tags?: string[];
  sortOrder: number;
  isDraft: boolean;
  sourceNote: string;
  targetDate: string;
  targetDateKind?: ProjectDateKind | null;
  reviewDate: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Milestone = {
  predecessorIds?: string[];
  id: string;
  projectId: string;
  title: string;
  definitionOfDone: string;
  status: MilestoneStatus;
  dueDate: string;
  dueDateKind?: ProjectDateKind | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type ProjectTask = {
  id: string;
  projectId: string | null;
  milestoneId: string | null;
  direction: ProjectCategory;
  title: string;
  actionType: ActionType;
  definitionOfDone: string;
  steps: ProjectTaskStep[];
  currentFocus: string;
  details: string;
  benefit: string;
  dueDate: string;
  dueDateKind?: ProjectDateKind | null;
  estimatedDays?: number;
  autoSchedulePaused?: boolean;
  status: ProjectTaskStatus;
  waitingFor: string;
  resumeAction: string;
  context: "anywhere" | "computer" | "phone";
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type ProjectLog = {
  id: string;
  projectId: string | null;
  taskId: string | null;
  kind: ProjectLogKind;
  body: string;
  createdAt: string;
};

export type ProjectProposal = {
  id: string;
  projectId: string;
  title: string;
  problem: string;
  expectedValue: string;
  cost: string;
  status: ProposalStatus;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
};

export type ProjectAccumulation = {
  id: string;
  projectId: string;
  milestoneId: string | null;
  title: string;
  content: string;
  reference: string;
  isOutcome?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProjectSummary = Project & {
  lastProgressAt: string;
  currentMilestone: Milestone | null;
  nextTask: ProjectTask | null;
  openTaskCount: number;
  completedTaskCount: number;
  milestoneCount: number;
  completedMilestoneCount: number;
};

export type ProjectDetail = {
  project: Project;
  milestones: Milestone[];
  tasks: ProjectTask[];
  logs: ProjectLog[];
  proposals: ProjectProposal[];
  accumulations: ProjectAccumulation[];
};

export type ProjectSeed = {
  project: Project;
  milestones: Milestone[];
  tasks: ProjectTask[];
  logs: ProjectLog[];
  proposals?: ProjectProposal[];
  accumulations?: ProjectAccumulation[];
};
