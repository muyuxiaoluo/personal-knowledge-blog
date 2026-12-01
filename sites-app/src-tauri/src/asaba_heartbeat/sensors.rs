use super::store::timestamp;
use crate::{asaba, asaba_profile, companion_codex::clip, companion_worker, database};
use chrono::{DateTime, Local, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{pool::PoolConnection, Sqlite, SqliteConnection};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocalSystemSnapshot {
    pub(super) uptime_hours: f64,
    pub(super) memory_used_percent: u32,
    pub(super) memory_avail_gb: f64,
    pub(super) system_disk_free_gb: f64,
    pub(super) idle_seconds: u32,
    pub(super) desktop_unlocked: bool,
    pub(super) fullscreen_busy: bool,
}

#[cfg(windows)]
pub(super) fn local_system() -> LocalSystemSnapshot {
    use windows_sys::Win32::{
        Storage::FileSystem::GetDiskFreeSpaceExW,
        System::SystemInformation::{GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX},
    };
    const GIB: f64 = (1024_u64 * 1024 * 1024) as f64;
    let mut memory = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    let has_memory = unsafe { GlobalMemoryStatusEx(&mut memory) != 0 };
    let drive: Vec<u16> = format!(
        "{}\\\0",
        std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into())
    )
    .encode_utf16()
    .collect();
    let mut free = 0;
    let has_disk = unsafe {
        GetDiskFreeSpaceExW(
            drive.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) != 0
    };
    LocalSystemSnapshot {
        uptime_hours: unsafe { GetTickCount64() } as f64 / 3_600_000.,
        memory_used_percent: if has_memory { memory.dwMemoryLoad } else { 0 },
        memory_avail_gb: if has_memory {
            memory.ullAvailPhys as f64 / GIB
        } else {
            0.
        },
        system_disk_free_gb: if has_disk { free as f64 / GIB } else { 0. },
        idle_seconds: crate::work_observer_screen::input_idle_seconds(),
        desktop_unlocked: crate::work_observer_screen::desktop_available(),
        fullscreen_busy: crate::companion_stage::foreground_blocks_walk(),
    }
}

#[cfg(not(windows))]
pub(super) fn local_system() -> LocalSystemSnapshot {
    LocalSystemSnapshot::default()
}

#[derive(Debug)]
pub(super) struct StaleProjectHint {
    pub(super) id: String,
    pub(super) title: String,
    workspace_kind: String,
    checkpoint: String,
    pub(super) updated_at: DateTime<Utc>,
    pub(super) folder_changed_at: Option<DateTime<Utc>>,
}

impl StaleProjectHint {
    pub(super) fn context(&self) -> Value {
        serde_json::json!({
            "title": self.title,
            "workspaceKind": self.workspace_kind,
            "checkpoint": self.checkpoint,
            "updatedAt": self.updated_at.to_rfc3339(),
            "folderChangedAt": self.folder_changed_at.map(|time| time.to_rfc3339()),
        })
    }
}

#[derive(Default)]
pub(super) struct WorkspaceSignals {
    pub(super) focus_active: bool,
    pub(super) uncategorized_notes_count: usize,
    pub(super) stale_projects: Vec<StaleProjectHint>,
    pub(super) latest_sleep_hours: Option<f64>,
    pub(super) sleep_updated_at: Option<DateTime<Utc>>,
    pub(super) weather_summary: Option<String>,
    pub(super) ai_brief_items: Vec<(String, String)>,
    pub(super) top_apps: Vec<(String, u64)>,
    pub(super) latest_conversation: Option<DateTime<Utc>>,
    pub(super) recent_turns: Vec<String>,
}

pub(super) async fn connect(app: &tauri::AppHandle) -> Option<PoolConnection<Sqlite>> {
    database::acquire(&app.state::<tauri_plugin_sql::DbInstances>())
        .await
        .ok()
        .flatten()
}

pub(super) async fn focus_active(db: &mut SqliteConnection) -> bool {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM focus_sessions WHERE ended_at IS NULL)")
        .fetch_one(db)
        .await
        .unwrap_or(true)
}

async fn recent_sleep(
    db: &mut SqliteConnection,
    today: chrono::NaiveDate,
) -> Option<(f64, Option<DateTime<Utc>>)> {
    let row: (i64, String) = sqlx::query_as(
        "SELECT sleep_minutes, updated_at FROM health_daily_logs
         WHERE log_date BETWEEN date(?, '-1 day') AND ? AND sleep_minutes BETWEEN 1 AND 1440
         ORDER BY log_date DESC LIMIT 1",
    )
    .bind(today.to_string())
    .bind(today.to_string())
    .fetch_optional(db)
    .await
    .ok()??;
    Some((row.0 as f64 / 60., timestamp(&row.1)))
}

