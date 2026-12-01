use crate::{asaba, database};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use sqlx::{pool::PoolConnection, Connection, FromRow, Sqlite, SqliteConnection};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_sql::DbInstances;
use uuid::Uuid;

const CREATE_FOCUS: &str = "CREATE TABLE IF NOT EXISTS focus_sessions (
    id TEXT PRIMARY KEY NOT NULL, task_id TEXT, project_id TEXT, label TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, duration_seconds INTEGER NOT NULL DEFAULT 0
)";
const ACTIVE_FOCUS: &str = "SELECT id,project_id,task_id,label,started_at,ended_at,duration_seconds
    FROM focus_sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1";

#[derive(Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HubFocus {
    id: String,
    project_id: Option<String>,
    task_id: Option<String>,
    label: String,
    started_at: String,
    ended_at: Option<String>,
    duration_seconds: i64,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct HubProject {
    id: String,
    title: String,
    workspace_kind: String,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct QuickTask {
    id: String,
    project_id: String,
    project_title: String,
    title: String,
    status: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActivitySummary {
    enabled: bool,
    application: Option<String>,
    minutes: Option<u64>,
    recent_window_title: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HubSnapshot {
    active_projects: Vec<HubProject>,
    active_focus: Option<HubFocus>,
    quick_tasks: Vec<QuickTask>,
    activity_summary: ActivitySummary,
}

fn allow_window(label: &str) -> Result<(), String> {
    matches!(label, "companion" | "main")
        .then_some(())
        .ok_or_else(|| "请在浅羽桌宠或主窗口使用轻工作台。".into())
}

fn database_error(error: sqlx::Error) -> String {
    format!("轻工作台无法访问本地资料库：{error}")
}

async fn connection(app: &AppHandle) -> Result<Option<PoolConnection<Sqlite>>, String> {
    database::acquire(&app.state::<DbInstances>())
        .await
        .map_err(database_error)
}

async fn write_connection(app: &AppHandle) -> Result<PoolConnection<Sqlite>, String> {
    connection(app)
        .await?
        .ok_or_else(|| "本地资料库尚未打开，请先打开主台。".into())
}

async fn columns(connection: &mut SqliteConnection, table: &str) -> Result<Vec<String>, String> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info(?)")
        .bind(table)
        .fetch_all(connection)
        .await
        .map_err(database_error)
}

async fn read_snapshot(connection: &mut SqliteConnection) -> Result<HubSnapshot, String> {
    let mut snapshot = HubSnapshot::default();
    if !columns(connection, "focus_sessions").await?.is_empty() {
        snapshot.active_focus = sqlx::query_as(ACTIVE_FOCUS)
            .fetch_optional(&mut *connection)
            .await
            .map_err(database_error)?;
    }
    let projects = columns(connection, "projects").await?;
    if projects.is_empty() {
        return Ok(snapshot);
    }
    let kind = if projects.iter().any(|name| name == "workspace_kind") {
        "CASE WHEN workspace_kind='maintenance' THEN 'maintenance' ELSE 'goal' END"
    } else {
        "'goal'"
    };
    snapshot.active_projects = sqlx::query_as(&format!(
        "SELECT id,title,{kind} AS workspace_kind FROM projects
         WHERE is_draft=0 AND status='active' ORDER BY updated_at DESC,id LIMIT 20"
    ))
    .fetch_all(&mut *connection)
    .await
    .map_err(database_error)?;
    let tasks = columns(connection, "project_tasks").await?;
    if !tasks.is_empty() {
        let alive = if tasks.iter().any(|name| name == "deleted_at") {
            "AND t.deleted_at IS NULL"
        } else {
            ""
        };
        snapshot.quick_tasks = sqlx::query_as(&format!(
            "SELECT t.id,t.project_id,p.title AS project_title,t.title,t.status
             FROM project_tasks t JOIN projects p ON p.id=t.project_id
             WHERE p.is_draft=0 AND p.status='active' {alive} AND t.status IN ('next','later')
             ORDER BY CASE t.status WHEN 'next' THEN 0 ELSE 1 END,t.sort_order,t.id LIMIT 2"
        ))
        .fetch_all(connection)
        .await
        .map_err(database_error)?;
    }
    Ok(snapshot)
}

fn activity_summary(timeline: asaba::WindowTimeline) -> ActivitySummary {
    if !timeline.enabled || !timeline.supported {
        return ActivitySummary::default();
    }
    // The timeline collector already excludes windows belonging to this process.
    let top = timeline
        .applications
        .into_iter()
        .find(|entry| entry.seconds > 0);
    ActivitySummary {
        enabled: true,
        minutes: top.as_ref().map(|entry| entry.seconds / 60),
        application: top.map(|entry| entry.application),
        recent_window_title: timeline
            .recent
            .into_iter()
            .next()
            .map(|segment| segment.window_title)
            .filter(|title| !title.is_empty()),
    }
}

#[tauri::command]
pub(crate) async fn companion_hub_snapshot(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<HubSnapshot, String> {
    allow_window(window.label())?;
    let mut snapshot = match connection(&app).await? {
        Some(mut connection) => read_snapshot(&mut connection).await?,
        None => HubSnapshot::default(),
    };
    snapshot.activity_summary = asaba::window_timeline(&app)
        .map(activity_summary)
        .unwrap_or_default();
    Ok(snapshot)
}

fn timestamp(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(SecondsFormat::Millis, true)
}

async fn start_focus(
    connection: &mut SqliteConnection,
    project_id: Option<String>,
    label: Option<String>,
    now: DateTime<Utc>,
) -> Result<HubFocus, String> {
    sqlx::query(CREATE_FOCUS)
        .execute(&mut *connection)
        .await
        .map_err(database_error)?;
    let project_title = if let Some(id) = &project_id {
        if columns(connection, "projects").await?.is_empty() {
            return Err("所选项目不存在或已完成。".into());
        }
        Some(
            sqlx::query_scalar::<_, String>(
                "SELECT title FROM projects WHERE id=? AND is_draft=0 AND status!='completed'",
            )
            .bind(id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(database_error)?
            .ok_or("所选项目不存在或已完成。")?,
        )
    } else {
        None
    };
    let label = label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .or(project_title.as_deref())
        .unwrap_or("自由专注")
        .chars()
        .take(160)
        .collect::<String>();
    let focus = HubFocus {
        id: format!("focus-{}", Uuid::new_v4()),
        project_id,
        task_id: None,
        label,
        started_at: timestamp(now),
        ended_at: None,
        duration_seconds: 0,
    };
    let inserted = sqlx::query(
        "INSERT INTO focus_sessions(id,project_id,task_id,label,started_at,ended_at,duration_seconds)
         SELECT ?,?,NULL,?,?,NULL,0 WHERE NOT EXISTS (SELECT 1 FROM focus_sessions WHERE ended_at IS NULL)"
    ).bind(&focus.id).bind(&focus.project_id).bind(&focus.label).bind(&focus.started_at)
        .execute(connection).await.map_err(database_error)?;
    if inserted.rows_affected() == 0 {
        return Err("已经有一项投入正在记录，请先结束当前投入。".into());
    }
    Ok(focus)
}

#[tauri::command]
pub(crate) async fn companion_hub_start_focus(
    app: AppHandle,
    window: WebviewWindow,
    project_id: Option<String>,
    label: Option<String>,
) -> Result<HubFocus, String> {
    allow_window(window.label())?;
    let mut connection = write_connection(&app).await?;
    start_focus(&mut connection, project_id, label, Utc::now()).await
}

async fn stop_focus(
    connection: &mut SqliteConnection,
    session_id: &str,
    now: DateTime<Utc>,
) -> Result<HubFocus, String> {
    const MISSING: &str = "没有找到正在记录的这次投入。";
    if columns(connection, "focus_sessions").await?.is_empty() {
        return Err(MISSING.into());
    }
    let mut focus: HubFocus = sqlx::query_as(
        "SELECT id,project_id,task_id,label,started_at,ended_at,duration_seconds
         FROM focus_sessions WHERE id=? AND ended_at IS NULL",
    )
    .bind(session_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(database_error)?
    .ok_or(MISSING)?;
    let started = DateTime::parse_from_rfc3339(&focus.started_at)
        .map_err(|_| "无法读取本次投入的开始时间。")?
        .with_timezone(&Utc);
    let ended_at = timestamp(now.max(started));
    let duration_seconds = (now - started).num_seconds().max(0);
    let updated = sqlx::query(
        "UPDATE focus_sessions SET ended_at=?,duration_seconds=? WHERE id=? AND ended_at IS NULL",
    )
    .bind(&ended_at)
    .bind(duration_seconds)
    .bind(session_id)
    .execute(connection)
    .await
    .map_err(database_error)?;
    if updated.rows_affected() == 0 {
        return Err(MISSING.into());
    }
    focus.ended_at = Some(ended_at);
    focus.duration_seconds = duration_seconds;
    Ok(focus)
}

#[tauri::command]
pub(crate) async fn companion_hub_stop_focus(
    app: AppHandle,
    window: WebviewWindow,
    session_id: String,
) -> Result<HubFocus, String> {
    allow_window(window.label())?;
    let mut connection = write_connection(&app).await?;
    stop_focus(&mut connection, &session_id, Utc::now()).await
}

async fn complete_task(
    connection: &mut SqliteConnection,
    task_id: &str,
    now: &str,
) -> Result<(), String> {
    let mut transaction = connection
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(database_error)?;
    let tasks = columns(&mut transaction, "project_tasks").await?;
    const MISSING: &str = "待办已完成或不可用，请刷新后重试。";
    if tasks.is_empty() {
        return Err(MISSING.into());
    }
    let alive = if tasks.iter().any(|name| name == "deleted_at") {
        "AND deleted_at IS NULL"
    } else {
        ""
    };
    let has_completed_at = tasks.iter().any(|name| name == "completed_at");
    let completion = if has_completed_at {
        ",completed_at=?1"
    } else {
        ""
    };
    let project_id: Option<String> = sqlx::query_scalar(&format!(
        "UPDATE project_tasks SET status='done',updated_at=?1{completion}
         WHERE id=?2 AND status IN ('next','later') {alive} RETURNING project_id"
    ))
    .bind(now)
    .bind(task_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(database_error)?
    .ok_or(MISSING)?;
    if let Some(project_id) = project_id {
        sqlx::query("UPDATE projects SET updated_at=? WHERE id=?")
            .bind(now)
            .bind(project_id)
            .execute(&mut *transaction)
            .await
            .map_err(database_error)?;
    }
    transaction.commit().await.map_err(database_error)
}

#[tauri::command]
pub(crate) async fn companion_hub_complete_task(
    app: AppHandle,
    window: WebviewWindow,
    task_id: String,
) -> Result<(), String> {
    allow_window(window.label())?;
    let mut connection = write_connection(&app).await?;
    complete_task(&mut connection, &task_id, &timestamp(Utc::now())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_creates_compatible_table_blocks_repeat_and_records_duration() {
        tauri::async_runtime::block_on(async {
            assert!(allow_window("companion").is_ok());
            assert!(allow_window("main").is_ok());
            assert!(allow_window("web").is_err());
            let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
            assert!(read_snapshot(&mut db).await.unwrap().active_focus.is_none());
            let now: DateTime<Utc> = "2026-11-29T01:00:00Z".parse().unwrap();
            let free = start_focus(&mut db, None, None, now).await.unwrap();
            assert_eq!(free.label, "自由专注");
            assert!(start_focus(&mut db, None, Some("另一项".into()), now)
                .await
                .unwrap_err()
                .contains("已经有"));
            assert_eq!(
                read_snapshot(&mut db)
                    .await
                    .unwrap()
                    .active_focus
                    .unwrap()
                    .id,
                free.id
            );
            let stopped = stop_focus(&mut db, &free.id, now + chrono::TimeDelta::seconds(125))
                .await
                .unwrap();
            assert_eq!(stopped.duration_seconds, 125);
            assert_eq!(
                stopped.ended_at.as_deref(),
                Some("2026-11-29T01:02:05.000Z")
            );
            assert!(stop_focus(&mut db, &free.id, now).await.is_err());
            assert!(read_snapshot(&mut db).await.unwrap().active_focus.is_none());
            sqlx::raw_sql("CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT,status TEXT,is_draft INTEGER,updated_at TEXT);
                INSERT INTO projects VALUES ('p','项目专注','active',0,'old'),('done','已完结','completed',0,'old');")
                .execute(&mut db).await.unwrap();
            assert!(start_focus(&mut db, Some("done".into()), None, now)
                .await
                .is_err());
            assert_eq!(
                start_focus(&mut db, Some("p".into()), None, now)
                    .await
                    .unwrap()
                    .label,
                "项目专注"
            );
        });
    }

    #[test]
    fn quick_tasks_prioritize_live_projects_and_complete_atomically_on_old_and_new_schema() {
        tauri::async_runtime::block_on(async {
            let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
            sqlx::raw_sql("CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT,status TEXT,is_draft INTEGER,updated_at TEXT);
                CREATE TABLE project_tasks(id TEXT PRIMARY KEY,project_id TEXT,title TEXT,status TEXT,sort_order INTEGER,updated_at TEXT,deleted_at TEXT);
                INSERT INTO projects VALUES ('p','活跃项目','active',0,'old'),('archived','已归档','completed',0,'old');
                INSERT INTO project_tasks VALUES ('later','p','稍后','later',1,'old',NULL),('next','p','下一步','next',10,'old',NULL),
                    ('archived','archived','旧行动','next',0,'old',NULL),('gone','p','已移除','next',0,'old','removed');")
                .execute(&mut db).await.unwrap();
            let snapshot = read_snapshot(&mut db).await.unwrap();
            assert_eq!(
                snapshot
                    .quick_tasks
                    .iter()
                    .map(|t| t.id.as_str())
                    .collect::<Vec<_>>(),
                ["next", "later"]
            );
            assert_eq!(snapshot.active_projects[0].workspace_kind, "goal");
            assert!(complete_task(&mut db, "gone", "new").await.is_err());
            complete_task(&mut db, "next", "first").await.unwrap();
            assert_eq!(
                read_snapshot(&mut db).await.unwrap().quick_tasks[0].id,
                "later"
            );
            sqlx::raw_sql("ALTER TABLE project_tasks ADD COLUMN completed_at TEXT;
                CREATE TRIGGER fail_project BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT,'test'); END;")
                .execute(&mut db).await.unwrap();
            assert!(complete_task(&mut db, "later", "failed").await.is_err());
            assert_eq!(
                read_snapshot(&mut db).await.unwrap().quick_tasks[0].id,
                "later"
            );
            sqlx::query("DROP TRIGGER fail_project")
                .execute(&mut db)
                .await
                .unwrap();
            complete_task(&mut db, "later", "second").await.unwrap();
            let task: (String, String, String) = sqlx::query_as(
                "SELECT status,updated_at,completed_at FROM project_tasks WHERE id='later'",
            )
            .fetch_one(&mut db)
            .await
            .unwrap();
            assert_eq!(task, ("done".into(), "second".into(), "second".into()));
            let revision: String =
                sqlx::query_scalar("SELECT updated_at FROM projects WHERE id='p'")
                    .fetch_one(&mut db)
                    .await
                    .unwrap();
            assert_eq!(revision, "second");
        });
    }
}
