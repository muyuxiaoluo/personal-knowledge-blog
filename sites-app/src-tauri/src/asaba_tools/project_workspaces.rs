use super::{
    articles_have_column, checked, clip, db_error, decode, folder_explore, like, parse_json,
    ProjectChange, ProjectsInput,
};
use serde_json::{json, Value};
use sqlx::{sqlite::SqliteRow, Row, SqliteConnection};
use std::collections::HashMap;

pub(crate) async fn revision(
    db: &mut SqliteConnection,
    change: &ProjectChange,
) -> Result<Option<String>, String> {
    let (id, predicate) = match change {
        ProjectChange::NewProject { .. } => return Ok(None),
        ProjectChange::AddAction { project_id, .. } => (project_id, "status='active'"),
        ProjectChange::UpdateProject { project_id, .. } => (project_id, "status!='completed'"),
        ProjectChange::UpdateCheckpoint {
            project_id,
            mark_checked: false,
            ..
        } => (project_id, "status!='completed'"),
        ProjectChange::UpdateCheckpoint {
            project_id,
            mark_checked: true,
            ..
        } => (
            project_id,
            "status!='completed' AND workspace_kind='maintenance'",
        ),
    };
    if matches!(
        change,
        ProjectChange::UpdateCheckpoint {
            mark_checked: true,
            ..
        }
    ) {
        let columns = columns(db, "projects").await?;
        if !columns.iter().any(|name| name == "workspace_kind") {
            return Err("请先在工作台打开长期维护项目。".into());
        }
    }
    sqlx::query_scalar(&format!(
        "SELECT updated_at FROM projects WHERE id=? AND is_draft=0 AND {predicate}"
    ))
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(db_error)?
    .map(Some)
    .ok_or_else(|| "项目已不可用或形态不匹配，请重新生成建议。".into())
}

async fn columns(db: &mut SqliteConnection, table: &str) -> Result<Vec<String>, String> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info(?)")
        .bind(table)
        .fetch_all(db)
        .await
        .map_err(db_error)
}

pub(super) struct QueryColumns {
    pub(super) workspace: String,
    pub(super) completed_at: &'static str,
}

pub(super) async fn query_columns(db: &mut SqliteConnection) -> Result<QueryColumns, String> {
    let project_columns = columns(db, "projects").await?;
    let project_field = |name, fallback| {
        let expression = if project_columns.iter().any(|column| column == name) {
            name
        } else {
            fallback
        };
        format!("{expression} AS {name}")
    };
    let task_columns = columns(db, "project_tasks").await?;
    let completed_at = if task_columns.iter().any(|name| name == "completed_at") {
        "t.completed_at"
    } else {
        "NULL"
    };
    let progress = format!("max(coalesce(julianday(p.updated_at),0),
        coalesce((SELECT max(julianday(l.created_at)) FROM project_logs l WHERE l.project_id=p.id AND l.kind!='plan_revision'
           AND l.body NOT GLOB '调整阶段：*' AND l.body NOT GLOB '新增阶段：*' AND l.body NOT GLOB '移除阶段：*'),0),
        coalesce((SELECT max(julianday({completed_at})) FROM project_tasks t
           WHERE t.project_id=p.id AND t.status='done' AND t.deleted_at IS NULL),0))");
    let checked = if project_columns.iter().any(|name| name == "last_checked_at") {
        "CAST(max(0,julianday('now')-julianday(last_checked_at)) AS INTEGER)"
    } else {
        "NULL"
    };
    let workspace = [
        project_field("workspace_kind", "'goal'"),
        project_field("checkpoint", "''"),
        project_field("runbook_json", "'[]'"),
        project_field("last_checked_at", "NULL"),
        project_field("mounted_docs_json", "NULL"),
        format!("CAST(max(0,julianday('now')-nullif({progress},0)) AS INTEGER) AS progress_days"),
        format!("{checked} AS check_days"),
    ]
    .join(",");
    Ok(QueryColumns {
        workspace,
        completed_at,
    })
}

