use chrono::Local;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqliteConnection};
use std::{sync::Arc, time::Duration};
use tauri::{Emitter, Listener, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_sql::DbInstances;

const HEALTH_REMINDER_KEY: &str = "workspace_health_reminder_v1";
const HEALTH_REMINDER_LAST_DATE_KEY: &str = "workspace_health_reminder_last_date_v3";
const HEALTH_REMINDER_PENDING_KEY: &str = "workspace_health_reminder_pending_v1";

#[derive(Deserialize)]
struct HealthReminderPreferences {
    #[serde(default)]
    enabled: bool,
    #[serde(default = "default_reminder_time")]
    time: String,
}

impl HealthReminderPreferences {
    fn due(&self, time: &str) -> bool {
        self.enabled && valid_reminder_time(&self.time) && time >= self.time.as_str()
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HealthReminderPayload {
    body: String,
}

#[derive(Deserialize, Serialize)]
struct PendingHealthReminder {
    date: String,
    body: String,
}

pub(crate) fn start_health_reminder_monitor(app: tauri::AppHandle) {
    let changed = Arc::new(tokio::sync::Notify::new());
    let wake = changed.clone();
    app.listen("health-reminder-preferences-changed", move |_| wake.notify_one());
    tauri::async_runtime::spawn(async move {
        // The frontend creates and migrates the local database during startup.
        tokio::time::sleep(Duration::from_secs(10)).await;
        let mut completed = None;
        let mut cached_day = None;
        let mut preferences = None;
        loop {
            let now = Local::now();
            let day = now.date_naive();
            if cached_day != Some(day) {
                preferences = None;
                cached_day = Some(day);
            }
            if completed != Some(day) {
                match check_health_reminder(&app, &mut preferences, now).await {
                    Ok(true) => completed = Some(day),
                    Ok(false) => {}
                    Err(error) => eprintln!("[health-reminder] {error}"),
                }
            }
            if tokio::time::timeout(Duration::from_secs(60), changed.notified())
                .await
                .is_ok()
            {
                preferences = None;
            }
        }
    });
}

async fn check_health_reminder(
    app: &tauri::AppHandle,
    preferences: &mut Option<HealthReminderPreferences>,
    now: chrono::DateTime<Local>,
) -> Result<bool, String> {
    let time = now.format("%H:%M").to_string();
    if preferences.as_ref().is_some_and(|value| !value.due(&time)) {
        return Ok(false);
    }
    let databases = app.state::<DbInstances>();
    let Some(mut connection) = crate::database::acquire(&databases)
        .await
        .map_err(|error| format!("无法读取提醒资料库：{error}"))?
    else {
        return Ok(false);
    };
    let value = sqlx::query_scalar::<_, String>("SELECT value FROM app_meta WHERE key = ? LIMIT 1")
        .bind(HEALTH_REMINDER_KEY)
        .fetch_optional(&mut *connection)
        .await
        .map_err(|error| format!("无法读取提醒设置：{error}"))?;
    let value = value
        .and_then(|json| serde_json::from_str::<HealthReminderPreferences>(&json).ok())
        .unwrap_or_else(|| HealthReminderPreferences {
            enabled: false,
            time: default_reminder_time(),
        });
    let due = value.due(&time);
    *preferences = Some(value);
    if !due {
        return Ok(false);
    }
    let today = now.format("%Y-%m-%d").to_string();
    let last_date = sqlx::query("SELECT value FROM app_meta WHERE key = ? LIMIT 1")
        .bind(HEALTH_REMINDER_LAST_DATE_KEY)
        .fetch_optional(&mut *connection)
        .await
        .map_err(|error| format!("无法读取提醒状态：{error}"))?
        .and_then(|row| row.try_get::<String, _>("value").ok());
    if last_date.as_deref() == Some(today.as_str()) {
        return Ok(true);
    }

    let row = sqlx::query(
        "SELECT sleep_minutes, sleep_start, sleep_end, steps, activity_minutes, activity_note \
         FROM health_daily_logs WHERE log_date = ? LIMIT 1",
    )
    .bind(&today)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|error| format!("无法读取今日健康记录：{error}"))?;
    let (sleep_missing, activity_missing) = missing_items(row.as_ref());

    if !sleep_missing && !activity_missing {
        clear_pending_reminder(&mut connection).await?;
        save_last_reminder_date(&mut connection, &today).await?;
        return Ok(true);
    }
    let body = reminder_body(sleep_missing, activity_missing);
    save_pending_reminder(&mut connection, &today, body).await?;
    dispatch_health_reminder(app, body)?;
    save_last_reminder_date(&mut connection, &today).await?;
    Ok(true)
}

async fn save_pending_reminder(
    connection: &mut SqliteConnection,
    today: &str,
    body: &str,
) -> Result<(), String> {
    let value = serde_json::to_string(&PendingHealthReminder {
        date: today.to_string(),
        body: body.to_string(),
    })
    .map_err(|error| format!("无法准备健康提醒：{error}"))?;
    sqlx::query(
        "INSERT INTO app_meta(key, value) VALUES(?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(HEALTH_REMINDER_PENDING_KEY)
    .bind(value)
    .execute(connection)
    .await
    .map_err(|error| format!("无法保存待显示的健康提醒：{error}"))?;
    Ok(())
}

async fn clear_pending_reminder(connection: &mut SqliteConnection) -> Result<(), String> {
    sqlx::query("DELETE FROM app_meta WHERE key = ?")
        .bind(HEALTH_REMINDER_PENDING_KEY)
        .execute(connection)
        .await
        .map_err(|error| format!("无法清理待显示的健康提醒：{error}"))?;
    Ok(())
}

async fn save_last_reminder_date(
    connection: &mut SqliteConnection,
    today: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO app_meta(key, value) VALUES(?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(HEALTH_REMINDER_LAST_DATE_KEY)
    .bind(today)
    .execute(connection)
    .await
    .map_err(|error| format!("无法保存提醒状态：{error}"))?;
    Ok(())
}

fn dispatch_health_reminder(app: &tauri::AppHandle, body: &str) -> Result<(), String> {
    // Windows development builds and disabled OS notification centers can silently
    // discard a native toast. Always pair it with an actionable in-app prompt.
    #[cfg(windows)]
    crate::developer_mode::record("health_reminder");
    crate::reveal_main_window(app)?;
    app.emit(
        "health-reminder-due",
        HealthReminderPayload {
            body: body.to_string(),
        },
    )
    .map_err(|error| format!("无法显示应用内健康提醒：{error}"))?;
    let notification = app
        .notification()
        .builder()
        .title("今晚的健康记录")
        .body(body)
        .show();
    #[cfg(windows)]
    crate::developer_mode::record(if notification.is_ok() {
        "notification_queued"
    } else {
        "notification_request_failed"
    });
    #[cfg(not(windows))]
    let _ = notification;
    Ok(())
}

#[tauri::command]
pub(crate) fn test_health_reminder(app: tauri::AppHandle) -> Result<(), String> {
    dispatch_health_reminder(
        &app,
        "测试提醒已送达。正式提醒只会在睡眠或活动数据缺失时出现。",
    )
}

#[tauri::command]
pub(crate) async fn take_pending_health_reminder(
    app: tauri::AppHandle,
) -> Result<Option<HealthReminderPayload>, String> {
    let databases = app.state::<DbInstances>();
    let Some(mut connection) = crate::database::acquire(&databases)
        .await
        .map_err(|error| format!("无法读取提醒资料库：{error}"))?
    else {
        return Ok(None);
    };
    let pending_json = sqlx::query("SELECT value FROM app_meta WHERE key = ? LIMIT 1")
        .bind(HEALTH_REMINDER_PENDING_KEY)
        .fetch_optional(&mut *connection)
        .await
        .map_err(|error| format!("无法读取待显示的健康提醒：{error}"))?
        .and_then(|row| row.try_get::<String, _>("value").ok());
    let Some(pending_json) = pending_json else {
        return Ok(None);
    };
    clear_pending_reminder(&mut connection).await?;
    let pending = serde_json::from_str::<PendingHealthReminder>(&pending_json)
        .map_err(|error| format!("无法解析待显示的健康提醒：{error}"))?;
    let today = Local::now().format("%Y-%m-%d").to_string();
    if pending.date != today {
        return Ok(None);
    }
    let row = sqlx::query(
        "SELECT sleep_minutes, sleep_start, sleep_end, steps, activity_minutes, activity_note \
         FROM health_daily_logs WHERE log_date = ? LIMIT 1",
    )
    .bind(&today)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|error| format!("无法复核今日健康记录：{error}"))?;
    let (sleep_missing, activity_missing) = missing_items(row.as_ref());
    if !sleep_missing && !activity_missing {
        return Ok(None);
    }
    Ok(Some(HealthReminderPayload { body: pending.body }))
}

fn missing_items(row: Option<&sqlx::sqlite::SqliteRow>) -> (bool, bool) {
    let Some(row) = row else {
        return (true, true);
    };
    let sleep_minutes = row
        .try_get::<Option<i64>, _>("sleep_minutes")
        .ok()
        .flatten();
    let sleep_start = row.try_get::<String, _>("sleep_start").unwrap_or_default();
    let sleep_end = row.try_get::<String, _>("sleep_end").unwrap_or_default();
    let steps = row.try_get::<Option<i64>, _>("steps").ok().flatten();
    let activity_minutes = row
        .try_get::<Option<i64>, _>("activity_minutes")
        .ok()
        .flatten();
    let activity_note = row
        .try_get::<String, _>("activity_note")
        .unwrap_or_default();
    (
        sleep_minutes.is_none() && (sleep_start.is_empty() || sleep_end.is_empty()),
        steps.is_none() && activity_minutes.is_none() && activity_note.trim().is_empty(),
    )
}

fn reminder_body(sleep_missing: bool, activity_missing: bool) -> &'static str {
    match (sleep_missing, activity_missing) {
        (true, true) => "今天的睡眠和活动还没补全。现在花一分钟记录一下吧。",
        (true, false) => "今天的睡眠信息还没补全。现在花一分钟记录一下吧。",
        (false, true) => "今天的步数或运动量还没记录。现在花一分钟补上吧。",
        (false, false) => "今天的健康记录已经完成。",
    }
}

fn valid_reminder_time(value: &str) -> bool {
    let mut parts = value.split(':');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(hour), Some(minute), None)
            if hour.len() == 2
                && minute.len() == 2
                && hour.parse::<u8>().is_ok_and(|value| value < 24)
                && minute.parse::<u8>().is_ok_and(|value| value < 60)
    )
}