async fn cache(db: &mut SqliteConnection, key: &str) -> Option<Value> {
    let raw: String = sqlx::query_scalar(
        "SELECT payload_json FROM dashboard_cache WHERE cache_key=? AND length(payload_json)<=1048576",
    )
    .bind(key)
    .fetch_optional(db)
    .await
    .ok()??;
    serde_json::from_str(&raw).ok()
}

async fn cached_weather(db: &mut SqliteConnection, day: &str) -> Option<String> {
    let (latitude, longitude): (f64, f64) = sqlx::query_as(
        "SELECT latitude,longitude FROM dashboard_preferences
         WHERE id=1 AND weather_enabled=1 AND latitude IS NOT NULL AND longitude IS NOT NULL",
    )
    .fetch_optional(&mut *db)
    .await
    .ok()??;
    let data = cache(db, &format!("weather:{latitude:.4}:{longitude:.4}")).await?;
    let today = data["daily"]
        .as_array()?
        .iter()
        .find(|value| value["date"] == day)?;
    Some(format!(
        "今日气温 {:.0}–{:.0}℃，降水概率最高 {:.0}%",
        today["temperatureMin"].as_f64()?,
        today["temperatureMax"].as_f64()?,
        today["precipitationProbabilityMax"].as_f64()?,
    ))
}

async fn cached_brief(db: &mut SqliteConnection, now: DateTime<Utc>) -> Vec<(String, String)> {
    let Some(data) = cache(db, "aihot:brief").await else {
        return Vec::new();
    };
    data["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let published = timestamp(item["publishedAt"].as_str()?)?;
            if published > now || now - published > TimeDelta::hours(24) {
                return None;
            }
            let title = item["title"].as_str()?.trim();
            let summary = item["summary"].as_str()?.trim();
            (!title.is_empty() && !summary.is_empty())
                .then(|| (clip(title, 120), clip(summary, 240)))
        })
        .take(12)
        .collect()
}

async fn unclassified_notes(db: &mut SqliteConnection) -> usize {
    // Match the precedence in asabaNoteTaxonomy.ts, including legacy aliases.
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM articles WHERE deleted_at IS NULL AND CASE
          WHEN trim(category) = 'unclassified' THEN 1
          WHEN trim(category) = 'sources' THEN 0
          WHEN trim(category) IN ('knowledge','practice','reflection') THEN branch = '待分类'
          WHEN collection = 'sources' OR type = '外部资料' THEN 0
          WHEN branch = '待分类' THEN 1
          WHEN trim(category) IN ('learning','科研','学习','systems','career','工具','产品','项目档案',
            'creative','life','wellbeing','relationships','interests') THEN 0
          ELSE 1 END",
    )
    .fetch_one(db)
    .await
    .unwrap_or(0);
    count as usize
}

