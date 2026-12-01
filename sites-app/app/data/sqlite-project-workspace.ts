import { ProjectRepositoryError } from "./project-repository";
import { nextRevision } from "./project-revision";
import { normalizeMountedDocs } from "./project-mounted-docs";
import type { Project } from "../project-types";
import type { AsabaProjectChange } from "../asaba-agent-types";
import { cleanCheckpointText } from "../../desktop/v2/asabaProjectText";
import { executeSqliteTransaction, executeSqliteWriteWithReceipt, type SqliteCreateReceipt, type SqliteDatabase, type SqliteStatement } from "./sqlite-article-repository";

export type WorkspaceFields = Partial<Pick<Project, "title" | "outcome" | "workspaceKind" | "runbook" | "mountedDocs">>;
export type ProjectUpdateProposal = Extract<AsabaProjectChange, { mode: "update_project" }>;

async function preserveLegacyNoteLinks(database: SqliteDatabase, id: string, title: string): Promise<SqliteStatement[]> {
  const [schema] = await database.select<{ columns: number }>(
    "SELECT count(*) AS columns FROM pragma_table_info('articles') WHERE name IN ('project_id','project','version','sync_status')",
  );
  return schema?.columns === 4 ? [{
    sql: `UPDATE articles SET project_id=?1, project=?2, version=version+1, sync_status='pending'
      WHERE project_id='' AND project=(SELECT title FROM projects WHERE id=?1 AND title!=?2)
        AND NOT EXISTS (SELECT 1 FROM projects WHERE id!=?1 AND is_draft=0 AND title=articles.project)`,
    bindValues: [id, title],
  }] : [];
}

export async function updateWorkspaceFields(database: SqliteDatabase, id: string, fields: WorkspaceFields, expected: string, now: string) {
  const title = fields.title?.trim();
  const outcome = fields.outcome?.trim();
  if (title !== undefined && !title) throw new ProjectRepositoryError("项目名称不能为空。", "invalid_data");
  if (outcome !== undefined && !outcome) throw new ProjectRepositoryError("项目目标或运行简介不能为空。", "invalid_data");
  const statements: SqliteStatement[] = [{
    sql: `SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id=? AND updated_at=? AND is_draft=0)
      THEN '{}' ELSE 'stale project workspace' END, '$')`,
    bindValues: [id, expected],
  }];
  if (title !== undefined) {
    // Older notes may identify the project only by title. Keep links with an unambiguous owner.
    statements.push(...await preserveLegacyNoteLinks(database, id, title));
  }
  if (outcome !== undefined) statements.push({
    sql: `INSERT INTO project_logs(id,project_id,kind,body,created_at)
      SELECT ?, id, 'goal_revision', json_object('before',outcome,'after',?), ? FROM projects
      WHERE id=? AND workspace_kind='goal' AND outcome!=?`,
    bindValues: [crypto.randomUUID(), outcome, now, id, outcome],
  });
  statements.push({
    sql: `UPDATE projects SET title=coalesce(?,title), outcome=coalesce(?,outcome), workspace_kind=coalesce(?,workspace_kind),
      runbook_json=coalesce(?,runbook_json), mounted_docs_json=coalesce(?,mounted_docs_json), updated_at=? WHERE id=?`,
    bindValues: [title ?? null, outcome ?? null, fields.workspaceKind ?? null,
      fields.runbook === undefined ? null : JSON.stringify(fields.runbook),
      fields.mountedDocs === undefined ? null : JSON.stringify(normalizeMountedDocs(fields.mountedDocs)),
      nextRevision(expected, now), id],
  });
  try {
    await executeSqliteTransaction(database, statements);
  } catch (error) {
    const [project] = await database.select<{ updated_at: string; is_draft: number }>("SELECT updated_at,is_draft FROM projects WHERE id=?", [id]);
    if (!project || project.updated_at !== expected || project.is_draft) {
      throw new ProjectRepositoryError("项目已变化，请刷新后再编辑。", "invalid_data", error);
    }
    throw new ProjectRepositoryError("保存项目设置失败。", "save_failed", error);
  }
}