fn default_reminder_time() -> String {
    "22:00".into()
}

#[cfg(test)]
mod tests {
    use super::{reminder_body, valid_reminder_time};
    use crate::database::acquire;
    use sqlx::sqlite::SqlitePoolOptions;
    use tauri_plugin_sql::{DbInstances, DbPool};

    #[test]
    fn polling_reuses_the_loaded_pool_and_skips_it_after_close() {
        tauri::async_runtime::block_on(async {
            let databases = DbInstances::default();
            assert!(acquire(&databases).await.unwrap().is_none());

            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            databases
                .0
                .write()
                .await
                .insert("sqlite:mind-garden.db".into(), DbPool::Sqlite(pool.clone()));
            sqlx::query("CREATE TEMP TABLE reminder_poll_probe (id INTEGER)")
                .execute(&pool)
                .await
                .unwrap();

            for _ in 0..10 {
                let mut connection = acquire(&databases).await.unwrap().unwrap();
                let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM reminder_poll_probe")
                    .fetch_one(&mut *connection)
                    .await
                    .unwrap();
                assert_eq!(rows, 0);
            }

            pool.close().await;
            assert!(acquire(&databases).await.unwrap().is_none());
        });
    }

    #[test]
    fn validates_twenty_four_hour_times() {
        assert!(valid_reminder_time("22:00"));
        assert!(valid_reminder_time("00:05"));
        assert!(!valid_reminder_time("24:00"));
        assert!(!valid_reminder_time("9:30"));
    }

    #[test]
    fn describes_only_missing_health_items() {
        assert!(reminder_body(true, true).contains("睡眠和活动"));
        assert!(reminder_body(true, false).contains("睡眠信息"));
        assert!(reminder_body(false, true).contains("步数或运动量"));
    }
}
