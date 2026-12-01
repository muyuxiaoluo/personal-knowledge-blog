use crate::{asaba_profile, companion_codex::clip, database};
use serde_json::{json, Value};
use tauri::Manager;

const MAX_SNAPSHOT_BYTES: usize = 64 * 1024;

fn fit(profile: &str, projects: Vec<Value>, actions: Vec<Value>, notes: Vec<String>) -> Value {
    let mut snapshot = json!({
        "profileSummary": clip(profile.trim(), 1800),
        "projects": projects,
        "actions": actions,
        "recentNoteTitles": notes,
    });
    while serde_json::to_vec(&snapshot)
        .expect("mobile snapshot is JSON")
        .len()
        >= MAX_SNAPSHOT_BYTES
    {
        let key = ["projects", "actions", "recentNoteTitles"]
            .into_iter()
            .filter(|key| {
                snapshot[key]
                    .as_array()
                    .is_some_and(|rows| !rows.is_empty())
            })
            .max_by_key(|key| {
                snapshot[*key]
                    .as_array()
                    .and_then(|rows| rows.last())
                    .map_or(0, |value| value.to_string().len())
            })
            .expect("profile alone fits in the mobile snapshot");
        snapshot[key]
            .as_array_mut()
            .expect("snapshot collection")
            .pop();
    }
    snapshot
}

pub(super) async fn build(app: &tauri::AppHandle) -> Result<Value, String> {
    let profile = asaba_profile::profile(app).await?;
    let mut db = database::acquire(&app.state::<tauri_plugin_sql::DbInstances>())
        .await
        .map_err(|_| "本机资料库暂不可用。")?
        .ok_or("请先打开本机工作台。")?;
    let projects: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT substr(title,1,120), workspace_kind, substr(coalesce(checkpoint,''),1,400),
         CAST(max(0,julianday('now')-coalesce(julianday(updated_at),julianday('now'))) AS INTEGER)
         FROM projects WHERE status='active' AND is_draft=0 ORDER BY updated_at DESC,id LIMIT 30",
    )
    .fetch_all(&mut *db)
    .await
    .map_err(|_| "无法读取随身快照的进行中项目。")?;
    let actions: Vec<(String, String)> = sqlx::query_as(
        "SELECT substr(title,1,120), due_date FROM project_tasks
         WHERE project_id IS NULL AND deleted_at IS NULL AND status != 'done'
         ORDER BY CASE WHEN due_date='' THEN 1 ELSE 0 END,due_date,sort_order,id LIMIT 30",
    )
    .fetch_all(&mut *db)
    .await
    .map_err(|_| "无法读取随身快照的独立行动。")?;
    let notes: Vec<String> = sqlx::query_scalar(
        "SELECT substr(title,1,120) FROM articles WHERE collection='notes' AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 20"
    ).fetch_all(&mut *db).await.map_err(|_| "无法读取随身快照的笔记标题。")?;
    Ok(fit(
        &profile,
        projects.into_iter().map(|(title, workspace_kind, checkpoint, stale_days)|
            json!({"title":title,"workspaceKind":workspace_kind,"checkpoint":checkpoint,"staleDays":stale_days})).collect(),
        actions.into_iter().map(|(title, due_date)| json!({"title":title,"dueDate":due_date})).collect(),
        notes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_fits_utf8_limit_and_preserves_newest_rows() {
        let first = json!({"title":"优先保留的项目","checkpoint":"字".repeat(600)});
        let mut projects = vec![first.clone()];
        projects
            .extend((0..80).map(|i| json!({"title":i.to_string(),"checkpoint":"段".repeat(500)})));
        let result = fit(
            &"档".repeat(40_000),
            projects,
            vec![json!({"title":"顺手处理"})],
            vec!["笔记".into()],
        );
        assert!(serde_json::to_vec(&result).unwrap().len() < MAX_SNAPSHOT_BYTES);
        assert_eq!(result["projects"][0], first);
        assert!(result["projects"].as_array().unwrap().len() < 81);
        assert_eq!(result["actions"][0]["title"], "顺手处理");
        assert_eq!(result["recentNoteTitles"][0], "笔记");
        assert_eq!(
            result["profileSummary"].as_str().unwrap().chars().count(),
            1800
        );
    }
}