#[derive(Default, Deserialize)]
struct Sessions {
    runs: Vec<SessionRun>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRun {
    status: String,
    input: String,
    assistant_text: String,
    updated_at: String,
}

fn session_activity(
    app: &tauri::AppHandle,
    now: DateTime<Utc>,
    include_turns: bool,
) -> (Option<DateTime<Utc>>, Vec<String>) {
    let Ok(sessions) = asaba_profile::read_sessions::<Sessions>(app) else {
        return (None, Vec::new());
    };
    let mut completed: Vec<_> = sessions
        .runs
        .into_iter()
        .filter_map(|run| {
            let time = timestamp(&run.updated_at)?;
            (run.status == "completed" && time <= now).then_some((time, run))
        })
        .collect();
    completed.sort_unstable_by_key(|(time, _)| std::cmp::Reverse(*time));
    let latest = completed.first().map(|(time, _)| *time);
    let turns = if include_turns {
        completed
            .into_iter()
            .take_while(|(time, _)| now - time <= TimeDelta::hours(24))
            .take(4)
            .map(|(_, run)| {
                format!(
                    "问：{}\n答：{}",
                    clip(&run.input, 100),
                    clip(&run.assistant_text, 135)
                )
            })
            .collect()
    } else {
        Vec::new()
    };
    (latest, turns)
}

fn latest_folder_change(
    roots: &[String],
    since: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    fn walk(
        dir: &Path,
        depth: u8,
        remaining: &mut usize,
        deadline: Instant,
        since: DateTime<Utc>,
        now: DateTime<Utc>,
        latest: &mut Option<DateTime<Utc>>,
    ) {
        if *remaining == 0 || Instant::now() >= deadline {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries {
            if *remaining == 0 || Instant::now() >= deadline {
                break;
            }
            *remaining -= 1;
            let Ok(entry) = entry else { continue };
            let name = entry.file_name();
            if [".git", "node_modules", "target"]
                .iter()
                .any(|skip| name.to_string_lossy().eq_ignore_ascii_case(skip))
            {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if metadata.is_symlink() {
                continue;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    continue;
                }
            }
            if metadata.is_dir() && depth < 3 {
                walk(
                    &entry.path(),
                    depth + 1,
                    remaining,
                    deadline,
                    since,
                    now,
                    latest,
                );
            } else if metadata.is_file() {
                let Ok(modified) = metadata.modified() else {
                    continue;
                };
                let modified = DateTime::<Utc>::from(modified);
                if modified > since
                    && modified <= now
                    && latest.is_none_or(|previous| modified > previous)
                {
                    *latest = Some(modified);
                }
            }
        }
    }

    let deadline = Instant::now() + Duration::from_millis(20);
    let mut remaining = 200;
    let mut latest = None;
    for root in roots {
        walk(
            Path::new(root),
            1,
            &mut remaining,
            deadline,
            since,
            now,
            &mut latest,
        );
    }
    latest
}

async fn active_projects(
    db: &mut SqliteConnection,
    bindings: &HashMap<String, Vec<String>>,
) -> Vec<StaleProjectHint> {
    let bound_ids =
        serde_json::to_string(&bindings.keys().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
    let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT id,substr(title,1,120),workspace_kind,substr(checkpoint,1,240),updated_at
         FROM projects WHERE status='active' AND is_draft=0
         ORDER BY id NOT IN (SELECT value FROM json_each(?)), updated_at, id LIMIT 3",
    )
    .bind(bound_ids)
    .fetch_all(db)
    .await
    .unwrap_or_default();
    rows.into_iter()
        .filter_map(|(id, title, workspace_kind, checkpoint, updated_at)| {
            Some(StaleProjectHint {
                id,
                title,
                workspace_kind,
                checkpoint,
                updated_at: timestamp(&updated_at)?,
                folder_changed_at: None,
            })
        })
        .collect()
}

pub(super) async fn workspace(
    app: &tauri::AppHandle,
    now: DateTime<Utc>,
    idle: bool,
    include_brief: bool,
) -> WorkspaceSignals {
    let handle = app.clone();
    let bindings = tauri::async_runtime::spawn_blocking(move || {
        companion_worker::bound_repositories(&handle).unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    let mut signals = WorkspaceSignals {
        focus_active: true,
        ..Default::default()
    };
    if let Some(mut db) = connect(app).await {
        let today = now.with_timezone(&Local).date_naive();
        signals.focus_active = focus_active(&mut db).await;
        if !idle && signals.focus_active {
            return signals;
        }
        if let Some((hours, updated_at)) = recent_sleep(&mut db, today).await {
            signals.latest_sleep_hours = Some(hours);
            signals.sleep_updated_at = updated_at;
        }
        signals.stale_projects = active_projects(&mut db, &bindings).await;
        if idle {
            signals.uncategorized_notes_count = unclassified_notes(&mut db).await;
            if include_brief {
                signals.ai_brief_items = cached_brief(&mut db, now).await;
            }
        } else {
            signals.weather_summary = cached_weather(&mut db, &today.to_string()).await;
        }
    } else if !idle {
        return signals;
    }

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for project in &mut signals.stale_projects {
            if let Some(folders) = bindings.get(&project.id) {
                let since = project.updated_at.max(now - TimeDelta::hours(24));
                project.folder_changed_at = latest_folder_change(folders, since, now);
            }
        }
        (signals.latest_conversation, signals.recent_turns) = session_activity(&app, now, idle);
        if let Ok(timeline) = asaba::window_timeline(&app) {
            if timeline.enabled && timeline.supported {
                signals.top_apps = timeline
                    .applications
                    .into_iter()
                    .take(2)
                    .map(|entry| (clip(&entry.application, 60), entry.seconds / 60))
                    .collect();
            }
        }
        signals
    })
    .await
    .unwrap_or_else(|_| WorkspaceSignals {
        focus_active: true,
        ..Default::default()
    })
}
