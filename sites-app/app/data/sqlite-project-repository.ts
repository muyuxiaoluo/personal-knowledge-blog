import { projectDateKind } from "../project-dates";
import { nextRevision } from "./project-revision";
import { normalizeMountedDocs, readMountedDocs } from "./project-mounted-docs";
import type { CareerWrite } from "../asaba-career";
import { routeParents, validateRoute } from "../project-route";
import { prepareProjectRoute } from "../project-route-proposal";
import type {
  Milestone,
  MilestoneStatus,
  Project,
  ProjectAccumulation,
  ProjectCategory,
  ProjectDetail,
  ProjectLog,
  ProjectLogKind,
  ProjectPlanningMode,
  ProjectRunbookItem,
  ProjectProposal,
  ProjectSeed,
  ProjectStatus,
  ProjectSummary,
  ProjectTask,
  ProjectTaskStatus,
  ProjectType,
  ProposalStatus,
} from "../project-types";
import type { ProjectAdjustmentDraft, ProjectRouteDraft } from "../ai-api-types";
import { normalizeLifeDomain } from "../domain-taxonomy";
import {
  ProjectRepositoryError,
  type ProjectRepository,
  type ProjectWeekState,
  type ProjectWeekWrite,
} from "./project-repository";
import { executeSqliteCreateWithReceipt, executeSqliteTransaction, type SqliteCreateReceipt, type SqliteDatabase, type SqliteStatement } from "./sqlite-article-repository";
import type { WorkspaceFields, CheckpointChange, ProjectUpdateProposal } from "./sqlite-project-workspace";
import { projectWeekKey, readWeekSettings, type WeekAction } from "../project-week";
import { normalizeProjectTags } from "../project-selectors";

const careerSnapshotSql = `SELECT json_array(p.updated_at, p.status, p.planning_mode,
  json((SELECT json_group_array(json_array(id, updated_at, status, sort_order))
    FROM (SELECT id, updated_at, status, sort_order FROM project_milestones WHERE project_id = p.id ORDER BY id))),
  json((SELECT json_group_array(json_array(id, updated_at, status))
    FROM (SELECT id, updated_at, status FROM project_tasks WHERE project_id = p.id AND deleted_at IS NULL ORDER BY id)))
) AS stamp FROM projects p WHERE p.id = ?1 AND p.status = 'active' AND p.is_draft = 0`;

const projectWeekSnapshot = `SELECT json_object(
  'settings', (SELECT value FROM app_meta WHERE key = '${projectWeekKey}'),
  'rest', json((SELECT json_group_array(rest_date) FROM (SELECT rest_date FROM rest_days ORDER BY rest_date))),
  'actions', json((SELECT json_group_array(json_array(id, project_id, title, status, due, goal, planned, minutes, source, active, updated, plan_updated, project_updated, stage_updated))
    FROM (SELECT t.id, t.project_id, t.title, t.status,
      min(coalesce(nullif(CASE WHEN t.due_date_kind = 'deadline' THEN t.due_date END, ''), '9999'), coalesce(nullif(CASE WHEN m.due_date_kind = 'deadline' THEN m.due_date END, ''), '9999'), coalesce(nullif(CASE WHEN p.target_date_kind = 'deadline' THEN p.target_date END, ''), '9999')) AS due,
      min(coalesce(nullif(CASE WHEN t.due_date_kind = 'target' THEN t.due_date END, ''), '9999'), coalesce(nullif(CASE WHEN m.due_date_kind = 'target' THEN m.due_date END, ''), '9999'), coalesce(nullif(CASE WHEN p.target_date_kind = 'target' THEN p.target_date END, ''), '9999')) AS goal,
      coalesce(tp.planned_date, '') AS planned, coalesce(nullif(tp.estimate_minutes, 0), 30) AS minutes,
      coalesce(tp.source, '') AS source, EXISTS (SELECT 1 FROM focus_sessions f WHERE f.task_id = t.id AND f.ended_at IS NULL) AS active,
      t.updated_at AS updated, tp.updated_at AS plan_updated, p.updated_at AS project_updated, m.updated_at AS stage_updated
      FROM project_tasks t LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN project_milestones m ON m.id = t.milestone_id LEFT JOIN task_plans tp ON tp.task_id = t.id
      WHERE t.deleted_at IS NULL AND (t.project_id IS NULL OR (p.status = 'active' AND p.is_draft = 0))
      ORDER BY t.sort_order, t.id))),
  'projects', json((SELECT json_group_array(json_array(id, status, updated_at)) FROM (SELECT id, status, updated_at FROM projects ORDER BY id))),
  'stages', json((SELECT json_group_array(json_array(id, status, updated_at)) FROM (SELECT id, status, updated_at FROM project_milestones ORDER BY id))),
  'focus', (SELECT id FROM focus_sessions WHERE ended_at IS NULL LIMIT 1)
) AS revision`;

const PROJECT_SEED_VERSION = "4";

type ProjectRow = {
  id: string;
  title: string;
  outcome: string;
  motivation: string;
  project_type: ProjectType;
  planning_mode: ProjectPlanningMode;
  parent_project_id: string | null;
  supports_milestone_id: string | null;
  status: ProjectStatus | "waiting";
  category: ProjectCategory;
  tags_json: string;
  sort_order: number;
  is_draft: number;
  source_note: string;
  target_date: string;
  target_date_kind?: Project["targetDateKind"];
  review_date: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  workspace_kind?: string;
  checkpoint?: string;
  runbook_json?: string;
  mounted_docs_json?: string;
  last_checked_at?: string | null;
  last_progress_at?: string;
};

type MilestoneRow = {
  predecessor_ids: string | null;
  id: string;
  project_id: string;
  title: string;
  definition_of_done: string;
  status: MilestoneStatus;
  due_date: string;
  due_date_kind?: ProjectTask["dueDateKind"];
  sort_order: number;
  created_at: string;
  updated_at: string;
};

type ProjectTaskRow = {
  id: string;
  project_id: string | null;
  milestone_id: string | null;
  direction: ProjectCategory;
  title: string;
  action_type: ProjectTask["actionType"];
  definition_of_done: string;
  steps_json: string;
  current_focus: string;
  details: string;
  benefit: string;
  due_date: string;
  due_date_kind?: ProjectTask["dueDateKind"];
  estimated_days: number;
  auto_schedule_paused: number;
  status: ProjectTaskStatus;
  waiting_for: string;
  resume_action: string;
  context: ProjectTask["context"];
  sort_order: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  deleted_at: string | null;
  deleted_plan_json: string;
};

type TaskPlanSnapshotRow = {
  task_id: string;
  planned_date: string;
  source?: "manual" | "auto";
  skip_auto_date?: string;
  priority: string;
  estimate_minutes: number;
  sort_order: number;
  updated_at: string;
};

type ProjectLogRow = {
  id: string;
  project_id: string | null;
  task_id: string | null;
  kind: ProjectLogKind;
  body: string;
  created_at: string;
};

type ProjectProposalRow = {
  id: string;
  project_id: string;
  title: string;
  problem: string;
  expected_value: string;
  cost: string;
  status: ProposalStatus;
  review_note: string;
  created_at: string;
  updated_at: string;
};

type ProjectAccumulationRow = {
  id: string;
  project_id: string;
  milestone_id: string | null;
  kind: string;
  title: string;
  completed_work: string;
  takeaway: string;
  reference: string;
  created_at: string;
  updated_at: string;
};