fn public_runbook(raw: &str) -> Vec<Value> {
    serde_json::from_str::<Vec<Value>>(raw)
        .unwrap_or_default()
        .iter()
        .filter_map(|item| {
            if !matches!(item.get("privateOnly"), None | Some(Value::Bool(false))) {
                return None;
            }
            let label = item.get("label")?.as_str()?.trim();
            let command = item.get("command")?.as_str()?.trim();
            if label.is_empty() || command.is_empty() {
                return None;
            }
            let note = item
                .get("note")
                .and_then(Value::as_str)
                .map(|text| clip(text, 200));
            Some(json!({"label":clip(label,80),"command":clip(command,500),"note":note}))
        })
        .take(12)
        .collect()
}

fn add_tool_fields(project: &mut Value, row: &SqliteRow, maintenance: bool, include_detail: bool) {
    project["workspaceKind"] = json!(if maintenance { "maintenance" } else { "goal" });
    project["checkpoint"] = json!(clip(
        row.get::<String, _>("checkpoint").as_str(),
        if include_detail { 400 } else { 200 }
    ));
    project["daysSinceLastProgress"] = json!(row.get::<Option<i64>, _>("progress_days"));
    project["lastCheckedAt"] = json!(maintenance
        .then(|| row.get::<Option<String>, _>("last_checked_at"))
        .flatten());
    project["daysSinceLastCheck"] = json!(maintenance
        .then(|| row.get::<Option<i64>, _>("check_days"))
        .flatten());
    project["runbook"] = json!(public_runbook(&row.get::<String, _>("runbook_json")));
}

pub(super) const PROJECT_PROPOSAL_DESCRIPTION: &str = "生成待确认建议。按 mode 只填以下字段。\
new_project 必填 projectTitle、outcome，可选 workspaceKind、actionTitle、milestones、bindMountedFolder，禁止传 projectId、checkpoint、markChecked、boundFolder。长期运维、机器人或服务维护、持续迭代用 workspaceKind=maintenance 并省略 milestones；有明确交付物或阶段目标用 workspaceKind=goal。\
outcome 用 1–2 句人话（建议 30–80 字）只说明交付结果或长期服务职责，省略工时、细目、历史进展和断点。actionTitle 写成一次可着手的具体一步（建议 15–90 分钟），跨周阶段放入 milestones。\
add_action 仅需 projectId、actionTitle。update_checkpoint 必填 projectId、checkpoint，可选 actionTitle、markChecked，只有长期维护项目已取得巡检依据才可设 markChecked=true。checkpoint 用 2–3 句白话（建议 40–120 字），只说上次停在哪和下次先做什么，省略提交哈希、公式推导、多支线排期和「当前断点：」「最近巡检结论：」前缀。";

pub(super) fn project_proposal(
    mut value: Value,
    workspace: &[String],
) -> Result<ProjectChange, String> {
    let (mode, fields) = match value.get("mode").and_then(Value::as_str) {
        Some("new_project") => ("new_project", "必填 projectTitle、outcome，可选 workspaceKind（goal 或 maintenance）、actionTitle、milestones、布尔值 bindMountedFolder。不要传 boundFolder、projectId、checkpoint 或 markChecked。"),
        Some("add_action") => ("add_action", "仅填写 projectId、actionTitle，移除其他字段。"),
        Some("update_checkpoint") => ("update_checkpoint", "必填 projectId、checkpoint，可选 actionTitle、布尔值 markChecked。仅长期维护项目取得巡检依据后可设 markChecked=true。"),
        Some("update_project") => ("update_project", "必填 projectId，此外至少填写 projectTitle、outcome、workspaceKind、milestones 中的一项。"),
        _ => return Err("请填写 mode，选择 new_project、add_action、update_checkpoint 或 update_project。".into()),
    };
    let invalid = || format!("{mode} 字段或类型不匹配。{fields}");
    let object = value.as_object_mut().ok_or_else(invalid)?;
    if object.contains_key("boundFolder") || object.contains_key("boundFolders") || object.contains_key("addMilestones") {
        return Err(invalid());
    }
    let bind = match object.remove("bindMountedFolder") {
        None => false,
        Some(Value::Bool(bind)) if mode == "new_project" => bind,
        _ => return Err(invalid()),
    };
    if mode == "update_project" {
        if let Some(stages) = object.remove("milestones") {
            object.insert("addMilestones".into(), stages);
        }
    }
    let mut change = decode::<ProjectChange>(value)
        .map_err(|_| invalid())?
        .normalized()?;
    if let ProjectChange::NewProject { bound_folder, bound_folders, .. } = &mut change {
        if bind {
            if workspace.is_empty() { return Err(folder_explore::NO_FOLDER.into()); }
            let roots = folder_explore::normalize_workspace_folders(workspace)?;
            if roots.len() == 1 { *bound_folder = roots.into_iter().next(); }
            else { *bound_folders = roots; }
        }
    }
    Ok(change)
}