export async function applyProjectUpdateProposal(
  database: SqliteDatabase, change: ProjectUpdateProposal, expectedUpdatedAt: string, now: string, receipt: SqliteCreateReceipt,
) {
  const { projectId, workspaceKind } = change;
  const title = change.projectTitle?.trim();
  const outcome = change.outcome?.trim();
  const titles = workspaceKind === "maintenance" ? [] : (change.addMilestones ?? []).map((value) => value.trim());
  if (!expectedUpdatedAt || title === "" || outcome === "" || titles.some((value) => !value)
    || (title === undefined && outcome === undefined && workspaceKind === undefined && !titles.length)) {
    throw new ProjectRepositoryError("请填写有效的项目更新内容。", "invalid_data");
  }
  const nextUpdatedAt = nextRevision(expectedUpdatedAt, now);
  const statements: SqliteStatement[] = [{
    sql: `SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id=? AND updated_at=? AND is_draft=0 AND status!='completed')
      THEN '{}' ELSE 'stale project proposal' END, '$')`,
    bindValues: [projectId, expectedUpdatedAt],
  }];
  if (title !== undefined) statements.push(...await preserveLegacyNoteLinks(database, projectId, title));
  if (outcome !== undefined) statements.push({
    sql: `INSERT INTO project_logs(id,project_id,kind,body,created_at)
      SELECT ?, id, 'goal_revision', json_object('before',outcome,'after',?), ? FROM projects WHERE id=? AND outcome!=?`,
    bindValues: [`log-asaba-goal-${receipt.actionId}`, outcome, now, projectId, outcome],
  });
  statements.push({
    sql: `UPDATE projects SET title=coalesce(?1,title),outcome=coalesce(?2,outcome),workspace_kind=coalesce(?3,workspace_kind),
      planning_mode=CASE WHEN ?4 AND planning_mode='direct' AND coalesce(?3,workspace_kind)!='maintenance' THEN 'staged' ELSE planning_mode END,
      updated_at=?5 WHERE id=?6`,
    bindValues: [title ?? null, outcome ?? null, workspaceKind ?? null, titles.length ? 1 : 0, nextUpdatedAt, projectId],
  });
  for (const [index, name] of titles.entries()) {
    statements.push({
      sql: `INSERT INTO project_milestones(id,project_id,title,definition_of_done,status,sort_order,created_at,updated_at)
        SELECT ?1,p.id,?2,'',CASE WHEN ?3=0 AND NOT EXISTS (
          SELECT 1 FROM project_milestones WHERE project_id=p.id AND status='current'
        ) THEN 'current' ELSE 'planned' END,
        coalesce((SELECT max(sort_order) FROM project_milestones WHERE project_id=p.id),0)+10,?4,?4
        FROM projects p WHERE p.id=?5 AND p.workspace_kind!='maintenance'`,
      bindValues: [`ms-asaba-${receipt.actionId}-${index}`, name, index, now, projectId],
    });
  }
  if (titles.length) statements.push({
    sql: `INSERT INTO project_logs(id,project_id,kind,body,created_at)
      SELECT ?, id, 'plan_revision', ?, ? FROM projects WHERE id=? AND workspace_kind!='maintenance'`,
    bindValues: [`log-asaba-ms-${receipt.actionId}`, `新增阶段：${titles.join("、")}`, now, projectId],
  });
  try {
    return await executeSqliteWriteWithReceipt(database, statements, { type: "project", id: projectId }, receipt, nextUpdatedAt);
  } catch (error) {
    const [project] = await database.select<{ updated_at: string; is_draft: number; status: string }>(
      "SELECT updated_at,is_draft,status FROM projects WHERE id=?", [projectId],
    );
    if (!project || project.updated_at !== expectedUpdatedAt || project.is_draft || project.status === "completed") {
      throw new ProjectRepositoryError("项目已变化，请刷新或重新生成建议。", "invalid_data", error);
    }
    throw new ProjectRepositoryError("保存项目修改建议失败。", "save_failed", error);
  }
}

export async function moveStandaloneTask(database: SqliteDatabase, taskId: string, projectId: string, now: string) {
  try {
    await executeSqliteTransaction(database, [
      {
        sql: `SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id=? AND is_draft=0 AND status!='completed')
          AND EXISTS (SELECT 1 FROM project_tasks WHERE id=? AND project_id IS NULL AND deleted_at IS NULL AND status NOT IN ('done','cancelled'))
          THEN '{}' ELSE 'invalid standalone move' END, '$')`,
        bindValues: [projectId, taskId],
      },
      {
        sql: `UPDATE project_tasks SET project_id=?1, milestone_id=NULL, updated_at=?2,
          sort_order=(SELECT coalesce(max(sort_order),0)+10 FROM project_tasks WHERE project_id=?1 AND deleted_at IS NULL),
          status=CASE WHEN status='next' AND EXISTS (
            SELECT 1 FROM project_tasks t JOIN projects p ON p.id=t.project_id
            WHERE p.id=?1 AND t.status='next' AND t.deleted_at IS NULL AND (p.planning_mode!='adaptive' OR t.milestone_id IS NULL)
          ) THEN 'later' ELSE status END WHERE id=?3`,
        bindValues: [projectId, now, taskId],
      },
      { sql: "UPDATE projects SET updated_at=? WHERE id=?", bindValues: [now, projectId] },
    ]);
  } catch (error) {
    throw new ProjectRepositoryError("无法转入项目，请确认待办仍未完成且目标项目可用。", "save_failed", error);
  }
}