const migrations = [
  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    outcome TEXT NOT NULL,
    motivation TEXT NOT NULL,
    project_type TEXT NOT NULL DEFAULT 'main',
    planning_mode TEXT NOT NULL DEFAULT 'direct',
    parent_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    supports_milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    category TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_draft INTEGER NOT NULL DEFAULT 1,
    source_note TEXT NOT NULL DEFAULT '',
    target_date TEXT NOT NULL DEFAULT '',
    review_date TEXT NOT NULL DEFAULT '',
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS project_milestones (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    definition_of_done TEXT NOT NULL,
    status TEXT NOT NULL,
    due_date TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS project_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
    direction TEXT NOT NULL DEFAULT 'uncategorized',
    title TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'organize',
    definition_of_done TEXT NOT NULL DEFAULT '',
    steps_json TEXT NOT NULL DEFAULT '[]',
    current_focus TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    benefit TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    estimated_days INTEGER NOT NULL DEFAULT 0,
    auto_schedule_paused INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    waiting_for TEXT NOT NULL DEFAULT '',
    resume_action TEXT NOT NULL DEFAULT '',
    context TEXT NOT NULL DEFAULT 'anywhere',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT,
    deleted_plan_json TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS project_logs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES project_tasks(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'general',
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS project_proposals (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    problem TEXT NOT NULL DEFAULT '',
    expected_value TEXT NOT NULL DEFAULT '',
    cost TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    review_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS project_accumulations (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    title TEXT NOT NULL,
    completed_work TEXT NOT NULL DEFAULT '',
    takeaway TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_projects_status_order ON projects(status, sort_order, updated_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_project_milestones_project_status ON project_milestones(project_id, status, sort_order)",
  "CREATE INDEX IF NOT EXISTS idx_project_tasks_project_status ON project_tasks(project_id, status, sort_order)",
  "CREATE INDEX IF NOT EXISTS idx_project_logs_project_created ON project_logs(project_id, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_project_proposals_project_status ON project_proposals(project_id, status, updated_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_project_accumulations_project_updated ON project_accumulations(project_id, updated_at DESC)",
] as const;

export class SqliteProjectRepository implements ProjectRepository {
  async readProjectWeek(): Promise<ProjectWeekState> {
    await this.initialize();
    const [{ revision }] = await this.database.select<{ revision: string }>(projectWeekSnapshot);
    const data = JSON.parse(revision) as {
      settings: string | null; rest: string[];
      actions: [string, string | null, string, ProjectTaskStatus, string, string, string, number, string, number][];
    };
    const settings = readWeekSettings(data.settings);
    const actions = data.actions.map(([id, projectId, title, status, due, goal, date, minutes, source, active]): WeekAction => ({
      id, projectId, title, status, due: due === "9999" ? "" : due, target: goal === "9999" ? "" : goal, date, minutes,
      after: settings.managed[id]?.after ?? [],
      fixed: Boolean(active) || ["done", "waiting", "cancelled"].includes(status) ||
        Boolean(date && source === "manual" && (settings.managed[id]?.date !== date || settings.managed[id]?.locked)),
    }));
    return { revision, settings, rest: data.rest, actions };
  }

  async applyProjectWeek(write: ProjectWeekWrite): Promise<void> {
    const { revision, settings, project, milestones = [], tasks, placements, reason } = write;
    const changedMessage = "安排已变化，请刷新预览后再确认。";
    if ((await this.readProjectWeek()).revision !== revision) throw new Error(changedMessage);
    const now = this.now();
    const statements: SqliteStatement[] = [{
      sql: `SELECT json_extract(CASE WHEN (${projectWeekSnapshot}) = ? THEN '{}' ELSE 'schedule changed' END, '$.guard')`,
      bindValues: [revision],
    }];
    if (project) statements.push(projectWriteStatement(project), ...milestones.map(milestoneWriteStatement));
    statements.push(...tasks.map(taskWriteStatement));
    const managed = { ...settings.managed };
    for (const [index, { action, date }] of placements.entries()) {
      managed[action.id] = { date, after: action.after };
      statements.push({
        sql: "UPDATE project_tasks SET auto_schedule_paused = 1, updated_at = ? WHERE id = ? AND auto_schedule_paused = 0",
        bindValues: [now, action.id],
      }, {
        sql: `INSERT INTO task_plans (task_id, planned_date, source, skip_auto_date, priority, estimate_minutes, sort_order, updated_at)
          VALUES (?, ?, 'manual', '', 'normal', ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET
          planned_date = excluded.planned_date, source = 'manual', skip_auto_date = '', estimate_minutes = excluded.estimate_minutes, updated_at = excluded.updated_at`,
        bindValues: [action.id, date, action.minutes, index, now],
      });
      if (reason && action.projectId && action.date !== date) {
        statements.push({
          sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, ?, 'plan_revision', ?, ?)",
          bindValues: [`log-week-${globalThis.crypto.randomUUID()}`, action.projectId, action.id,
            `${reason}。安排：${action.date || "待安排"} → ${date || "待安排"}`, now],
        });
      }
    }
    statements.push({
      sql: "INSERT INTO app_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      bindValues: [projectWeekKey, JSON.stringify({ ...settings, managed })],
    });
    try {
      await executeSqliteTransaction(this.database, statements);
      this.indexCache.clear();
    } catch (error) {
      if ((await this.readProjectWeek()).revision !== revision) throw new Error(changedMessage);
      throw error;
    }
  }

  private initialization: Promise<void> | null = null;
  private indexCache = new Map<string, Pick<ProjectDetail, "project" | "milestones" | "tasks">>();

  constructor(
    private readonly database: SqliteDatabase,
    private readonly options: {
      seedProjects?: ProjectSeed[];
      clock?: () => Date;
    } = {},
  ) {}

  private now() {
    return (this.options.clock ?? (() => new Date()))().toISOString();
  }

  private async initialize() {
    this.initialization ??= this.applyMigrationsAndSeed().catch((error) => {
      this.initialization = null;
      throw error;
    });
    await this.initialization;
  }

  async ready() {
    await this.initialize();
  }

  private async applyMigrationsAndSeed() {
    await this.database.execute("PRAGMA foreign_keys = ON");
    for (const statement of migrations) await this.database.execute(statement);
    const planningModeAdded = await this.ensureColumn("projects", "planning_mode", "TEXT NOT NULL DEFAULT 'direct'");
    await this.ensureColumn("projects", "target_date", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("projects", "review_date", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("projects", "completed_at", "TEXT");
    await this.ensureColumn("projects", "project_type", "TEXT NOT NULL DEFAULT 'main'");
    await this.ensureColumn("projects", "parent_project_id", "TEXT");
    await this.ensureColumn("projects", "supports_milestone_id", "TEXT");
    await this.ensureColumn("projects", "tags_json", "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn("projects", "workspace_kind", "TEXT NOT NULL DEFAULT 'goal'");
    await this.ensureColumn("projects", "checkpoint", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("projects", "runbook_json", "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn("projects", "mounted_docs_json", "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn("projects", "last_checked_at", "TEXT");
    await this.ensureColumn("project_milestones", "due_date", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_milestones", "predecessor_ids", "TEXT");
    await this.ensureColumn("project_tasks", "action_type", "TEXT NOT NULL DEFAULT 'organize'");
    await this.ensureColumn("project_tasks", "definition_of_done", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "steps_json", "TEXT NOT NULL DEFAULT '[]'");
    await this.ensureColumn("project_tasks", "current_focus", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "details", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "benefit", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "due_date", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "estimated_days", "INTEGER NOT NULL DEFAULT 0");
    await this.ensureColumn("project_tasks", "auto_schedule_paused", "INTEGER NOT NULL DEFAULT 0");
    await this.ensureColumn("project_tasks", "deleted_at", "TEXT");
    await this.ensureColumn("project_tasks", "deleted_plan_json", "TEXT NOT NULL DEFAULT ''");
    await this.ensureColumn("project_tasks", "direction", "TEXT NOT NULL DEFAULT 'uncategorized'");
    await this.ensureColumn("project_logs", "task_id", "TEXT");
    await this.ensureColumn("project_logs", "kind", "TEXT NOT NULL DEFAULT 'general'");
    await this.ensureNullableActionTables();
    await this.ensureColumn("projects", "target_date_kind", "TEXT");
    await this.ensureColumn("project_milestones", "due_date_kind", "TEXT");
    await this.ensureColumn("project_tasks", "due_date_kind", "TEXT");
    if (planningModeAdded) {
      await this.database.execute(
        `UPDATE projects
         SET planning_mode = CASE
           WHEN EXISTS(SELECT 1 FROM project_milestones WHERE project_id = projects.id) THEN 'staged'
           ELSE 'direct'
         END`,
      );
    }
    await this.database.execute("UPDATE projects SET status = 'paused' WHERE status = 'waiting'");
    await this.database.execute(
      `UPDATE projects
       SET category = CASE category
         WHEN 'research' THEN 'learning'
         WHEN 'creative' THEN 'creative'
         WHEN 'product' THEN 'systems'
         WHEN 'maintenance' THEN 'systems'
         WHEN 'support' THEN 'systems'
         WHEN 'personal' THEN 'uncategorized'
         WHEN '科研' THEN 'learning'
         WHEN '创作' THEN 'creative'
         WHEN '产品' THEN 'systems'
         ELSE category
       END`,
    );
    await this.database.execute("CREATE INDEX IF NOT EXISTS idx_projects_parent_status ON projects(parent_project_id, status, sort_order)");
    await this.database.execute("PRAGMA optimize");

    const seeded = await this.database.select<{ value: string }>(
      "SELECT value FROM app_meta WHERE key = 'project_seed_version' LIMIT 1",
    );
    if (seeded[0]?.value === PROJECT_SEED_VERSION) { await this.migrateRouteRelations(); return; }

    for (const seed of this.options.seedProjects ?? []) {
      await this.insertSeed(seed);
    }
    await this.database.execute(
      `INSERT INTO app_meta(key, value) VALUES('project_seed_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [PROJECT_SEED_VERSION],
    );
    await this.migrateRouteRelations();
  }

  private async migrateRouteRelations() {
    const rows = await this.database.select<MilestoneRow>("SELECT * FROM project_milestones ORDER BY sort_order ASC");
    const statements: SqliteStatement[] = [];
    for (const projectId of new Set(rows.map((row) => row.project_id))) {
      const nodes = rows.filter((row) => row.project_id === projectId).map(rowToMilestone);
      const parents = routeParents(nodes);
      for (const node of nodes) if (node.predecessorIds === undefined) statements.push({
        sql: "UPDATE project_milestones SET predecessor_ids = ? WHERE id = ?",
        bindValues: [JSON.stringify(parents.get(node.id) ?? []), node.id],
      });
    }
    if (statements.length) await executeSqliteTransaction(this.database, statements);
  }

  private async ensureColumn(table: string, column: string, definition: string) {
    const columns = await this.database.select<{ name: string }>(`PRAGMA table_info(${table})`);
    if (columns.some((item) => item.name === column)) return false;
    await this.database.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }

  private async ensureNullableActionTables() {
    const taskColumns = await this.database.select<{ name: string; notnull: number }>("PRAGMA table_info(project_tasks)");
    const logColumns = await this.database.select<{ name: string; notnull: number }>("PRAGMA table_info(project_logs)");
    const taskProject = taskColumns.find((column) => column.name === "project_id");
    const logProject = logColumns.find((column) => column.name === "project_id");
    const needsTaskRebuild = Boolean(taskProject?.notnull) || !taskColumns.some((column) => column.name === "direction");
    const needsLogRebuild = needsTaskRebuild
      || Boolean(logProject?.notnull)
      || !logColumns.some((column) => column.name === "task_id")
      || !logColumns.some((column) => column.name === "kind");
    if (!needsTaskRebuild && !needsLogRebuild) return;

    const direction = taskColumns.some((column) => column.name === "direction") ? "direction" : "'uncategorized'";
    const taskId = logColumns.some((column) => column.name === "task_id") ? "task_id" : "NULL";
    const logKind = logColumns.some((column) => column.name === "kind") ? "kind" : "'general'";
    const statements: SqliteStatement[] = [];
    if (needsLogRebuild) statements.push({ sql: "ALTER TABLE project_logs RENAME TO project_logs_legacy" });
    if (needsTaskRebuild) statements.push({ sql: "ALTER TABLE project_tasks RENAME TO project_tasks_legacy" });
    if (needsTaskRebuild) statements.push(
      { sql: `CREATE TABLE project_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL,
        direction TEXT NOT NULL DEFAULT 'uncategorized',
        title TEXT NOT NULL,
        action_type TEXT NOT NULL DEFAULT 'organize',
        definition_of_done TEXT NOT NULL DEFAULT '',
        steps_json TEXT NOT NULL DEFAULT '[]',
        current_focus TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        benefit TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        estimated_days INTEGER NOT NULL DEFAULT 0,
        auto_schedule_paused INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        waiting_for TEXT NOT NULL DEFAULT '',
        resume_action TEXT NOT NULL DEFAULT '',
        context TEXT NOT NULL DEFAULT 'anywhere',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        deleted_at TEXT,
        deleted_plan_json TEXT NOT NULL DEFAULT ''
      )` },
      { sql: `INSERT INTO project_tasks(
        id, project_id, milestone_id, direction, title, action_type, definition_of_done, steps_json,
        current_focus, details, benefit, due_date, estimated_days, auto_schedule_paused, status, waiting_for, resume_action, context,
        sort_order, created_at, updated_at, completed_at, deleted_at, deleted_plan_json
      ) SELECT id, project_id, milestone_id, ${direction}, title, action_type, definition_of_done, steps_json,
        current_focus, details, benefit, due_date, estimated_days, auto_schedule_paused, status, waiting_for, resume_action, context,
        sort_order, created_at, updated_at, completed_at, deleted_at, deleted_plan_json
        FROM project_tasks_legacy` },
    );
    if (needsLogRebuild) statements.push(
      { sql: `CREATE TABLE project_logs (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES project_tasks(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'general',
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      )` },
      { sql: `INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at)
        SELECT id, project_id, ${taskId}, ${logKind}, body, created_at FROM project_logs_legacy` },
    );
    if (needsLogRebuild) statements.push({ sql: "DROP TABLE project_logs_legacy" });
    if (needsTaskRebuild) statements.push({ sql: "DROP TABLE project_tasks_legacy" });
    statements.push(
      { sql: "CREATE INDEX IF NOT EXISTS idx_project_tasks_project_status ON project_tasks(project_id, status, sort_order)" },
      { sql: "CREATE INDEX IF NOT EXISTS idx_project_logs_project_created ON project_logs(project_id, created_at DESC)" },
      { sql: "CREATE INDEX IF NOT EXISTS idx_project_logs_task_created ON project_logs(task_id, created_at DESC)" },
    );
    await executeSqliteTransaction(this.database, statements);
  }

  private async insertSeed(seed: ProjectSeed) {
    await this.writeProject(seed.project, true);
    for (const milestone of seed.milestones) await this.writeMilestone(milestone, true);
    for (const task of seed.tasks) await this.writeTask(task, true);
    for (const log of seed.logs) {
      await this.database.execute(
        `INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        [log.id, log.projectId, log.taskId, log.kind, log.body, log.createdAt],
      );
    }
    for (const proposal of seed.proposals ?? []) await this.writeProposal(proposal, true);
    for (const accumulation of seed.accumulations ?? []) await this.writeAccumulation(accumulation, true);
  }

  async list(): Promise<ProjectSummary[]> {
    try {
      await this.initialize();
      const [rows, milestoneRows, taskRows] = await Promise.all([
        this.database.select<ProjectRow>(
          `SELECT p.*, strftime('%Y-%m-%dT%H:%M:%fZ', nullif(max(coalesce(julianday(p.updated_at), 0),
             coalesce((SELECT max(julianday(l.created_at)) FROM project_logs l WHERE l.project_id = p.id AND l.kind != 'plan_revision'
               AND l.body NOT GLOB '调整阶段：*' AND l.body NOT GLOB '新增阶段：*' AND l.body NOT GLOB '移除阶段：*'), 0),
             coalesce((SELECT max(julianday(t.completed_at)) FROM project_tasks t WHERE t.project_id = p.id AND t.status = 'done' AND t.deleted_at IS NULL), 0)
           ), 0)) AS last_progress_at FROM projects p
           ORDER BY
             CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
             sort_order ASC,
             updated_at DESC`,
        ),
        this.database.select<MilestoneRow>(
          "SELECT * FROM project_milestones ORDER BY project_id, sort_order ASC, created_at ASC",
        ),
        this.database.select<ProjectTaskRow>(
          `SELECT * FROM project_tasks WHERE deleted_at IS NULL
           ORDER BY project_id, sort_order ASC, created_at ASC`,
        ),
      ]);
      const milestonesByProject = new Map<string, Milestone[]>();
      for (const row of milestoneRows) {
        const list = milestonesByProject.get(row.project_id) ?? [];
        list.push(rowToMilestone(row));
        milestonesByProject.set(row.project_id, list);
      }
      const tasksByProject = new Map<string, ProjectTask[]>();
      for (const row of taskRows) {
        if (!row.project_id) continue;
        const list = tasksByProject.get(row.project_id) ?? [];
        list.push(rowToTask(row));
        tasksByProject.set(row.project_id, list);
      }
      this.indexCache.clear();
      return rows.map((row) => {
        const project = rowToProject(row);
        const milestones = milestonesByProject.get(project.id) ?? [];
        const tasks = tasksByProject.get(project.id) ?? [];
        this.indexCache.set(project.id, { project, milestones, tasks });
        return {
          ...project,
          lastProgressAt: row.last_progress_at || project.updatedAt,
          currentMilestone: milestones.find((item) => item.status === "current") ?? null,
          nextTask: tasks.find((item) => item.status === "next")
            ?? tasks.find((item) => item.status === "later" && (!item.milestoneId || milestones.some(node => node.id === item.milestoneId && node.status === "current")))
            ?? tasks.find((item) => item.status === "waiting")
            ?? null,
          openTaskCount: tasks.filter((item) => item.status !== "done" && item.status !== "cancelled").length,
          completedTaskCount: tasks.filter((item) => item.status === "done").length,
          milestoneCount: milestones.filter((item) => item.status !== "superseded").length,
          completedMilestoneCount: milestones.filter((item) => item.status === "completed").length,
        };
      });
    } catch (error) {
      throw new ProjectRepositoryError("读取本地项目失败", "read_failed", error);
    }
  }

  async get(id: string): Promise<ProjectDetail | null> {
    try {
      await this.initialize();
      if (!this.indexCache.has(id)) await this.list();
      const cached = this.indexCache.get(id);
      if (!cached) return null;
      const [logs, proposals, accumulations] = await Promise.all([
        this.listLogs(id),
        this.listProposals(id),
        this.listAccumulations(id),
      ]);
      return { ...cached, logs, proposals, accumulations };
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("读取项目详情失败", "read_failed", error);
    }
  }

  async listIndexDetails(): Promise<ProjectDetail[]> {
    await this.initialize();
    if (!this.indexCache.size) await this.list();
    return Array.from(this.indexCache.values(), (detail) => ({
      ...detail,
      logs: [],
      proposals: [],
      accumulations: [],
    }));
  }

  async listPlanningDetails(): Promise<ProjectDetail[]> {
    try {
      const details = await this.listIndexDetails();
      const [logs, accumulations] = await Promise.all([
        this.database.select<ProjectLogRow>(
          `SELECT * FROM (
             SELECT l.*, ROW_NUMBER() OVER (PARTITION BY l.project_id ORDER BY l.created_at DESC, l.id DESC) AS recent_rank,
               ROW_NUMBER() OVER (PARTITION BY l.project_id, l.kind ORDER BY l.created_at DESC, l.id DESC) AS kind_rank
             FROM project_logs l JOIN projects p ON p.id = l.project_id
             WHERE p.status != 'completed' AND p.is_draft = 0
           ) WHERE recent_rank <= 12 OR (kind_rank = 1 AND kind IN ('task_progress', 'task_completed', 'continuation'))
           ORDER BY created_at DESC, id DESC`,
        ),
        this.database.select<ProjectAccumulationRow>(
          `SELECT a.* FROM project_accumulations a JOIN projects p ON p.id = a.project_id
           WHERE p.status != 'completed' AND p.is_draft = 0 ORDER BY a.updated_at DESC, a.id DESC`,
        ),
      ]);
      const logsByProject = new Map<string, ProjectLog[]>();
      for (const row of logs) {
        if (!row.project_id) continue;
        const group = logsByProject.get(row.project_id) ?? [];
        group.push(rowToLog(row)); logsByProject.set(row.project_id, group);
      }
      const accumulationsByProject = new Map<string, ProjectAccumulation[]>();
      for (const row of accumulations) {
        const group = accumulationsByProject.get(row.project_id) ?? [];
        group.push(rowToAccumulation(row)); accumulationsByProject.set(row.project_id, group);
      }
      return details.map((detail) => ({ ...detail, logs: logsByProject.get(detail.project.id) ?? [], accumulations: accumulationsByProject.get(detail.project.id) ?? [] }));
    } catch (error) {
      throw new ProjectRepositoryError("读取全局规划所需的项目进展失败", "read_failed", error);
    }
  }

  async listStandaloneTasks(): Promise<ProjectTask[]> {
    await this.initialize();
    const rows = await this.database.select<ProjectTaskRow>(
      `SELECT * FROM project_tasks
       WHERE project_id IS NULL AND deleted_at IS NULL
       ORDER BY sort_order ASC, created_at ASC`,
    );
    return rows.map(rowToTask);
  }

  async listTaskLogs(taskId: string): Promise<ProjectLog[]> {
    await this.initialize();
    const rows = await this.database.select<ProjectLogRow>(
      "SELECT * FROM project_logs WHERE task_id = ? ORDER BY created_at DESC LIMIT 40",
      [taskId],
    );
    return rows.map(rowToLog);
  }

  async moveStandaloneTask(taskId: string, projectId: string): Promise<void> {
    await this.initialize();
    const { moveStandaloneTask } = await import("./sqlite-project-workspace");
    await moveStandaloneTask(this.database, taskId, projectId, this.now());
    this.indexCache.clear();
  }

  async updateWorkspaceCheckpoint(change: CheckpointChange, expectedUpdatedAt: string, receipt?: SqliteCreateReceipt) {
    await this.initialize();
    const { updateWorkspaceCheckpoint } = await import("./sqlite-project-workspace");
    const updatedAt = await updateWorkspaceCheckpoint(this.database, change, expectedUpdatedAt, this.now(), receipt);
    this.indexCache.clear();
    return updatedAt;
  }

  async applyProjectUpdateProposal(change: ProjectUpdateProposal, expectedUpdatedAt: string, receipt: SqliteCreateReceipt) {
    await this.initialize();
    const { applyProjectUpdateProposal } = await import("./sqlite-project-workspace");
    const revision = await applyProjectUpdateProposal(this.database, change, expectedUpdatedAt, this.now(), receipt);
    this.indexCache.clear();
    return revision;
  }

  async updateWorkspaceFields(id: string, fields: WorkspaceFields, expectedUpdatedAt: string): Promise<void> {
    await this.initialize();
    const { updateWorkspaceFields } = await import("./sqlite-project-workspace");
    await updateWorkspaceFields(this.database, id, fields, expectedUpdatedAt, this.now());
    this.indexCache.clear();
  }

  async saveProject(project: Project, recordGoalChange = false): Promise<Project> {
    this.indexCache.clear();
    if (!project.title.trim() || !project.outcome.trim()) {
      throw new ProjectRepositoryError("项目名称和期望结果不能为空", "invalid_data");
    }
    try {
      await this.initialize();
      const now = this.now();
      const relationship = await this.normalizeRelationship(project);
      const planningMode = normalizePlanningMode(project.planningMode);
      const saved: Project = {
        ...relationship,
        id: project.id || `project-${slugify(project.title)}-${Date.now()}`,
        title: project.title.trim(),
        outcome: project.outcome.trim(),
        motivation: project.motivation.trim(),
        planningMode,
        mountedDocs: project.mountedDocs === undefined ? undefined : normalizeMountedDocs(project.mountedDocs),
        completedAt: relationship.status === "completed" ? relationship.completedAt || now : null,
        createdAt: project.createdAt || now,
        updatedAt: now,
      };
      if (recordGoalChange && project.id) {
        await executeSqliteTransaction(this.database, [
          {
            sql: `INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at)
                  SELECT ?, id, NULL, 'goal_revision', json_object('before', outcome, 'after', ?), ?
                  FROM projects WHERE id = ? AND outcome != ?`,
            bindValues: [crypto.randomUUID(), saved.outcome, now, saved.id, saved.outcome],
          },
          projectWriteStatement(saved),
        ]);
      } else {
        await this.writeProject(saved, false);
      }
      return saved;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存项目失败", "save_failed", error);
    }
  }

  async updateProjectStatus(id: string, status: ProjectStatus, logBody: string): Promise<void> {
    this.indexCache.clear();
    const text = logBody.trim();
    if (!text) throw new ProjectRepositoryError("项目状态记录不能为空", "invalid_data");
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectRow>(
        "SELECT * FROM projects WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这个项目", "invalid_data");
      const now = this.now();
      const statements: SqliteStatement[] = [
        {
          sql: "UPDATE projects SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?",
          bindValues: [status, status === "completed" ? now : null, now, id],
        },
        {
          sql: "INSERT INTO project_logs(id, project_id, body, created_at) VALUES (?, ?, ?, ?)",
          bindValues: [`${id}-log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, id, text, now],
        },
      ];
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("更新项目状态失败，原状态已保留", "save_failed", error);
    }
  }

  async saveWorkspace(project: Project, milestones: Milestone[], task: ProjectTask | null, branches: Project[] = [], receipt?: SqliteCreateReceipt): Promise<Project> {
    this.indexCache.clear();
    try {
      await this.initialize();
      if (!project.title.trim() || !project.outcome.trim()) {
        throw new ProjectRepositoryError("项目名称和期望结果不能为空", "invalid_data");
      }
      const now = this.now();
      const relationship = await this.normalizeRelationship(project);
      const planningMode = normalizePlanningMode(project.planningMode);
      const savedProject: Project = {
        ...relationship,
        id: project.id || `project-${slugify(project.title)}-${Date.now()}`,
        title: project.title.trim(),
        outcome: project.outcome.trim(),
        motivation: project.motivation.trim(),
        planningMode,
        mountedDocs: project.mountedDocs === undefined ? undefined : normalizeMountedDocs(project.mountedDocs),
        completedAt: relationship.status === "completed" ? relationship.completedAt || now : null,
        createdAt: project.createdAt || now,
        updatedAt: now,
      };
      const savedMilestones = milestones.filter((milestone) => milestone.title.trim()).map((milestone, index) => ({
        ...milestone,
        id: milestone.id || `${savedProject.id}-milestone-${Date.now()}-${index}`,
        projectId: savedProject.id,
        title: milestone.title.trim(),
        definitionOfDone: milestone.definitionOfDone.trim(),
        status: planningMode === "direct" && milestone.status !== "completed" ? "superseded" as const : milestone.status,
        createdAt: milestone.createdAt || now,
        updatedAt: now,
      }));
      let taskMilestoneId = task?.milestoneId ?? null;
      if (task) {
        const matching = savedMilestones.find((milestone) => milestone.id === task.milestoneId)
          ?? (!taskMilestoneId ? savedMilestones.find((milestone) => milestone.status === "current") : null);
        if (matching) taskMilestoneId = matching.id;
        else if (taskMilestoneId && !savedMilestones.some((milestone) => milestone.id === taskMilestoneId)) {
          taskMilestoneId = savedMilestones.find((milestone) => milestone.status === "current")?.id ?? null;
        }
      }
      const savedTask = task?.title.trim() ? {
        ...task,
        id: task.id || `${savedProject.id}-task-${Date.now()}`,
        projectId: savedProject.id,
        milestoneId: planningMode === "direct" ? null : taskMilestoneId,
        direction: savedProject.category,
        title: task.title.trim(),
        definitionOfDone: task.definitionOfDone.trim(),
        steps: normalizeTaskSteps(task.steps),
        currentFocus: task.currentFocus.trim(),
        status: task.status,
        waitingFor: task.waitingFor.trim(),
        resumeAction: task.resumeAction.trim(),
        createdAt: task.createdAt || now,
        updatedAt: now,
        completedAt: task.status === "done" ? task.completedAt || now : null,
      } : null;
      if (savedProject.parentProjectId && branches.length) {
        throw new ProjectRepositoryError("支线只允许一层，不能继续创建下级支线", "invalid_data");
      }
      const savedBranches = branches.map((branch, index): Project => {
        if (branch.projectType !== "main" && (!branch.title.trim() || !branch.outcome.trim())) {
          throw new ProjectRepositoryError("支线名称和完成标准不能为空", "invalid_data");
        }
        const detached = branch.projectType === "main";
        const supportsMilestoneId = detached ? null : branch.supportsMilestoneId?.trim() || null;
        if (supportsMilestoneId && !savedMilestones.some((milestone) => milestone.id === supportsMilestoneId)) {
          throw new ProjectRepositoryError("支线关联的阶段不属于这个主项目", "invalid_data");
        }
        return {
          ...branch,
          id: branch.id || `${savedProject.id}-branch-${slugify(branch.title)}-${Date.now()}-${index}`,
          title: branch.title.trim(),
          outcome: branch.outcome.trim(),
          motivation: branch.motivation.trim(),
          projectType: detached ? "main" : branch.projectType === "experiment" ? "experiment" : "side",
          planningMode: normalizePlanningMode(branch.planningMode),
          parentProjectId: detached ? null : savedProject.id,
          supportsMilestoneId,
          category: savedProject.category,
          createdAt: branch.createdAt || now,
          updatedAt: now,
        };
      });

      const [existingMilestones, existingProjectRows] = project.id
        ? await Promise.all([
          this.database.select<{ id: string }>("SELECT id FROM project_milestones WHERE project_id = ?", [project.id]),
          this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? LIMIT 1", [project.id]),
        ])
        : [[], [] as ProjectRow[]];
      if (planningMode === "adaptive") {
        const parents = routeParents(savedMilestones);
        for (const node of savedMilestones) node.predecessorIds ??= parents.get(node.id) ?? [];
        try { validateRoute(savedMilestones); }
        catch (error) { throw new ProjectRepositoryError((error as Error).message, "invalid_data"); }
      }
      const savedMilestoneIds = new Set(savedMilestones.map((milestone) => milestone.id));
      const removedMilestones = existingMilestones.filter((milestone) => !savedMilestoneIds.has(milestone.id));
      const statements: SqliteStatement[] = [projectWriteStatement(savedProject), ...savedBranches.map((branch) => projectWriteStatement(branch))];
      for (const milestone of removedMilestones) {
        statements.push({ sql: "DELETE FROM project_milestones WHERE id = ?", bindValues: [milestone.id] });
      }
      for (const milestone of savedMilestones) {
        if (milestone.status === "current") {
          statements.push({
            sql: "UPDATE project_milestones SET status = 'planned', updated_at = ? WHERE project_id = ? AND (SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' AND status = 'current' AND id != ?",
            bindValues: [now, savedProject.id, milestone.id],
          });
        }
        statements.push(milestoneWriteStatement(milestone));
      }
      if (planningMode === "direct" && savedMilestones.length) {
        statements.push({
          sql: `UPDATE project_tasks SET milestone_id = NULL, updated_at = ?
                WHERE project_id = ? AND milestone_id IN (
                  SELECT id FROM project_milestones WHERE project_id = ? AND status = 'superseded'
                )`,
          bindValues: [now, savedProject.id, savedProject.id],
        });
      }
      if (savedTask) {
        if (savedTask.status === "next") {
          statements.push({
            sql: "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND ((SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' OR milestone_id IS ?) AND status = 'next' AND id != ?",
            bindValues: [now, savedProject.id, savedTask.milestoneId, savedTask.id],
          });
        }
        statements.push(taskWriteStatement(savedTask));
      }
      const previousProject = existingProjectRows[0];
      if (previousProject && previousProject.planning_mode !== savedProject.planningMode) {
        statements.push({
          sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, NULL, 'plan_revision', ?, ?)",
          bindValues: [
            `log-plan-mode-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            savedProject.id,
            `计划调整｜${JSON.stringify({ source: "manual", trigger: "切换项目推进方式", before: { planningMode: previousProject.planning_mode }, accepted: { planningMode: savedProject.planningMode } })}`,
            now,
          ],
        });
      }
      if (receipt) {
        await executeSqliteCreateWithReceipt(this.database, statements, { type: "project", id: savedProject.id }, receipt);
      } else {
        await executeSqliteTransaction(this.database, statements);
      }
      return savedProject;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存项目工作区失败，原内容已保留", "save_failed", error);
    }
  }

  async saveMilestone(milestone: Milestone, useDependencies = false): Promise<Milestone> {
    this.indexCache.clear();
    if (!milestone.title.trim()) {
      throw new ProjectRepositoryError("里程碑名称不能为空", "invalid_data");
    }
    try {
      await this.initialize();
      const now = this.now();
      const existing = milestone.id
        ? (await this.database.select<MilestoneRow>("SELECT * FROM project_milestones WHERE id = ? AND project_id = ? LIMIT 1", [milestone.id, milestone.projectId]))[0]
        : null;
      const project = (await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? LIMIT 1", [milestone.projectId]))[0];
      if (!project) throw new ProjectRepositoryError("没有找到里程碑所属的项目", "invalid_data");
      const planningMode = useDependencies ? "adaptive" : project.planning_mode === "direct" && !existing ? "staged" : project.planning_mode;
      const saved = {
        ...milestone,
        id: milestone.id || `${milestone.projectId}-milestone-${crypto.randomUUID()}`,
        title: milestone.title.trim(),
        definitionOfDone: milestone.definitionOfDone.trim(),
        createdAt: milestone.createdAt || now,
        updatedAt: now,
      };
      if (saved.predecessorIds === undefined && existing?.predecessor_ids) saved.predecessorIds = JSON.parse(existing.predecessor_ids);
      const siblings = (await this.database.select<MilestoneRow>("SELECT * FROM project_milestones WHERE project_id = ?", [saved.projectId])).map(rowToMilestone);
      saved.predecessorIds ??= routeParents([...siblings.filter((node) => node.id !== saved.id), saved]).get(saved.id) ?? [];
      try { validateRoute([...siblings.filter((node) => node.id !== saved.id), saved]); }
      catch (error) { throw new ProjectRepositoryError((error as Error).message, "invalid_data"); }
      if (saved.status === "current" && saved.predecessorIds?.some((id) => siblings.find((node) => node.id === id)?.status !== "completed")) {
        throw new ProjectRepositoryError("请先完成所有前置节点，或调整连接关系以并行开展。", "invalid_data");
      }
      const statements: SqliteStatement[] = [];
      if (planningMode !== project.planning_mode) {
        statements.push({ sql: "UPDATE projects SET planning_mode = ? WHERE id = ?", bindValues: [planningMode, saved.projectId] });
      }
      if (saved.status === "current") {
        statements.push({
          sql: "UPDATE project_milestones SET status = 'planned', updated_at = ? WHERE project_id = ? AND (SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' AND status = 'current' AND id != ?",
          bindValues: [now, saved.projectId, saved.id],
        });
      }
      statements.push(milestoneWriteStatement(saved));
      const reviewDate = project?.review_date || "";
      statements.push({
        sql: "UPDATE projects SET review_date = ?, updated_at = ? WHERE id = ?",
        bindValues: [reviewDate, now, saved.projectId],
      });
      statements.push({
        sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, NULL, 'plan_revision', ?, ?)",
        bindValues: [
          `log-plan-node-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          saved.projectId,
          `计划调整｜${JSON.stringify({ source: "manual", trigger: existing ? "手动调整项目节点" : "手动新增项目节点", before: existing ? rowToMilestone(existing) : null, accepted: saved })}`,
          now,
        ],
      });
      await executeSqliteTransaction(this.database, statements);
      return saved;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存里程碑失败", "save_failed", error);
    }
  }

  async completeMilestone(id: string, logBody: string, edit?: Pick<Milestone, "title" | "dueDate" | "dueDateKind">): Promise<Milestone | null> {
    this.indexCache.clear();
    const text = logBody.trim();
    if (!text) throw new ProjectRepositoryError("阶段完成记录不能为空", "invalid_data");
    try {
      await this.initialize();
      const rows = await this.database.select<MilestoneRow>(
        "SELECT * FROM project_milestones WHERE id = ? LIMIT 1",
        [id],
      );
      const current = rows[0];
      if (!current) throw new ProjectRepositoryError("没有找到这个阶段", "invalid_data");
      if (current.status === "completed") return null;
      if (edit && !edit.title.trim()) throw new ProjectRepositoryError("里程碑名称不能为空", "invalid_data");

      const milestones = await this.database.select<MilestoneRow>(
        "SELECT * FROM project_milestones WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC",
        [current.project_id],
      );
      const currentIndex = milestones.findIndex((milestone) => milestone.id === id);
      const project = (await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? LIMIT 1", [current.project_id]))[0];
      const nextCandidate = milestones.slice(currentIndex + 1).find((milestone) => milestone.status === "planned") ?? null;
      const next = project?.planning_mode === "adaptive" ? null : nextCandidate;
      const now = this.now();
      const nextReviewDate = project?.review_date || "";
      const statements: SqliteStatement[] = [
        edit
          ? milestoneWriteStatement({ ...rowToMilestone(current), title: edit.title.trim(), dueDate: edit.dueDate, dueDateKind: edit.dueDateKind, status: "completed", updatedAt: now })
          : {
            sql: "UPDATE project_milestones SET status = 'completed', updated_at = ? WHERE id = ?",
            bindValues: [now, id],
          },
      ];
      if (next) {
        statements.push({
          sql: "UPDATE project_milestones SET status = 'current', updated_at = ? WHERE id = ?",
          bindValues: [now, next.id],
        });
      }
      statements.push(
        {
          sql: "INSERT INTO project_logs(id, project_id, body, created_at) VALUES (?, ?, ?, ?)",
          bindValues: [`${current.project_id}-log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, current.project_id, text, now],
        },
        {
          sql: "UPDATE projects SET review_date = ?, updated_at = ? WHERE id = ?",
          bindValues: [nextReviewDate, now, current.project_id],
        },
      );
      await executeSqliteTransaction(this.database, statements);
      return next ? rowToMilestone({ ...next, status: "current", updated_at: now }) : null;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("完成阶段失败，原状态已保留", "save_failed", error);
    }
  }

  async removeProject(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<{ id: string }>(
        "SELECT id FROM projects WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这个项目", "invalid_data");
      const tables = await this.database.select<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type = 'table'",
      );
      const tableNames = new Set(tables.map((table) => table.name));
      const statements: SqliteStatement[] = [{
        sql: "UPDATE projects SET parent_project_id = NULL, supports_milestone_id = NULL, project_type = 'main', updated_at = ? WHERE parent_project_id = ?",
        bindValues: [this.now(), id],
      }];
      if (tableNames.has("articles")) {
        statements.push({
          sql: "UPDATE articles SET project_id = '' WHERE project_id = ?",
          bindValues: [id],
        });
      }
      if (tableNames.has("focus_sessions")) {
        statements.push({
          sql: "UPDATE focus_sessions SET project_id = NULL WHERE project_id = ?",
          bindValues: [id],
        });
      }
      if (tableNames.has("task_plans")) {
        statements.push({
          sql: `DELETE FROM task_plans WHERE task_id IN (
            SELECT id FROM project_tasks WHERE project_id = ?
          )`,
          bindValues: [id],
        });
      }
      for (const table of ["project_accumulations", "project_proposals", "project_logs", "project_tasks", "project_milestones"]) {
        statements.push({
          sql: `DELETE FROM ${table} WHERE project_id = ?`,
          bindValues: [id],
        });
      }
      statements.push({ sql: "DELETE FROM projects WHERE id = ?", bindValues: [id] });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("删除项目失败，原内容已保留", "save_failed", error);
    }
  }

  async removeMilestone(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<MilestoneRow>(
        "SELECT * FROM project_milestones WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这个阶段", "invalid_data");
      const dependents = await this.database.select<MilestoneRow>("SELECT * FROM project_milestones WHERE project_id = ?", [rows[0].project_id]);
      if (dependents.some((node) => node.predecessor_ids && JSON.parse(node.predecessor_ids).includes(id))) {
        throw new ProjectRepositoryError("此节点仍连接着后续任务，请先调整后续节点的前置关系。", "invalid_data");
      }
      await this.database.execute("DELETE FROM project_milestones WHERE id = ?", [id]);
      await this.touchProject(rows[0].project_id, this.now());
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("删除阶段失败", "save_failed", error);
    }
  }

  async saveTask(task: ProjectTask, expectedProjectUpdatedAt?: string, receipt?: SqliteCreateReceipt): Promise<ProjectTask & { projectUpdatedAt?: string }> {
    this.indexCache.clear();
    if (!task.title.trim()) {
      throw new ProjectRepositoryError("行动名称不能为空", "invalid_data");
    }
    if (task.estimatedDays !== undefined && (!Number.isInteger(task.estimatedDays) || task.estimatedDays < 0 || task.estimatedDays > 365)) {
      throw new ProjectRepositoryError("预计天数应为 1 到 365 天，或留空", "invalid_data");
    }
    try {
      await this.initialize();
      const now = this.now();
      const projectId = task.projectId?.trim() || null;
      if (!projectId && task.milestoneId) {
        throw new ProjectRepositoryError("独立行动不能关联项目阶段", "invalid_data");
      }
      const saved = {
        ...task,
        estimatedDays: task.estimatedDays || 0,
        autoSchedulePaused: Boolean(task.autoSchedulePaused),
        id: task.id || `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        milestoneId: projectId ? task.milestoneId : null,
        direction: normalizeLifeDomain(task.direction),
        title: task.title.trim(),
        definitionOfDone: task.definitionOfDone.trim(),
        steps: normalizeTaskSteps(task.steps),
        currentFocus: task.currentFocus.trim(),
        waitingFor: task.waitingFor.trim(),
        resumeAction: task.resumeAction.trim(),
        createdAt: task.createdAt || now,
        updatedAt: now,
        completedAt: task.status === "done" ? task.completedAt || now : null,
      };
      const statements: SqliteStatement[] = [];
      if (expectedProjectUpdatedAt !== undefined) statements.push({
        sql: "SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id = ? AND updated_at = ? AND status = 'active' AND is_draft = 0) THEN '{}' ELSE 'stale project action' END, '$')",
        bindValues: [saved.projectId, expectedProjectUpdatedAt],
      });
      if (saved.status === "next") {
        statements.push({
          sql: saved.projectId
            ? "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND ((SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' OR milestone_id IS ?) AND status = 'next' AND id != ?"
            : "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id IS NULL AND status = 'next' AND id != ?",
          bindValues: saved.projectId ? [now, saved.projectId, saved.milestoneId, saved.id] : [now, saved.id],
        });
      }
      statements.push(taskWriteStatement(saved));
      let projectUpdatedAt: string | undefined;
      if (saved.projectId) {
        projectUpdatedAt = expectedProjectUpdatedAt === undefined ? now : nextRevision(expectedProjectUpdatedAt, now);
        statements.push({
          sql: "UPDATE projects SET updated_at = ? WHERE id = ?",
          bindValues: [projectUpdatedAt, saved.projectId],
        });
      }
      if (receipt) {
        projectUpdatedAt = await executeSqliteCreateWithReceipt(this.database, statements, { type: "task", id: saved.id }, receipt, projectUpdatedAt);
      } else {
        await executeSqliteTransaction(this.database, statements);
      }
      return projectUpdatedAt === undefined ? saved : { ...saved, projectUpdatedAt };
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      if (expectedProjectUpdatedAt !== undefined && task.projectId) {
        const [project] = await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ?", [task.projectId]);
        if (!project || project.updated_at !== expectedProjectUpdatedAt || project.status !== "active" || project.is_draft) {
          throw new ProjectRepositoryError("项目或行动已有变化，请重新生成建议。", "invalid_data");
        }
      }
      throw new ProjectRepositoryError("保存项目行动失败", "save_failed", error);
    }
  }

  async removeTask(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectTaskRow>(
        "SELECT * FROM project_tasks WHERE id = ? AND deleted_at IS NULL LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条行动", "invalid_data");
      const tableRows = await this.database.select<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'task_plans'",
      );
      const plan = tableRows[0]
        ? (await this.database.select<TaskPlanSnapshotRow>("SELECT * FROM task_plans WHERE task_id = ? LIMIT 1", [id]))[0]
        : undefined;
      const now = this.now();
      const statements: SqliteStatement[] = [{
        sql: "UPDATE project_tasks SET deleted_at = ?, deleted_plan_json = ?, updated_at = ? WHERE id = ?",
        bindValues: [now, plan ? JSON.stringify(plan) : "", now, id],
      }];
      if (tableRows[0]) statements.push({ sql: "DELETE FROM task_plans WHERE task_id = ?", bindValues: [id] });
      if (rows[0].project_id) statements.push({ sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, rows[0].project_id] });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("删除行动失败，原内容已保留", "save_failed", error);
    }
  }

  async restoreTask(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectTaskRow>(
        "SELECT * FROM project_tasks WHERE id = ? AND deleted_at IS NOT NULL LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到可恢复的行动", "invalid_data");
      const now = this.now();
      const statements: SqliteStatement[] = [{
        sql: "UPDATE project_tasks SET deleted_at = NULL, deleted_plan_json = '', updated_at = ? WHERE id = ?",
        bindValues: [now, id],
      }];
      const plan = parseTaskPlanSnapshot(rows[0].deleted_plan_json);
      const planColumns = plan ? await this.database.select<{ name: string }>("PRAGMA table_info(task_plans)") : [];
      const planHasSource = planColumns.some((column) => column.name === "source");
      if (plan && planHasSource) statements.push({
        sql: `INSERT INTO task_plans(task_id, planned_date, source, priority, estimate_minutes, sort_order, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(task_id) DO UPDATE SET planned_date = excluded.planned_date, source = excluded.source, priority = excluded.priority,
                estimate_minutes = excluded.estimate_minutes, sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
        bindValues: [plan.task_id, plan.planned_date, plan.source || "manual", plan.priority, plan.estimate_minutes, plan.sort_order, now],
      });
      else if (plan) statements.push({
        sql: `INSERT INTO task_plans(task_id, planned_date, priority, estimate_minutes, sort_order, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(task_id) DO UPDATE SET planned_date = excluded.planned_date, priority = excluded.priority,
                estimate_minutes = excluded.estimate_minutes, sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
        bindValues: [plan.task_id, plan.planned_date, plan.priority, plan.estimate_minutes, plan.sort_order, now],
      });
      if (plan && planColumns.some((column) => column.name === "skip_auto_date")) statements.push({
        sql: "UPDATE task_plans SET skip_auto_date = ? WHERE task_id = ?",
        bindValues: [plan.skip_auto_date || "", plan.task_id],
      });
      if (rows[0].project_id) statements.push({ sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, rows[0].project_id] });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("恢复行动失败", "save_failed", error);
    }
  }

  async updateTaskStatus(id: string, status: ProjectTaskStatus): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectTaskRow>(
        "SELECT * FROM project_tasks WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条行动", "invalid_data");
      const now = this.now();
      const statements: SqliteStatement[] = [];
      if (status === "next") {
        statements.push({
          sql: rows[0].project_id
            ? "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND ((SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' OR milestone_id IS ?) AND status = 'next' AND id != ?"
            : "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id IS NULL AND status = 'next' AND id != ?",
          bindValues: rows[0].project_id ? [now, rows[0].project_id, rows[0].milestone_id, id] : [now, id],
        });
      }
      statements.push({
        sql: `UPDATE project_tasks
              SET status = ?, updated_at = ?, completed_at = ?
              WHERE id = ?`,
        bindValues: [status, now, status === "done" ? now : null, id],
      });
      if (rows[0].project_id) statements.push({
        sql: "UPDATE projects SET updated_at = ? WHERE id = ?",
        bindValues: [now, rows[0].project_id],
      });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("更新行动状态失败", "save_failed", error);
    }
  }

  async completeTask(id: string, logBody: string): Promise<void> {
    this.indexCache.clear();
    const text = logBody.trim();
    if (!text) throw new ProjectRepositoryError("完成记录不能为空", "invalid_data");
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectTaskRow>(
        "SELECT * FROM project_tasks WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条行动", "invalid_data");
      const now = this.now();
      const statements: SqliteStatement[] = [
        {
          sql: `UPDATE project_tasks SET status = 'done', updated_at = ?, completed_at = ? WHERE id = ?`,
          bindValues: [now, now, id],
        },
        {
          sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, ?, 'task_completed', ?, ?)",
          bindValues: [`log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, rows[0].project_id, id, text, now],
        },
      ];
      if (rows[0].project_id) statements.push({
          sql: "UPDATE projects SET updated_at = ? WHERE id = ?",
          bindValues: [now, rows[0].project_id],
        });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("完成行动失败，原状态已保留", "save_failed", error);
    }
  }

  async recordTaskProgress(id: string, result: string, nextFocus: string): Promise<void> {
    this.indexCache.clear();
    const progress = result.trim();
    const focus = nextFocus.trim();
    if (!progress || !focus) {
      throw new ProjectRepositoryError("请填写今天完成的进展和下次继续的起点", "invalid_data");
    }
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectTaskRow>(
        "SELECT * FROM project_tasks WHERE id = ? AND deleted_at IS NULL LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条行动", "invalid_data");
      if (rows[0].status === "done") throw new ProjectRepositoryError("已完成的行动无需记录今日续作", "invalid_data");
      const now = this.now();
      const body = `行动推进｜${JSON.stringify({
        taskId: id,
        title: rows[0].title,
        result: progress,
        nextFocus: focus,
      })}`;
      const statements: SqliteStatement[] = [
        {
          sql: "UPDATE project_tasks SET current_focus = ?, resume_action = ?, updated_at = ? WHERE id = ?",
          bindValues: [focus, focus, now, id],
        },
        {
          sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, ?, 'task_progress', ?, ?)",
          bindValues: [`log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, rows[0].project_id, id, body, now],
        },
      ];
      if (rows[0].project_id) statements.push({
          sql: "UPDATE projects SET updated_at = ? WHERE id = ?",
          bindValues: [now, rows[0].project_id],
        });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存今日进展失败，行动内容已保留", "save_failed", error);
    }
  }

  async saveProposal(proposal: ProjectProposal): Promise<ProjectProposal> {
    this.indexCache.clear();
    if (!proposal.title.trim()) {
      throw new ProjectRepositoryError("想法名称不能为空", "invalid_data");
    }
    try {
      await this.initialize();
      const now = this.now();
      const saved: ProjectProposal = {
        ...proposal,
        id: proposal.id || `${proposal.projectId}-proposal-${Date.now()}`,
        title: proposal.title.trim(),
        problem: proposal.problem.trim(),
        expectedValue: proposal.expectedValue.trim(),
        cost: proposal.cost.trim(),
        reviewNote: proposal.reviewNote.trim(),
        createdAt: proposal.createdAt || now,
        updatedAt: now,
      };
      await this.writeProposal(saved, false);
      await this.touchProject(saved.projectId, now);
      return saved;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存项目想法失败", "save_failed", error);
    }
  }

  async updateProposalStatus(id: string, status: ProposalStatus, reviewNote: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectProposalRow>(
        "SELECT * FROM project_proposals WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条想法", "invalid_data");
      const now = this.now();
      await this.database.execute(
        "UPDATE project_proposals SET status = ?, review_note = ?, updated_at = ? WHERE id = ?",
        [status, reviewNote.trim(), now, id],
      );
      await this.touchProject(rows[0].project_id, now);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("更新想法评审状态失败", "save_failed", error);
    }
  }

  async removeProposal(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectProposalRow>(
        "SELECT * FROM project_proposals WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条想法", "invalid_data");
      const now = this.now();
      await executeSqliteTransaction(this.database, [
        { sql: "DELETE FROM project_proposals WHERE id = ?", bindValues: [id] },
        { sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, rows[0].project_id] },
      ]);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("删除项目想法失败", "save_failed", error);
    }
  }

  async archiveWorkerReport(projectId: string, jobId: string, title: string, body: string, links: string[], action: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(jobId) || !title.trim() || !body.trim()) {
      throw new ProjectRepositoryError("缺少可归档的委托成果。", "invalid_data");
    }
    await this.initialize();
    const accumulationId = "asaba-worker-" + jobId;
    const [existing] = await this.database.select<{ project_id: string }>("SELECT project_id FROM project_accumulations WHERE id = ?", [accumulationId]);
    if (existing) {
      if (existing.project_id === projectId) return;
      throw new ProjectRepositoryError("这份成果已经归档到其他项目。", "invalid_data");
    }
    const [project] = await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? AND is_draft = 0 AND status != 'completed'", [projectId]);
    if (!project) throw new ProjectRepositoryError("项目已归档或删除，请选择其他项目。", "invalid_data");
    const now = this.now();
    const statements: SqliteStatement[] = [
      { sql: "SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id = ? AND is_draft = 0 AND status != 'completed') THEN '{}' ELSE 'project unavailable' END, '$')", bindValues: [projectId] },
      { sql: "INSERT INTO project_accumulations(id, project_id, milestone_id, kind, title, completed_work, takeaway, reference, created_at, updated_at) VALUES (?, ?, NULL, 'other', ?, ?, '', ?, ?, ?)",
        bindValues: [accumulationId, projectId, title, body, links.join("\n"), now, now] },
    ];
    if (action.trim()) statements.push(taskWriteStatement({
      id: "task-" + accumulationId, projectId, milestoneId: null, direction: normalizeLifeDomain(project.category),
      title: action.trim(), actionType: "organize", definitionOfDone: "", steps: [], currentFocus: "",
      details: "来源：" + title, benefit: "", dueDate: "", status: "later", waitingFor: "", resumeAction: "",
      context: "anywhere", sortOrder: 1000, createdAt: now, updatedAt: now, completedAt: null,
    }));
    statements.push({ sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, projectId] });
    try {
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      const [saved] = await this.database.select<{ project_id: string }>("SELECT project_id FROM project_accumulations WHERE id = ?", [accumulationId]);
      if (saved?.project_id === projectId) return;
      if (saved) throw new ProjectRepositoryError("这份成果已经归档到其他项目。", "invalid_data");
      throw error;
    } finally {
      this.indexCache.clear();
    }
  }

  async careerSnapshot(projectId: string): Promise<string | null> {
    await this.initialize();
    const [row] = await this.database.select<{ stamp: string }>(careerSnapshotSql, [projectId]);
    return row?.stamp ?? null;
  }

  async adoptCareerRoute(input: CareerWrite): Promise<string> {
    const { jobId, title, outcome, action, stages, body, links, snapshot } = input;
    const invalid = (message: string) => new ProjectRepositoryError(message, "invalid_data");
    if (!/^[0-9a-f-]{36}$/i.test(jobId) || !title.trim() || title.length > 100 || !outcome.trim() ||
        outcome.length > 320 || action.length > 200 || stages.length > 4 ||
        stages.some(stage => !stage.title.trim() || stage.title.length > 100 || !stage.done.trim() || stage.done.length > 320)) {
      throw invalid("请核对项目目标、阶段完成标准和行动。");
    }
    await this.initialize();
    const projectId = input.projectId ?? "project-asaba-career-" + jobId;
    const id = "asaba-worker-" + jobId;
    const existing = async () => (await this.database.select<{ project_id: string }>(
      "SELECT project_id FROM project_accumulations WHERE id = ?", [id],
    ))[0]?.project_id;
    const alreadySaved = await existing();
    if (alreadySaved) {
      if (alreadySaved === projectId) return projectId;
      throw invalid("这份路线已经保存到另一项目。");
    }

    const now = this.now();
    const statements: SqliteStatement[] = [];
    let direction: ProjectCategory = "career";
    let stageOffset = 0;
    let useStages = stages.length > 0;
    if (input.projectId) {
      const [row] = await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? AND status = 'active' AND is_draft = 0", [projectId]);
      if (!row || !snapshot || await this.careerSnapshot(projectId) !== snapshot) {
        throw invalid("项目有变化。请核对项目现状后再保存。");
      }
      direction = normalizeLifeDomain(row.category);
      useStages = useStages && row.planning_mode !== "direct";
      const [max] = await this.database.select<{ max_order: number }>(
        "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM project_milestones WHERE project_id = ?", [projectId]);
      stageOffset = max.max_order;
      statements.push({
        sql: `SELECT json_extract(CASE WHEN (${careerSnapshotSql}) = ?2 THEN '{}' ELSE 'project changed' END, '$')`,
        bindValues: [projectId, snapshot],
      });
    } else {
      statements.push(projectWriteStatement({
        id: projectId, title: title.trim(), outcome: outcome.trim(), motivation: "", projectType: "main",
        planningMode: useStages ? "staged" : "direct", parentProjectId: null, supportsMilestoneId: null,
        status: "active", category: direction, sortOrder: 100, isDraft: false, sourceNote: "浅羽求职规划",
        targetDate: "", reviewDate: "", completedAt: null, createdAt: now, updatedAt: now,
      }));
    }
    statements.push({
      sql: "INSERT INTO project_accumulations(id, project_id, milestone_id, kind, title, completed_work, takeaway, reference, created_at, updated_at) VALUES (?, ?, NULL, 'other', ?, ?, '', ?, ?, ?)",
      bindValues: [id, projectId, title.trim(), body, links.join("\n"), now, now],
    });
    const stageId = (index: number) => "stage-" + id + "-" + index;
    if (useStages) stages.forEach((stage, index) => statements.push(milestoneWriteStatement({
      id: stageId(index), projectId, title: stage.title.trim(), definitionOfDone: stage.done.trim(),
      status: !input.projectId && index === 0 ? "current" : "planned", dueDate: "", dueDateKind: null,
      predecessorIds: index ? [stageId(index - 1)] : [], sortOrder: stageOffset + (index + 1) * 10,
      createdAt: now, updatedAt: now,
    })));
    if (action.trim()) statements.push(taskWriteStatement({
      id: "task-" + id, projectId, milestoneId: !input.projectId && useStages ? stageId(0) : null,
      direction, title: action.trim(), actionType: "organize", definitionOfDone: "", steps: [], currentFocus: "",
      details: "来源 · 浅羽求职规划", benefit: "", dueDate: "", status: input.projectId ? "later" : "next",
      waitingFor: "", resumeAction: "", context: "anywhere", sortOrder: 1000, createdAt: now, updatedAt: now, completedAt: null,
    }));
    statements.push({ sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, projectId] });
    try {
      await executeSqliteTransaction(this.database, statements);
      return projectId;
    } catch (error) {
      const saved = await existing();
      if (saved === projectId) return projectId;
      if (saved) throw invalid("这份路线已经保存到另一项目。");
      if (input.projectId && await this.careerSnapshot(projectId) !== snapshot) throw invalid("保存前项目发生了变化。请重新核对。");
      throw error;
    } finally {
      this.indexCache.clear();
    }
  }

  async saveAccumulation(accumulation: ProjectAccumulation): Promise<ProjectAccumulation> {
    this.indexCache.clear();
    if (!accumulation.title.trim() && !accumulation.content.trim()) {
      throw new ProjectRepositoryError("写下一点内容后再保存积累", "invalid_data");
    }
    try {
      await this.initialize();
      const project = await this.database.select<{ id: string }>("SELECT id FROM projects WHERE id = ? LIMIT 1", [accumulation.projectId]);
      if (!project[0]) throw new ProjectRepositoryError("没有找到这条积累所属的项目", "invalid_data");
      const milestoneId = accumulation.milestoneId?.trim() || null;
      if (milestoneId) {
        const milestone = await this.database.select<{ id: string }>(
          "SELECT id FROM project_milestones WHERE id = ? AND project_id = ? LIMIT 1",
          [milestoneId, accumulation.projectId],
        );
        if (!milestone[0]) throw new ProjectRepositoryError("积累关联的检查点不属于当前项目", "invalid_data");
      }
      const now = this.now();
      const saved: ProjectAccumulation = {
        ...accumulation,
        id: accumulation.id || `${accumulation.projectId}-accumulation-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        milestoneId,
        title: accumulation.title.trim(),
        content: accumulation.content.trim(),
        reference: accumulation.reference.trim(),
        createdAt: accumulation.createdAt || now,
        updatedAt: now,
      };
      await this.writeAccumulation(saved, false);
      await this.touchProject(saved.projectId, now);
      return saved;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存项目积累失败", "save_failed", error);
    }
  }

  async removeAccumulation(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const rows = await this.database.select<ProjectAccumulationRow>(
        "SELECT * FROM project_accumulations WHERE id = ? LIMIT 1",
        [id],
      );
      if (!rows[0]) throw new ProjectRepositoryError("没有找到这条积累", "invalid_data");
      const now = this.now();
      await executeSqliteTransaction(this.database, [
        { sql: "DELETE FROM project_accumulations WHERE id = ?", bindValues: [id] },
        { sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, rows[0].project_id] },
      ]);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("删除项目积累失败", "save_failed", error);
    }
  }

  async applyProjectAdjustment(draft: ProjectAdjustmentDraft): Promise<void> {
    this.indexCache.clear();
    const trigger = draft.trigger.trim();
    if (!trigger) throw new ProjectRepositoryError("请先说明这次计划变化的事实", "invalid_data");
    try {
      await this.initialize();
      const [projectRows, milestoneRows, taskRows] = await Promise.all([
        this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? LIMIT 1", [draft.projectId]),
        this.database.select<MilestoneRow>("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY sort_order ASC", [draft.projectId]),
        this.database.select<ProjectTaskRow>("SELECT * FROM project_tasks WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC", [draft.projectId]),
      ]);
      const projectRow = projectRows[0];
      if (!projectRow || projectRow.status !== "active" || projectRow.is_draft) throw new ProjectRepositoryError("项目已不可调整", "invalid_data");
      const staleMessage = "项目已发生变化，请重新生成调整草案。";
      if (draft.expectedUpdatedAt && draft.expectedUpdatedAt !== projectRow.updated_at) throw new ProjectRepositoryError(staleMessage, "invalid_data");
      const milestoneById = new Map(milestoneRows.map((row) => [row.id, row]));
      const taskById = new Map(taskRows.map((row) => [row.id, row]));
      const selectedMilestoneChanges = draft.proposal.milestoneChanges.filter((change) => change.selected);
      const selectedTaskChanges = draft.proposal.taskChanges.filter((change) => change.selected);
      const selectedNewTasks = draft.proposal.newTasks.filter((item) => item.selected);
      for (const change of selectedMilestoneChanges) {
        const milestone = milestoneById.get(change.id);
        if (!milestone || (milestone.status !== "current" && milestone.status !== "planned")) throw new ProjectRepositoryError("调整草案包含不可调整的里程碑", "invalid_data");
      }
      for (const change of selectedTaskChanges) {
        const task = taskById.get(change.id);
        if (!task || task.status === "done" || task.status === "cancelled") throw new ProjectRepositoryError("调整草案包含不可调整的行动", "invalid_data");
      }

      const now = this.now();
      const statements: SqliteStatement[] = [];
      const projectPatch = draft.proposal.projectPatch;
      const targetDate = projectPatch.targetDate === null ? projectRow.target_date : normalizeAiDate(projectPatch.targetDate);
      const outcome = projectPatch.outcome === null ? projectRow.outcome : projectPatch.outcome.trim();
      const selectedNewMilestones = draft.proposal.newMilestones.filter((item) => item.selected);
      const clientMilestoneIds = new Map<string, string>();
      selectedNewMilestones.forEach((item, index) => {
        clientMilestoneIds.set(item.clientId, `${draft.projectId}-milestone-ai-${Date.now()}-${index}`);
      });
      const reviewDate = projectPatch.reviewDate === null ? projectRow.review_date : normalizeAiDate(projectPatch.reviewDate);
      statements.push({
        sql: "UPDATE projects SET outcome = ?, target_date = ?, target_date_kind = ?, review_date = ?, updated_at = ? WHERE id = ?",
        bindValues: [outcome || projectRow.outcome, targetDate, targetDate === projectRow.target_date ? projectRow.target_date_kind ?? null : targetDate ? "target" : null, reviewDate, now, draft.projectId],
      });

      for (const change of selectedMilestoneChanges) {
        const current = milestoneById.get(change.id)!;
        const status = change.action === "complete" ? "completed"
          : change.action === "supersede" || change.action === "replace" ? "superseded"
          : current.status;
        statements.push({
          sql: "UPDATE project_milestones SET title = ?, definition_of_done = ?, due_date = ?, due_date_kind = ?, status = ?, updated_at = ? WHERE id = ? AND project_id = ?",
          bindValues: [
            change.title === null ? current.title : change.title.trim() || current.title,
            change.definitionOfDone === null ? current.definition_of_done : change.definitionOfDone.trim(),
            change.dueDate === null ? current.due_date : normalizeAiDate(change.dueDate),
            (change.dueDate === null || normalizeAiDate(change.dueDate) === current.due_date) ? current.due_date_kind ?? null : normalizeAiDate(change.dueDate) ? "target" : null,
            status,
            now,
            change.id,
            draft.projectId,
          ],
        });
        if (status === "superseded") statements.push({
          sql: "UPDATE project_tasks SET milestone_id = NULL, updated_at = ? WHERE project_id = ? AND milestone_id = ? AND status NOT IN ('done', 'cancelled')",
          bindValues: [now, draft.projectId, change.id],
        });
      }

      for (const [index, item] of selectedNewMilestones.entries()) {
        const id = clientMilestoneIds.get(item.clientId)!;
        if (item.status === "current") statements.push({
          sql: "UPDATE project_milestones SET status = 'planned', updated_at = ? WHERE project_id = ? AND (SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' AND status = 'current'",
          bindValues: [now, draft.projectId],
        });
        statements.push(milestoneWriteStatement({
          id,
          projectId: draft.projectId,
          title: item.title.trim(),
          definitionOfDone: item.definitionOfDone.trim(),
          status: item.status,
          dueDate: normalizeAiDate(item.dueDate),
          dueDateKind: "target",
          sortOrder: milestoneRows.length * 10 + (index + 1) * 10,
          createdAt: now,
          updatedAt: now,
        }));
      }

      const requestedNextTaskId = selectedNewTasks.length
        ? null
        : selectedTaskChanges.find((change) => change.status === "next" && !["complete", "cancel", "replace"].includes(change.action))?.id ?? null;
      if (requestedNextTaskId) statements.push({
        sql: "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND ((SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' OR milestone_id IS ?) AND status = 'next' AND id != ?",
        bindValues: [now, draft.projectId, taskById.get(requestedNextTaskId)!.milestone_id, requestedNextTaskId],
      });
      for (const change of selectedTaskChanges) {
        const current = rowToTask(taskById.get(change.id)!);
        const status = change.action === "complete" ? "done"
          : change.action === "cancel" || change.action === "replace" ? "cancelled"
          : change.status && change.status !== "done" && change.status !== "cancelled"
            ? change.status === "next" && change.id !== requestedNextTaskId ? "later" : change.status
            : "later";
        statements.push(taskWriteStatement({
          ...current,
          title: change.title === null ? current.title : change.title.trim() || current.title,
          currentFocus: change.currentFocus === null ? current.currentFocus : change.currentFocus.trim(),
          definitionOfDone: change.definitionOfDone === null ? current.definitionOfDone : change.definitionOfDone.trim(),
          dueDate: change.dueDate === null ? current.dueDate : normalizeAiDate(change.dueDate),
          dueDateKind: (change.dueDate === null || normalizeAiDate(change.dueDate) === current.dueDate) ? current.dueDateKind : "target",
          status,
          completedAt: status === "done" ? now : null,
          updatedAt: now,
        }));
      }

      if (selectedNewTasks.length) statements.push({
        sql: "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND (SELECT planning_mode FROM projects WHERE id = project_id) != 'adaptive' AND status = 'next'",
        bindValues: [now, draft.projectId],
      });
      selectedNewTasks.forEach((item, index) => {
        const milestoneId = item.milestoneId
          ? clientMilestoneIds.get(item.milestoneId) || (milestoneById.has(item.milestoneId) ? item.milestoneId : null)
          : null;
        if (index === 0) statements.push({
          sql: "UPDATE project_tasks SET status = 'later', updated_at = ? WHERE project_id = ? AND milestone_id IS ? AND status = 'next'",
          bindValues: [now, draft.projectId, milestoneId],
        });
        statements.push(taskWriteStatement({
          id: `${draft.projectId}-task-ai-${Date.now()}-${index}`,
          projectId: draft.projectId,
          milestoneId,
          direction: normalizeLifeDomain(projectRow.category),
          title: item.title.trim(),
          actionType: "organize",
          definitionOfDone: item.definitionOfDone.trim(),
          steps: [],
          currentFocus: item.currentFocus.trim(),
          details: item.details.trim(),
          benefit: "",
          dueDate: normalizeAiDate(item.dueDate),
          dueDateKind: "target",
          status: index === 0 ? "next" : "later",
          waitingFor: "",
          resumeAction: "",
          context: "anywhere",
          sortOrder: taskRows.length * 10 + (index + 1) * 10,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
        }));
      });

      const { runbook: _runbook, ...previousProject } = rowToProject(projectRow);
      const revision = {
        source: "deepseek_api",
        trigger,
        model: draft.model,
        tokenUsage: draft.tokenUsage,
        before: {
          project: previousProject,
          milestones: selectedMilestoneChanges.map((change) => rowToMilestone(milestoneById.get(change.id)!)),
          tasks: selectedTaskChanges.map((change) => rowToTask(taskById.get(change.id)!)),
        },
        accepted: {
          projectPatch,
          milestoneChanges: selectedMilestoneChanges,
          newMilestones: selectedNewMilestones,
          taskChanges: selectedTaskChanges,
          newTasks: selectedNewTasks,
        },
      };
      statements.push({
        sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, NULL, 'plan_revision', ?, ?)",
        bindValues: [`log-plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, draft.projectId, `计划调整｜${JSON.stringify(revision)}`, now],
      });
      if (draft.expectedUpdatedAt) statements.unshift({
        sql: "SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id = ? AND updated_at = ? AND status = 'active' AND is_draft = 0) THEN '{}' ELSE 'stale project adjustment' END, '$')",
        bindValues: [draft.projectId, draft.expectedUpdatedAt],
      });
      try {
        await executeSqliteTransaction(this.database, statements);
      } catch (error) {
        if (draft.expectedUpdatedAt) {
          const [current] = await this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ?", [draft.projectId]);
          if (!current || current.status !== "active" || current.is_draft || current.updated_at !== draft.expectedUpdatedAt) {
            throw new ProjectRepositoryError(staleMessage, "invalid_data");
          }
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("应用计划调整失败，原项目已完整保留", "save_failed", error);
    }
  }

  async addLog(projectId: string | null, body: string, taskId: string | null = null, kind: ProjectLogKind = "general"): Promise<ProjectLog> {
    this.indexCache.clear();
    const text = body.trim();
    if (!text) throw new ProjectRepositoryError("推进记录不能为空", "invalid_data");
    try {
      await this.initialize();
      const now = this.now();
      const log: ProjectLog = {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        taskId,
        kind,
        body: text,
        createdAt: now,
      };
      await this.database.execute(
        "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [log.id, log.projectId, log.taskId, log.kind, log.body, log.createdAt],
      );
      if (projectId) await this.touchProject(projectId, now);
      return log;
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("保存推进记录失败", "save_failed", error);
    }
  }

  async confirmProject(id: string): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const now = this.now();
      await this.database.execute(
        "UPDATE projects SET is_draft = 0, updated_at = ? WHERE id = ?",
        [now, id],
      );
    } catch (error) {
      throw new ProjectRepositoryError("确认项目失败", "save_failed", error);
    }
  }

  private async listLogs(projectId: string) {
    const rows = await this.database.select<ProjectLogRow>(
      "SELECT * FROM project_logs WHERE project_id = ? ORDER BY created_at DESC, id DESC",
      [projectId],
    );
    return rows.map(rowToLog);
  }

  private async listProposals(projectId: string) {
    const rows = await this.database.select<ProjectProposalRow>(
      `SELECT * FROM project_proposals WHERE project_id = ?
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'experiment' THEN 1 WHEN 'accepted' THEN 2 WHEN 'deferred' THEN 3 ELSE 4 END,
       updated_at DESC`,
      [projectId],
    );
    return rows.map(rowToProposal);
  }

  async applyProjectRoute(draft: ProjectRouteDraft): Promise<void> {
    this.indexCache.clear();
    try {
      await this.initialize();
      const [projectRows, milestoneRows, taskRows] = await Promise.all([
        this.database.select<ProjectRow>("SELECT * FROM projects WHERE id = ? LIMIT 1", [draft.projectId]),
        this.database.select<MilestoneRow>("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY sort_order ASC", [draft.projectId]),
        this.database.select<ProjectTaskRow>("SELECT * FROM project_tasks WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC", [draft.projectId]),
      ]);
      const projectRow = projectRows[0];
      if (!projectRow) throw new ProjectRepositoryError("没有找到要规划主线的项目", "invalid_data");
      const project = rowToProject(projectRow);
      const existingMilestones = milestoneRows.map(rowToMilestone);
      const now = this.now();
      let prepared;
      try {
        prepared = prepareProjectRoute(
          project,
          existingMilestones,
          draft.proposal,
          now,
          (_ref, index) => `${draft.projectId}-milestone-route-${Date.now()}-${index}`,
        );
      } catch (error) {
        throw new ProjectRepositoryError((error as Error).message, "invalid_data", error);
      }

      const statements: SqliteStatement[] = [];
      for (const id of prepared.supersededIds) {
        statements.push({
          sql: "UPDATE project_milestones SET status = 'superseded', updated_at = ? WHERE id = ? AND project_id = ? AND status IN ('current', 'planned')",
          bindValues: [now, id, draft.projectId],
        });
        statements.push({
          sql: "UPDATE project_tasks SET milestone_id = NULL, updated_at = ? WHERE project_id = ? AND milestone_id = ? AND status NOT IN ('done', 'cancelled')",
          bindValues: [now, draft.projectId, id],
        });
      }
      prepared.milestones.forEach((milestone) => statements.push(milestoneWriteStatement(milestone)));
      statements.push({ sql: "UPDATE projects SET updated_at = ? WHERE id = ?", bindValues: [now, draft.projectId] });
      const affectedTaskIds = taskRows
        .filter((task) => task.milestone_id && prepared.supersededIds.includes(task.milestone_id) && !["done", "cancelled"].includes(task.status))
        .map((task) => task.id);
      const revision = {
        source: "deepseek_api_route",
        trigger: [draft.currentSituation.trim(), draft.requirements.trim()].filter(Boolean).join("｜") || "用户请求 AI 推荐主线",
        model: draft.model,
        tokenUsage: draft.tokenUsage,
        before: { milestones: existingMilestones.filter((item) => item.status !== "superseded") },
        accepted: draft.proposal,
        detachedTaskIds: affectedTaskIds,
      };
      statements.push({
        sql: "INSERT INTO project_logs(id, project_id, task_id, kind, body, created_at) VALUES (?, ?, NULL, 'plan_revision', ?, ?)",
        bindValues: [`log-route-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, draft.projectId, `主线规划｜${JSON.stringify(revision)}`, now],
      });
      await executeSqliteTransaction(this.database, statements);
    } catch (error) {
      if (error instanceof ProjectRepositoryError) throw error;
      throw new ProjectRepositoryError("应用主线草案失败，原项目已完整保留", "save_failed", error);
    }
  }

  private async listAccumulations(projectId: string) {
    const rows = await this.database.select<ProjectAccumulationRow>(
      "SELECT * FROM project_accumulations WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC",
      [projectId],
    );
    return rows.map(rowToAccumulation);
  }

  private async touchProject(projectId: string, updatedAt: string) {
    await this.database.execute(
      "UPDATE projects SET updated_at = ? WHERE id = ?",
      [updatedAt, projectId],
    );
  }

  private async normalizeRelationship(project: Project): Promise<Project> {
    const parentProjectId = project.parentProjectId?.trim() || null;
    if (!parentProjectId) {
      return {
        ...project,
        projectType: "main",
        parentProjectId: null,
        supportsMilestoneId: null,
      };
    }
    if (project.id && parentProjectId === project.id) {
      throw new ProjectRepositoryError("项目不能成为自己的支线", "invalid_data");
    }
    const parents = await this.database.select<{ parent_project_id: string | null }>(
      "SELECT parent_project_id FROM projects WHERE id = ? LIMIT 1",
      [parentProjectId],
    );
    if (!parents[0]) throw new ProjectRepositoryError("没有找到支线所属的主项目", "invalid_data");
    if (parents[0].parent_project_id) {
      throw new ProjectRepositoryError("支线只允许一层，不能继续创建下级支线", "invalid_data");
    }
    if (project.id && (await this.database.select("SELECT id FROM projects WHERE parent_project_id = ? LIMIT 1", [project.id])).length) {
      throw new ProjectRepositoryError("已有子项目的项目不能再设置上级", "invalid_data");
    }
    const supportsMilestoneId = project.supportsMilestoneId?.trim() || null;
    if (supportsMilestoneId) {
      const milestones = await this.database.select<{ id: string }>(
        "SELECT id FROM project_milestones WHERE id = ? AND project_id = ? LIMIT 1",
        [supportsMilestoneId, parentProjectId],
      );
      if (!milestones[0]) {
        throw new ProjectRepositoryError("支线关联的阶段不属于这个主项目", "invalid_data");
      }
    }
    return {
      ...project,
      projectType: project.projectType === "experiment" ? "experiment" : "side",
      parentProjectId,
      supportsMilestoneId,
    };
  }

  private async writeProject(project: Project, seed: boolean) {
    const statement = projectWriteStatement(project, seed);
    await this.database.execute(statement.sql, statement.bindValues);
  }

  private async writeMilestone(milestone: Milestone, seed: boolean) {
    await this.database.execute(
      `INSERT INTO project_milestones(
        id, project_id, title, definition_of_done, status, due_date, due_date_kind, sort_order, created_at, updated_at, predecessor_ids
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO ${seed ? "NOTHING" : `UPDATE SET
        title = excluded.title,
        definition_of_done = excluded.definition_of_done,
        status = excluded.status,
        due_date = excluded.due_date, due_date_kind = excluded.due_date_kind,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at`}`,
      [
        milestone.id,
        milestone.projectId,
        milestone.title,
        milestone.definitionOfDone,
        milestone.status,
        milestone.dueDate, projectDateKind(milestone.dueDate, milestone.dueDateKind),
        milestone.sortOrder,
        milestone.createdAt,
        milestone.updatedAt,
        milestone.predecessorIds === undefined ? null : JSON.stringify(milestone.predecessorIds),
      ],
    );
  }

  private async writeTask(task: ProjectTask, seed: boolean) {
    await this.database.execute(
      `INSERT INTO project_tasks(
        id, project_id, milestone_id, direction, title, action_type, definition_of_done, steps_json, current_focus, details, benefit, due_date, due_date_kind,
        status, waiting_for, resume_action, context, sort_order, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO ${seed ? "NOTHING" : `UPDATE SET
        project_id = excluded.project_id,
        milestone_id = excluded.milestone_id,
        direction = excluded.direction,
        title = excluded.title,
        action_type = excluded.action_type,
        definition_of_done = excluded.definition_of_done,
        steps_json = excluded.steps_json,
        current_focus = excluded.current_focus,
        details = excluded.details,
        benefit = excluded.benefit,
        due_date = excluded.due_date, due_date_kind = excluded.due_date_kind,
        status = excluded.status,
        waiting_for = excluded.waiting_for,
        resume_action = excluded.resume_action,
        context = excluded.context,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at,
        completed_at = excluded.completed_at`}`,
      [
        task.id,
        task.projectId,
        task.milestoneId,
        task.direction,
        task.title,
        task.actionType,
        task.definitionOfDone,
        JSON.stringify(normalizeTaskSteps(task.steps)),
        task.currentFocus,
        task.details,
        task.benefit,
        task.dueDate, projectDateKind(task.dueDate, task.dueDateKind),
        task.status,
        task.waitingFor,
        task.resumeAction,
        task.context,
        task.sortOrder,
        task.createdAt,
        task.updatedAt,
        task.completedAt,
      ],
    );
  }

  private async writeProposal(proposal: ProjectProposal, seed: boolean) {
    await this.database.execute(
      `INSERT INTO project_proposals(
        id, project_id, title, problem, expected_value, cost, status, review_note, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO ${seed ? "NOTHING" : `UPDATE SET
        title = excluded.title,
        problem = excluded.problem,
        expected_value = excluded.expected_value,
        cost = excluded.cost,
        status = excluded.status,
        review_note = excluded.review_note,
        updated_at = excluded.updated_at`}`,
      [
        proposal.id,
        proposal.projectId,
        proposal.title,
        proposal.problem,
        proposal.expectedValue,
        proposal.cost,
        proposal.status,
        proposal.reviewNote,
        proposal.createdAt,
        proposal.updatedAt,
      ],
    );
  }

  private async writeAccumulation(accumulation: ProjectAccumulation, seed: boolean) {
    await this.database.execute(
      `INSERT INTO project_accumulations(
        id, project_id, milestone_id, kind, title, completed_work, takeaway, reference, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO ${seed ? "NOTHING" : `UPDATE SET
        milestone_id = excluded.milestone_id,
        kind = excluded.kind,
        title = excluded.title,
        completed_work = excluded.completed_work,
        takeaway = excluded.takeaway,
        reference = excluded.reference,
        updated_at = excluded.updated_at`}`,
      [
        accumulation.id,
        accumulation.projectId,
        accumulation.milestoneId,
        accumulation.isOutcome ? "confirmed_outcome" : "other",
        accumulation.title,
        accumulation.content,
        "",
        accumulation.reference,
        accumulation.createdAt,
        accumulation.updatedAt,
      ],
    );
  }
}