async fn project_rows(
    db: &mut SqliteConnection,
    sql: &str,
    id: &str,
) -> Result<Vec<Value>, String> {
    let rows: Vec<String> = sqlx::query_scalar(sql)
        .bind(id)
        .fetch_all(db)
        .await
        .map_err(db_error)?;
    Ok(rows.into_iter().map(parse_json).collect())
}

pub(super) async fn query_projects(
    db: &mut SqliteConnection,
    args: ProjectsInput,
    bindings: &HashMap<String, Vec<String>>,
) -> Result<Value, String> {
    let id = args
        .project_id
        .map(|value| checked(value, 300))
        .transpose()?;
    let query = args
        .query
        .map(|value| checked(value, 128))
        .transpose()?
        .map(|value| like(&value));
    let QueryColumns {
        workspace,
        completed_at,
    } = query_columns(db).await?;
    let rows = sqlx::query(&format!(
        "SELECT id,title,outcome,status,planning_mode,updated_at,{workspace} FROM projects p
        WHERE is_draft=0 AND (?1 IS NULL OR id=?1) AND (status='active' OR ?1 IS NOT NULL OR ?2 IS NOT NULL)
          AND (?2 IS NULL OR title LIKE ?2 ESCAPE '\\' OR outcome LIKE ?2 ESCAPE '\\')
        ORDER BY updated_at DESC,id LIMIT 8",
    ))
    .bind(&id)
    .bind(&query)
    .fetch_all(&mut *db)
    .await
    .map_err(db_error)?;
    let has_project = articles_have_column(&mut *db, "project_id").await?;
    let has_legacy_project = articles_have_column(&mut *db, "project").await?;
    let link_predicate = match (has_project, has_legacy_project) {
        (true, true) => "project_id=?1 OR (coalesce(project_id,'')='' AND project=?2)",
        (true, false) => "project_id=?1 AND ?2 IS NOT NULL",
        (false, true) => "?1 IS NOT NULL AND project=?2",
        (false, false) => "0",
    };
    let note_count_sql =
        format!("SELECT count(*) FROM articles WHERE deleted_at IS NULL AND ({link_predicate})");
    let linked_notes_sql = format!(
        "SELECT json_object('id',id,'title',substr(title,1,120),
        'excerpt',substr(coalesce(nullif(summary,''),body),1,320)) FROM articles
        WHERE deleted_at IS NULL AND ({link_predicate}) ORDER BY updated_at DESC,id LIMIT 3"
    );
    let include_detail = id.is_some() || query.is_some();
    let child_limit = if include_detail { 8 } else { 4 };
    let outcome_limit = if include_detail { 500 } else { 200 };
    let (log_limit, log_chars, log_priority) = if include_detail {
        (4, 240, "kind='plan_revision',")
    } else {
        (2, 120, "")
    };
    let milestone_extra = if include_detail {
        ",'definitionOfDone',substr(definition_of_done,1,240)"
    } else {
        ""
    };
    let task_extra = if include_detail {
        ",'milestoneId',milestone_id,'currentFocus',substr(current_focus,1,160),
         'waitingFor',substr(waiting_for,1,160),'resumeAction',substr(resume_action,1,160)"
    } else {
        ""
    };
    let mut result = Vec::new();
    for row in rows {
        let id: String = row.get("id");
        let maintenance = row.get::<String, _>("workspace_kind") == "maintenance";
        let milestones = if maintenance {
            Vec::new()
        } else {
            project_rows(
            &mut *db,
            &format!("SELECT json_object('id',id,'title',substr(title,1,160),'status',status,'dueDate',due_date{milestone_extra})
             FROM project_milestones WHERE project_id=? ORDER BY sort_order,id LIMIT {child_limit}"),
            &id,
        )
        .await?
        };
        let tasks = project_rows(&mut *db, &format!("SELECT json_object('id',id,'title',substr(title,1,160),
            'status',status,'dueDate',due_date{task_extra})
             FROM project_tasks WHERE project_id=? AND deleted_at IS NULL AND status IN ('next','waiting','later')
             ORDER BY CASE status WHEN 'next' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END,sort_order,id LIMIT {child_limit}"), &id).await?;
        let logs = project_rows(&mut *db, &format!("SELECT json_object('taskId',task_id,'kind',kind,'body',substr(body,1,{log_chars}),'createdAt',created_at)
             FROM project_logs WHERE project_id=? ORDER BY {log_priority}created_at DESC,id DESC LIMIT {log_limit}"), &id).await?;
        let title: String = row.get("title");
        let note_count = if has_project || has_legacy_project {
            sqlx::query_scalar::<_, i64>(&note_count_sql)
                .bind(&id)
                .bind(&title)
                .fetch_one(&mut *db)
                .await
                .map_err(db_error)?
        } else {
            0
        };
        let folders = bindings.get(&id).map(Vec::as_slice).unwrap_or_default();
        let mut project = json!({"boundFolder":folders.first(),"boundFolders":folders,"linkedNoteCount":note_count,"id":id,"title":clip(&title,160),"outcome":clip(&row.get::<String,_>("outcome"),outcome_limit),
            "status":row.get::<String,_>("status"),"planningMode":row.get::<String,_>("planning_mode"),
            "updatedAt":row.get::<String,_>("updated_at"),"milestones":milestones,"actions":tasks,"logs":logs});
        if include_detail {
            if let Some(raw) = row.get::<Option<String>, _>("mounted_docs_json") {
                project["mountedDocs"] = json!(super::project_docs::stored_paths(&raw));
            }
        }
        if include_detail && !maintenance {
            let sql = format!(
                "SELECT json_object('title',substr(title,1,160),'completedAt',{completed_at})
                FROM project_tasks t WHERE project_id=? AND deleted_at IS NULL AND status='done'
                ORDER BY julianday({completed_at}) DESC, sort_order DESC, id LIMIT 5"
            );
            project["completedActions"] = json!(project_rows(&mut *db, &sql, &id).await?);
        }
        if include_detail && note_count > 0 {
            let notes = sqlx::query_scalar::<_, String>(&linked_notes_sql)
                .bind(&id)
                .bind(&title)
                .fetch_all(&mut *db)
                .await
                .map_err(db_error)?;
            project["linkedNotes"] = json!(notes.into_iter().map(parse_json).collect::<Vec<_>>());
        }
        add_tool_fields(&mut project, &row, maintenance, include_detail);
        if !include_detail {
            for field in ["milestones", "actions", "logs", "runbook"] {
                for item in project[field].as_array_mut().into_iter().flatten() {
                    if let Some(fields) = item.as_object_mut() {
                        fields.retain(|_, value| !value.is_null() && value.as_str() != Some(""));
                    }
                }
            }
        }
        result.push(project);
    }
    Ok(json!({"projects":result}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asaba_tools::{read_receipt_from, ActionPlan, PersistedRef};
    use sqlx::{Connection, Executor};

    async fn fixture() -> SqliteConnection {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        db.execute(r#"CREATE TABLE projects(id,title,outcome,status,is_draft,planning_mode,updated_at,
                     workspace_kind,checkpoint,runbook_json,last_checked_at);
            CREATE TABLE project_tasks(id,project_id,milestone_id,title,status,due_date,current_focus,
                waiting_for,resume_action,deleted_at,sort_order,completed_at);
            CREATE TABLE project_milestones(id,project_id,title,definition_of_done,status,sort_order,due_date);
            CREATE TABLE project_logs(id,project_id,task_id,kind,body,created_at);
            CREATE TABLE app_meta(key TEXT PRIMARY KEY,value TEXT);
            INSERT INTO projects VALUES('m','维护','运行','active',0,'direct',datetime('now','-35 days'),
              'maintenance','检查资源', '[{"label":"日志","command":"view logs","note":"近期输出"},
              {"label":"本机","command":"private-command","privateOnly":true},
              {"label":"异常标记","command":"malformed-private-command","privateOnly":"true"}]',datetime('now','-23 days','-1 hour'));
            INSERT INTO projects VALUES('g','学习','完成实验','paused',0,'direct',datetime('now','-42 days'),
              'goal','整理结果','[{"label":"公开备忘","command":"help"},{"label":"本机","command":"goal-private-command","privateOnly":true}]',datetime('now','-1 day'));
            INSERT INTO project_tasks(id,project_id,status,completed_at) VALUES('done','m','done',datetime('now','-12 days','-1 hour'));
            INSERT INTO project_tasks(id,project_id,title,status,completed_at)
              VALUES('completed-experiment','g','完成基线实验','done',datetime('now','-17 days'));
            INSERT INTO project_logs VALUES('log','m',NULL,'task_progress','已完成',datetime('now','-14 days')),
              ('system','m',NULL,'plan_revision','调整',datetime('now','-1 day')),
              ('legacy','m',NULL,'general','调整阶段：细化',datetime('now','-2 days')),
              ('goal_log','g',NULL,'continuation','研究进展',datetime('now','-16 days','-1 hour'));"#).await.unwrap();
        db
    }

    #[test]
    fn project_proposal_explains_the_selected_modes_allowed_fields() {
        for (payload, mode, fields) in [
            (
                json!({"mode":"new_project","projectTitle":"新项目","outcome":"目标","projectId":"old"}),
                "new_project",
                "必填 projectTitle、outcome",
            ),
            (
                json!({"mode":"add_action","projectId":"p","actionTitle":"行动","bindMountedFolder":false}),
                "add_action",
                "仅填写 projectId、actionTitle",
            ),
            (
                json!({"mode":"update_checkpoint","projectId":"p","checkpoint":"进度","markChecked":"true"}),
                "update_checkpoint",
                "可选 actionTitle、布尔值 markChecked",
            ),
        ] {
            let error = project_proposal(payload, &[]).unwrap_err();
            assert!(error.starts_with(mode) && error.contains(fields), "{error}");
        }
        let error = project_proposal(json!({"mode":"rename"}), &[]).unwrap_err();
        assert!(error.contains("new_project、add_action、update_checkpoint 或 update_project"));
    }

    #[test]
    fn update_project_validates_fields_and_uses_existing_revision() {
        let payload = json!({"mode":"update_project","projectId":"g","projectTitle":" 新名称 ","milestones":["阶段一"]});
        let change = project_proposal(payload, &[]).unwrap();
        assert_eq!(serde_json::to_value(&change).unwrap(), json!({
            "mode":"update_project","projectId":"g","projectTitle":"新名称","addMilestones":["阶段一"]
        }));
        assert!(project_proposal(json!({"mode":"update_project","projectId":"g"}), &[]).is_err());
        let maintenance = project_proposal(json!({"mode":"update_project","projectId":"g","workspaceKind":"maintenance","milestones":["无效阶段"]}), &[]).unwrap();
        assert!(serde_json::to_value(maintenance).unwrap().get("addMilestones").is_none());
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            assert!(revision(&mut db, &change).await.unwrap().is_some());
            db.execute("UPDATE projects SET status='completed' WHERE id='g'").await.unwrap();
            assert!(revision(&mut db, &change).await.is_err());
        });
        let plan = super::super::ActionPlan::Project { change, expected_project_updated_at: Some("v1".into()) };
        assert!(plan.edited(Some(json!({"projectId":"other"}))).is_err());
        assert!(plan.edited(Some(json!({"projectTitle":"用户微调"}))).is_ok());
    }

    #[test]
    fn maintenance_proposal_omits_milestones() {
        let input = json!({"mode":"new_project","projectTitle":"机器人运维","outcome":"维持服务可用",
            "workspaceKind":"maintenance","milestones":["阶段一"]});
        let proposal = serde_json::to_value(project_proposal(input, &[]).unwrap()).unwrap();
        assert_eq!(proposal["workspaceKind"], "maintenance");
        assert!(proposal.get("milestones").is_none());
    }

    #[test]
    fn only_project_detail_surfaces_mounted_paths_after_the_column_exists() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let detail = || ProjectsInput { project_id: Some("m".into()), query: None };
            let bindings = HashMap::new();
            let old = query_projects(&mut db, detail(), &bindings).await.unwrap();
            assert!(old["projects"][0].get("mountedDocs").is_none());
            db.execute("ALTER TABLE projects ADD COLUMN mounted_docs_json TEXT NOT NULL DEFAULT '[]'")
                .await.unwrap();
            let empty = query_projects(&mut db, detail(), &bindings).await.unwrap();
            assert_eq!(empty["projects"][0]["mountedDocs"], json!([]));
            sqlx::query("UPDATE projects SET mounted_docs_json=? WHERE id='m'")
                .bind(json!([r"docs\a.md","docs/a.md","docs/../escape.md","a.txt","C:/b.md","docs/credentials.md",42,"b.markdown"]).to_string())
                .execute(&mut db).await.unwrap();
            let updated = query_projects(&mut db, detail(), &bindings).await.unwrap();
            assert_eq!(updated["projects"][0]["mountedDocs"], json!(["docs/a.md","b.markdown"]));
            let summary = query_projects(&mut db, ProjectsInput {project_id: None, query: None}, &bindings).await.unwrap();
            assert!(summary["projects"][0].get("mountedDocs").is_none());
        });
    }

    #[test]
    fn project_overview_trims_children_and_text_but_detail_retains_full_fields() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            db.execute(r#"UPDATE projects SET status='active' WHERE id='g';
                CREATE TABLE articles(id,title,project_id,summary,body,updated_at,deleted_at);
                INSERT INTO articles VALUES('note','记录','g','','详细记录','2026-11-20',NULL);
                WITH counts(n) AS (VALUES(1),(2),(3),(4),(5),(6))
                INSERT INTO project_milestones SELECT 'm'||n,'g','阶段'||n,'验收条件','current',n,'' FROM counts;
                WITH counts(n) AS (VALUES(1),(2),(3),(4),(5),(6))
                INSERT INTO project_tasks SELECT 'a'||n,'g','m1','行动'||n,'later','', '重点','等待','续接',NULL,n,NULL FROM counts;"#).await.unwrap();
            sqlx::query("UPDATE projects SET outcome=?, checkpoint=? WHERE id='g'")
                .bind("目标".repeat(260))
                .bind("进度".repeat(180))
                .execute(&mut db)
                .await
                .unwrap();
            for n in 1..=4 {
                sqlx::query("INSERT INTO project_logs VALUES(?, 'g', NULL, ?, ?, ?)")
                    .bind(format!("g{n}"))
                    .bind(if n == 4 { "plan_revision" } else { "general" })
                    .bind(format!("{n}{}", "记录".repeat(130)))
                    .bind(format!("2099-01-0{n}"))
                    .execute(&mut db)
                    .await
                    .unwrap();
            }
            let bindings = HashMap::from([("g".into(), vec!["D:/study".into()])]);
            let overview = query_projects(
                &mut db,
                ProjectsInput {
                    project_id: None,
                    query: None,
                },
                &bindings,
            )
            .await
            .unwrap();
            let summary = overview["projects"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == "g")
                .unwrap();
            for key in [
                "id",
                "title",
                "status",
                "planningMode",
                "updatedAt",
                "boundFolder",
                "linkedNoteCount",
                "workspaceKind",
                "checkpoint",
                "daysSinceLastProgress",
                "lastCheckedAt",
                "daysSinceLastCheck",
                "runbook",
            ] {
                assert!(summary.get(key).is_some(), "{key}");
            }
            assert_eq!(summary["boundFolder"], "D:/study");
            assert_eq!(summary["linkedNoteCount"], 1);
            assert_eq!(summary["workspaceKind"], "goal");
            assert_eq!(
                summary["runbook"],
                json!([{"label":"公开备忘","command":"help"}])
            );
            assert_eq!(summary["outcome"].as_str().unwrap().chars().count(), 200);
            assert_eq!(summary["checkpoint"].as_str().unwrap().chars().count(), 200);
            assert_eq!(summary["milestones"].as_array().unwrap().len(), 4);
            assert_eq!(summary["actions"].as_array().unwrap().len(), 4);
            assert_eq!(
                summary["milestones"][0],
                json!({"id":"m1","title":"阶段1","status":"current"})
            );
            assert_eq!(
                summary["actions"][0],
                json!({"id":"a1","title":"行动1","status":"later"})
            );
            assert_eq!(summary["logs"].as_array().unwrap().len(), 2);
            assert_eq!(summary["logs"][0]["createdAt"], "2099-01-04");
            assert_eq!(
                summary["logs"][0]["body"].as_str().unwrap().chars().count(),
                120
            );
            assert!(summary["logs"][0].get("taskId").is_none());
            assert!(
                summary.get("completedActions").is_none() && summary.get("linkedNotes").is_none()
            );

            for args in [
                ProjectsInput {
                    project_id: Some("g".into()),
                    query: None,
                },
                ProjectsInput {
                    project_id: None,
                    query: Some("学习".into()),
                },
            ] {
                let detail = query_projects(&mut db, args, &bindings).await.unwrap();
                let project = &detail["projects"][0];
                assert_eq!(project["outcome"].as_str().unwrap().chars().count(), 500);
                assert_eq!(project["checkpoint"].as_str().unwrap().chars().count(), 360);
                assert_eq!(project["milestones"].as_array().unwrap().len(), 6);
                assert_eq!(project["milestones"][0]["definitionOfDone"], "验收条件");
                assert_eq!(project["actions"].as_array().unwrap().len(), 6);
                assert_eq!(project["actions"][0]["currentFocus"], "重点");
                assert_eq!(project["actions"][0]["waitingFor"], "等待");
                assert_eq!(project["actions"][0]["resumeAction"], "续接");
                assert_eq!(project["logs"].as_array().unwrap().len(), 4);
                assert_eq!(
                    project["logs"][0]["body"].as_str().unwrap().chars().count(),
                    240
                );
                assert_eq!(project["linkedNotes"][0]["id"], "note");
                assert_eq!(project["completedActions"][0]["title"], "完成基线实验");
            }
        });
    }

    #[test]
    fn projects_expose_real_progress_and_inspection_without_private_runbook_entries() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let projects = query_projects(
                &mut db,
                ProjectsInput {
                    project_id: None,
                    query: None,
                },
                &HashMap::new(),
            )
            .await
            .unwrap();
            let maintenance = &projects["projects"][0];
            assert_eq!(maintenance["workspaceKind"], "maintenance");
            assert_eq!(maintenance["checkpoint"], "检查资源");
            assert_eq!(maintenance["daysSinceLastProgress"], 12);
            assert_eq!(maintenance["daysSinceLastCheck"], 23);
            assert!(maintenance["lastCheckedAt"].is_string());
            assert_eq!(
                maintenance["runbook"],
                json!([{"label":"日志","command":"view logs","note":"近期输出"}])
            );
            assert!(!projects.to_string().contains("private-command"));
            let projects = query_projects(
                &mut db,
                ProjectsInput {
                    project_id: Some("g".into()),
                    query: None,
                },
                &HashMap::new(),
            )
            .await
            .unwrap();
            let goal = &projects["projects"][0];
            assert_eq!(goal["workspaceKind"], "goal");
            assert_eq!(goal["daysSinceLastProgress"], 16);
            assert!(goal["lastCheckedAt"].is_null());
            assert!(goal["daysSinceLastCheck"].is_null());
            assert_eq!(
                goal["runbook"],
                json!([{"label":"公开备忘","command":"help","note":null}])
            );
            assert_eq!(goal["completedActions"][0]["title"], "完成基线实验");
            assert!(goal["completedActions"][0]["completedAt"].is_string());
            assert!(!projects.to_string().contains("goal-private-command"));
            assert_eq!(public_runbook("damaged"), Vec::<Value>::new());
        });
    }

    #[test]
    fn checkpoint_confirmation_keeps_its_target_and_verifies_the_project_receipt() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let payload = json!({"mode":"update_checkpoint","projectId":"m","checkpoint":"  服务平稳  ","actionTitle":"查看告警","markChecked":true});
            for invalid in [json!(""), json!("长".repeat(401)), Value::Null] {
                let mut draft = payload.clone();
                draft["checkpoint"] = invalid;
                assert!(decode::<ProjectChange>(draft)
                    .and_then(ProjectChange::normalized)
                    .is_err());
            }
            let proposal = decode::<ProjectChange>(payload.clone())
                .unwrap()
                .normalized()
                .unwrap();
            let revision_at_proposal = revision(&mut db, &proposal).await.unwrap();
            assert!(revision_at_proposal.is_some());
            let mut wrong_kind = payload;
            wrong_kind["projectId"] = json!("g");
            assert!(revision(&mut db, &decode(wrong_kind).unwrap())
                .await
                .is_err());

            let plan = ActionPlan::Project {
                change: proposal,
                expected_project_updated_at: revision_at_proposal,
            };
            let mut card = plan.card();
            assert_eq!(serde_json::to_value(&card).unwrap()["summary"], "服务平稳");
            assert!(plan.edited(Some(json!({"projectId":"g"}))).is_err());
            assert!(plan.edited(Some(json!({"markChecked":false}))).is_err());
            let edited = plan
                .edited(Some(
                    json!({"checkpoint":"确认无重复错误","actionTitle":null}),
                ))
                .unwrap();
            let receipt = edited.persisted_ref("r").unwrap();
            assert_eq!(receipt, PersistedRef::Project { id: "m".into() });
            assert!(read_receipt_from(&mut db, "r").await.unwrap().is_none());
            sqlx::query("INSERT INTO app_meta VALUES('asaba_agent_action:r',?)")
                .bind(serde_json::to_string(&receipt).unwrap())
                .execute(&mut db)
                .await
                .unwrap();
            assert_eq!(
                read_receipt_from(&mut db, "r").await.unwrap(),
                Some(receipt)
            );
            card.confirm(&edited);
            let confirmed = serde_json::to_value(card).unwrap();
            assert_eq!(confirmed["title"], "记录巡检结论");
            assert_eq!(confirmed["payload"]["checkpoint"], "确认无重复错误");
            assert_eq!(confirmed["confirmed"], true);
        });
    }
}