export type CheckpointChange = { projectId: string; checkpoint: string; markChecked?: boolean; actionTitle?: string };

export async function updateWorkspaceCheckpoint(database: SqliteDatabase, change: CheckpointChange, expectedUpdatedAt: string, now: string, receipt?: SqliteCreateReceipt) {
  const { projectId, markChecked } = change;
  const checkpoint = cleanCheckpointText(change.checkpoint);
  const actionTitle = change.actionTitle?.trim();
  if (!expectedUpdatedAt || Array.from(checkpoint).length > 400 || (receipt && !checkpoint)
    || (actionTitle && Array.from(actionTitle).length > 160)) {
    throw new ProjectRepositoryError("请填写有效的断点或巡检结论，最多 400 字。", "invalid_data");
  }
  const nextUpdatedAt = nextRevision(expectedUpdatedAt, now);
  const log = markChecked ? "记录巡检结论" : "更新项目断点";
  const excerpt = Array.from(checkpoint.split(/\r\n?|\n|\u2028|\u2029/, 1)[0].trimEnd());
  const summary = excerpt.slice(0, 72).join("") + (excerpt.length > 72 ? "…" : "");
  const statements: SqliteStatement[] = [
    {
      sql: `SELECT json_extract(CASE WHEN EXISTS (SELECT 1 FROM projects WHERE id=? AND updated_at=?
        AND is_draft=0 AND status!='completed' AND (?=0 OR workspace_kind='maintenance'))
        THEN '{}' ELSE 'stale project checkpoint' END, '$')`,
      bindValues: [projectId, expectedUpdatedAt, markChecked ? 1 : 0],
    },
    {
      sql: "UPDATE projects SET checkpoint=?, last_checked_at=CASE WHEN ? THEN ? ELSE last_checked_at END, updated_at=? WHERE id=?",
      bindValues: [checkpoint, markChecked ? 1 : 0, now, nextUpdatedAt, projectId],
    },
  ];
  if (actionTitle) statements.push({
    sql: `INSERT INTO project_tasks(id,project_id,direction,title,status,sort_order,created_at,updated_at)
      SELECT ?,p.id,p.category,?,'later',coalesce((SELECT max(sort_order) FROM project_tasks WHERE project_id=p.id AND deleted_at IS NULL),0)+10,?,?
      FROM projects p WHERE p.id=?`,
    bindValues: [receipt ? `task-asaba-${receipt.actionId}` : crypto.randomUUID(), actionTitle, now, now, projectId],
  });
  statements.push({
    sql: "INSERT INTO project_logs(id,project_id,kind,body,created_at) VALUES (?,?,'general',?,?)",
    bindValues: [receipt ? `log-asaba-${receipt.actionId}` : crypto.randomUUID(), projectId,
      summary ? `${log}：${summary}` : `${markChecked ? "记为今日已巡检" : "清空项目断点"}。`, now],
  });
  try {
    if (receipt) return await executeSqliteWriteWithReceipt(database, statements, { type: "project", id: projectId }, receipt, nextUpdatedAt);
    await executeSqliteTransaction(database, statements);
    return nextUpdatedAt;
  } catch (error) {
    const [project] = await database.select<{ updated_at: string; status: string; workspace_kind: string; is_draft: number }>(
      "SELECT updated_at,status,workspace_kind,is_draft FROM projects WHERE id=?", [projectId]);
    if (!project || project.updated_at !== expectedUpdatedAt || project.status === "completed" || project.is_draft
      || (markChecked && project.workspace_kind !== "maintenance")) {
      throw new ProjectRepositoryError("项目已变化，请刷新或重新生成建议。", "invalid_data", error);
    }
    throw new ProjectRepositoryError("保存项目断点或巡检结论失败。", "save_failed", error);
  }
}