function readProjectTags(value: string): string[] {
  try {
    return normalizeProjectTags(JSON.parse(value));
  } catch {
    return [];
  }
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    title: row.title,
    outcome: row.outcome,
    motivation: row.motivation,
    projectType: row.project_type || "main",
    planningMode: row.planning_mode || "direct",
    workspaceKind: row.workspace_kind === "maintenance" ? "maintenance" : "goal",
    checkpoint: row.checkpoint ?? "",
    runbook: readRunbook(row.runbook_json),
    mountedDocs: readMountedDocs(row.mounted_docs_json),
    lastCheckedAt: row.last_checked_at ?? null,
    parentProjectId: row.parent_project_id || null,
    supportsMilestoneId: row.supports_milestone_id || null,
    status: row.status === "waiting" ? "paused" : row.status,
    category: normalizeLifeDomain(row.category),
    tags: readProjectTags(row.tags_json),
    sortOrder: Number(row.sort_order),
    isDraft: Boolean(row.is_draft),
    sourceNote: row.source_note,
    targetDate: row.target_date || "",
    targetDateKind: projectDateKind(row.target_date, row.target_date_kind),
    reviewDate: row.review_date,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readRunbook(value: string | undefined): ProjectRunbookItem[] {
  try {
    const items: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(items)) return [];
    return items.filter((item): item is ProjectRunbookItem => item && typeof item.id === "string"
      && typeof item.label === "string" && typeof item.command === "string"
      && (item.note === undefined || typeof item.note === "string")
      && (item.privateOnly === undefined || typeof item.privateOnly === "boolean"));
  } catch {
    return [];
  }
}

function rowToMilestone(row: MilestoneRow): Milestone {
  return {
    predecessorIds: row.predecessor_ids ? JSON.parse(row.predecessor_ids) : undefined,
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    definitionOfDone: row.definition_of_done,
    status: row.status,
    dueDate: row.due_date,
    dueDateKind: projectDateKind(row.due_date, row.due_date_kind),
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToTask(row: ProjectTaskRow): ProjectTask {
  return {
    id: row.id,
    projectId: row.project_id,
    milestoneId: row.milestone_id,
    direction: normalizeLifeDomain(row.direction),
    title: row.title,
    actionType: row.action_type,
    definitionOfDone: row.definition_of_done || "",
    steps: parseTaskSteps(row.steps_json),
    currentFocus: row.current_focus || "",
    details: row.details,
    benefit: row.benefit,
    dueDate: row.due_date,
    dueDateKind: projectDateKind(row.due_date, row.due_date_kind),
    estimatedDays: Number(row.estimated_days || 0),
    autoSchedulePaused: Boolean(row.auto_schedule_paused),
    status: row.status,
    waitingFor: row.waiting_for,
    resumeAction: row.resume_action,
    context: row.context,
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function rowToLog(row: ProjectLogRow): ProjectLog {
  return {
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    kind: row.kind || "general",
    body: row.body,
    createdAt: row.created_at,
  };
}

function rowToProposal(row: ProjectProposalRow): ProjectProposal {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    problem: row.problem,
    expectedValue: row.expected_value,
    cost: row.cost,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToAccumulation(row: ProjectAccumulationRow): ProjectAccumulation {
  return {
    id: row.id,
    projectId: row.project_id,
    milestoneId: row.milestone_id,
    title: row.title,
    content: [row.completed_work, row.takeaway].filter((part) => part.trim()).join("\n\n"),
    reference: row.reference,
    isOutcome: row.kind === "confirmed_outcome",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function projectWriteStatement(project: Project, seed = false): SqliteStatement {
  return {
    sql: `INSERT INTO projects(
      id, title, outcome, motivation, project_type, planning_mode, parent_project_id, supports_milestone_id,
      status, category, sort_order, is_draft, source_note, target_date, target_date_kind, review_date, completed_at, created_at, updated_at, tags_json,
      workspace_kind, checkpoint, runbook_json, last_checked_at, mounted_docs_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?20, '[]'),
      COALESCE(?21, 'goal'), COALESCE(?22, ''), COALESCE(?23, '[]'), ?24, COALESCE(?25, '[]'))
    ON CONFLICT(id) DO ${seed ? "NOTHING" : `UPDATE SET
      title = excluded.title, outcome = excluded.outcome, motivation = excluded.motivation,
      project_type = excluded.project_type, planning_mode = excluded.planning_mode, parent_project_id = excluded.parent_project_id,
      supports_milestone_id = excluded.supports_milestone_id,
      status = excluded.status, category = excluded.category, sort_order = excluded.sort_order,
      is_draft = excluded.is_draft, source_note = excluded.source_note,
      target_date = excluded.target_date, target_date_kind = excluded.target_date_kind, review_date = excluded.review_date, completed_at = excluded.completed_at,
      updated_at = excluded.updated_at, tags_json = COALESCE(?20, projects.tags_json),
      workspace_kind = COALESCE(?21, projects.workspace_kind), checkpoint = COALESCE(?22, projects.checkpoint),
      runbook_json = COALESCE(?23, projects.runbook_json),
      mounted_docs_json = COALESCE(?25, projects.mounted_docs_json),
      last_checked_at = ${project.lastCheckedAt === undefined ? "projects.last_checked_at" : "excluded.last_checked_at"}`}`,
    bindValues: [project.id, project.title, project.outcome, project.motivation, project.projectType, project.planningMode,
      project.parentProjectId, project.supportsMilestoneId, project.status, project.category,
      project.sortOrder, project.isDraft ? 1 : 0, project.sourceNote, project.targetDate, projectDateKind(project.targetDate, project.targetDateKind), project.reviewDate, project.completedAt,
      project.createdAt, project.updatedAt, project.tags === undefined ? null : JSON.stringify(normalizeProjectTags(project.tags)),
      project.workspaceKind ?? null, project.checkpoint ?? null, project.runbook === undefined ? null : JSON.stringify(project.runbook), project.lastCheckedAt ?? null,
      project.mountedDocs === undefined ? null : JSON.stringify(normalizeMountedDocs(project.mountedDocs))],
  };
}

function milestoneWriteStatement(milestone: Milestone): SqliteStatement {
  return {
    sql: `INSERT INTO project_milestones(
      id, project_id, title, definition_of_done, status, due_date, due_date_kind, sort_order, created_at, updated_at, predecessor_ids
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title, definition_of_done = excluded.definition_of_done,
      status = excluded.status, due_date = excluded.due_date, due_date_kind = excluded.due_date_kind,
      sort_order = excluded.sort_order, updated_at = excluded.updated_at, predecessor_ids = excluded.predecessor_ids`,
    bindValues: [milestone.id, milestone.projectId, milestone.title, milestone.definitionOfDone,
      milestone.status, milestone.dueDate, projectDateKind(milestone.dueDate, milestone.dueDateKind), milestone.sortOrder, milestone.createdAt, milestone.updatedAt, milestone.predecessorIds === undefined ? null : JSON.stringify(milestone.predecessorIds)],
  };
}

function taskWriteStatement(task: ProjectTask): SqliteStatement {
  return {
    sql: `INSERT INTO project_tasks(
      id, project_id, milestone_id, direction, title, action_type, definition_of_done, steps_json, current_focus, details, benefit, due_date, due_date_kind,
      estimated_days, auto_schedule_paused, status, waiting_for, resume_action, context, sort_order, created_at, updated_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      project_id = excluded.project_id, milestone_id = excluded.milestone_id, direction = excluded.direction, title = excluded.title,
      action_type = excluded.action_type, definition_of_done = excluded.definition_of_done,
      steps_json = excluded.steps_json, current_focus = excluded.current_focus, details = excluded.details,
      benefit = excluded.benefit, due_date = excluded.due_date, due_date_kind = excluded.due_date_kind,
      estimated_days = excluded.estimated_days,
      auto_schedule_paused = CASE WHEN project_tasks.due_date != excluded.due_date OR project_tasks.estimated_days != excluded.estimated_days THEN 0 ELSE excluded.auto_schedule_paused END,
      status = excluded.status,
      waiting_for = excluded.waiting_for, resume_action = excluded.resume_action,
      context = excluded.context, sort_order = excluded.sort_order,
      updated_at = excluded.updated_at, completed_at = excluded.completed_at,
      deleted_at = NULL, deleted_plan_json = ''`,
    bindValues: [task.id, task.projectId, task.milestoneId, task.direction, task.title, task.actionType,
      task.definitionOfDone, JSON.stringify(normalizeTaskSteps(task.steps)), task.currentFocus,
      task.details, task.benefit, task.dueDate, projectDateKind(task.dueDate, task.dueDateKind), task.estimatedDays || 0, task.autoSchedulePaused ? 1 : 0, task.status, task.waitingFor,
      task.resumeAction, task.context, task.sortOrder, task.createdAt, task.updatedAt, task.completedAt],
  };
}

function normalizeTaskSteps(steps: ProjectTask["steps"] | undefined): ProjectTask["steps"] {
  return (steps ?? [])
    .map((step, index) => ({
      id: step.id || `step-${Date.now()}-${index}`,
      title: step.title.trim(),
      completed: Boolean(step.completed),
    }))
    .filter((step) => step.title);
}

function normalizePlanningMode(value: ProjectPlanningMode | undefined): ProjectPlanningMode {
  return value === "staged" || value === "adaptive" ? value : "direct";
}

function normalizeAiDate(value: string | null | undefined) {
  const normalized = value?.trim() || "";
  if (!normalized) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new ProjectRepositoryError("AI 草案包含无效日期，未写入任何内容", "invalid_data");
  }
  return normalized;
}

function parseTaskSteps(value: string | undefined): ProjectTask["steps"] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return normalizeTaskSteps(parsed.filter((step): step is ProjectTask["steps"][number] => (
      Boolean(step) && typeof step.id === "string" && typeof step.title === "string"
    )));
  } catch {
    return [];
  }
}

function parseTaskPlanSnapshot(value: string): TaskPlanSnapshotRow | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<TaskPlanSnapshotRow>;
    if (!parsed.task_id || !parsed.planned_date || !parsed.priority) return null;
    return {
      task_id: parsed.task_id,
      planned_date: parsed.planned_date,
      source: parsed.source === "auto" ? "auto" : "manual",
      skip_auto_date: parsed.skip_auto_date || "",
      priority: parsed.priority,
      estimate_minutes: Number(parsed.estimate_minutes) || 0,
      sort_order: Number(parsed.sort_order) || 0,
      updated_at: parsed.updated_at || "",
    };
  } catch {
    return null;
  }
}

function slugify(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("zh-CN")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "untitled";
}
