mod llm;
mod sensors;
mod store;

pub(crate) use store::HeartbeatState;

use self::{
    llm::{Client, Suggestion, Task},
    sensors::{LocalSystemSnapshot, StaleProjectHint, WorkspaceSignals},
    store::{cooled_down, timestamp, HeartbeatItem, HeartbeatKind, HeartbeatStore},
};
use crate::{
    asaba_agent, asaba_profile,
    companion_stage::PetStage,
    openai_provider::{valid_model_id, OpenAiProvider},
};
use chrono::{DateTime, TimeDelta, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{Emitter, Manager};

const BRIEF_TAG: &str = "brief_pick";
const UPDATED: &str = "asaba-heartbeat-updated";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Branch {
    Online,
    Idle,
}

fn branch(
    store: &HeartbeatStore,
    system: &LocalSystemSnapshot,
    now: DateTime<Utc>,
) -> Option<Branch> {
    if !store.enabled || !system.desktop_unlocked || system.idle_seconds == u32::MAX {
        return None;
    }
    if system.idle_seconds >= 900 && store.allows_idle(now) {
        Some(Branch::Idle)
    } else if system.idle_seconds < 120 && !system.fullscreen_busy && store.allows_bubble(now) {
        Some(Branch::Online)
    } else {
        None
    }
}

fn stalled_project(signals: &WorkspaceSignals, now: DateTime<Utc>) -> Option<&StaleProjectHint> {
    signals
        .stale_projects
        .iter()
        .find(|project| now - project.updated_at >= TimeDelta::days(3))
}

fn online_signal<'a>(
    store: &HeartbeatStore,
    system: &LocalSystemSnapshot,
    signals: &'a WorkspaceSignals,
    now: DateTime<Utc>,
) -> Option<(&'static str, Value, Option<&'a StaleProjectHint>)> {
    let stalled = stalled_project(signals, now);
    if !store.has_fired("morning")
        && (signals.latest_sleep_hours.is_some()
            || signals.weather_summary.is_some()
            || stalled.is_some())
    {
        return Some((
            "morning",
            json!({
                "sleepHours": signals.latest_sleep_hours,
                "weather": signals.weather_summary,
                "stalledProject": stalled.map(StaleProjectHint::context),
                "topAppsWithMinutes": signals.top_apps,
            }),
            stalled,
        ));
    }
    if system.uptime_hours >= 120. && !store.has_fired("uptime") {
        return Some(("uptime", json!({"uptimeHours": system.uptime_hours}), None));
    }
    if system.memory_used_percent >= 90 && !store.has_fired("memory") {
        return Some((
            "memory",
            json!({
                "memoryUsedPercent": system.memory_used_percent,
                "memoryAvailableGiB": system.memory_avail_gb,
            }),
            None,
        ));
    }
    if system.system_disk_free_gb > 0.
        && system.system_disk_free_gb < 15.
        && !store.has_fired("disk")
    {
        return Some((
            "disk",
            json!({"systemDiskFreeGiB": system.system_disk_free_gb}),
            None,
        ));
    }
    if !store.has_fired("project_change")
        && signals
            .latest_conversation
            .is_none_or(|last| now - last >= TimeDelta::minutes(90))
    {
        let project = signals.stale_projects.iter().find(|project| {
            project
                .folder_changed_at
                .is_some_and(|time| now - time <= TimeDelta::hours(2))
        })?;
        return Some(("project_change", project.context(), Some(project)));
    }
    None
}

enum IdleAction<'a> {
    Memory,
    Draft(Option<&'a StaleProjectHint>),
    Brief,
}

fn idle_action<'a>(
    app: &tauri::AppHandle,
    store: &HeartbeatStore,
    signals: &'a WorkspaceSignals,
    now: DateTime<Utc>,
) -> Option<IdleAction<'a>> {
    let since = store
        .last_memory_run_at
        .as_deref()
        .and_then(timestamp)
        .unwrap_or(now - TimeDelta::hours(24))
        .max(now - TimeDelta::hours(24));
    let new_signal = [
        signals.latest_conversation,
        signals.sleep_updated_at,
        signals
            .stale_projects
            .iter()
            .filter_map(|project| project.folder_changed_at)
            .max(),
    ]
    .into_iter()
    .flatten()
    .any(|time| time > since);
    if new_signal
        && cooled_down(&store.last_memory_run_at, now, TimeDelta::hours(4))
        && !asaba_agent::has_active_runs(app)
    {
        return Some(IdleAction::Memory);
    }

    let stalled = signals.stale_projects.iter().find(|project| {
        project.folder_changed_at.is_some() && now - project.updated_at >= TimeDelta::days(3)
    });
    if stalled.is_some() || signals.uncategorized_notes_count >= 3 {
        return Some(IdleAction::Draft(stalled));
    }
    (!store.has_fired(BRIEF_TAG) && !signals.ai_brief_items.is_empty()).then_some(IdleAction::Brief)
}

fn still_configured(current: &HeartbeatStore, original: &HeartbeatStore) -> bool {
    current.enabled
        && current.day == original.day
        && current.api_base_url == original.api_base_url
        && current.model == original.model
}

async fn idle_memory(
    app: &tauri::AppHandle,
    client: &Client,
    store: &HeartbeatStore,
    signals: &WorkspaceSignals,
    now: DateTime<Utc>,
) -> Option<HeartbeatItem> {
    let snapshot = asaba_profile::memory_snapshot(app).await.ok()?;
    let changed_projects: Vec<_> = signals
        .stale_projects
        .iter()
        .filter(|project| project.folder_changed_at.is_some())
        .map(StaleProjectHint::context)
        .collect();
    let sleep = signals
        .sleep_updated_at
        .filter(|time| now - *time <= TimeDelta::hours(24))
        .and(signals.latest_sleep_hours);
    let next = client
        .memory(json!({
            "localDate": chrono::Local::now().date_naive().to_string(),
            "memory": snapshot.markdown,
            "recentTurns": signals.recent_turns,
            "sleepHours": sleep,
            "changedProjects": changed_projects,
            "topAppsWithMinutes": signals.top_apps,
        }))
        .await?;
    if next.trim() == snapshot.markdown.trim() {
        return None;
    }
    let current = store::access(app, |_| false).await.ok()?;
    if !still_configured(&current, store)
        || !sensors::local_system().desktop_unlocked
        || asaba_agent::has_active_runs(app)
    {
        return None;
    }
    asaba_profile::write_memory_if_unchanged(app, &snapshot.revision, next)
        .await
        .ok()?
        .then(|| {
            HeartbeatItem::new(
                HeartbeatKind::MemoryUpdated,
                "刚整理了一下浅羽手账。".into(),
                "已把值得保留的近期线索整理进浅羽手账。".into(),
                None,
                None,
            )
        })
}

fn suggestion_item(
    kind: HeartbeatKind,
    result: Suggestion,
    project: Option<&StaleProjectHint>,
) -> HeartbeatItem {
    HeartbeatItem::new(
        kind,
        result.bubble_text,
        result.detail_text,
        result.prompt,
        project.map(|project| project.id.clone()),
    )
}

async fn run_idle(
    app: &tauri::AppHandle,
    store: HeartbeatStore,
    signals: WorkspaceSignals,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let Some(action) = idle_action(app, &store, &signals, now) else {
        return Ok(());
    };
    let Some(client) = Client::configured(&store).await else {
        return Ok(());
    };
    let memory = matches!(action, IdleAction::Memory);
    let brief = matches!(action, IdleAction::Brief);
    let item = match action {
        IdleAction::Memory => idle_memory(app, &client, &store, &signals, now).await,
        IdleAction::Draft(project) => client
            .suggest(
                Task::Draft,
                json!({
                    "projectWithStalledCheckpoint": project.map(StaleProjectHint::context),
                    "uncategorizedNotesCount": signals.uncategorized_notes_count,
                }),
            )
            .await
            .map(|result| suggestion_item(HeartbeatKind::DraftSuggestion, result, project)),
        IdleAction::Brief => {
            let (profile, memory) = futures_util::future::try_join(
                asaba_profile::profile(app),
                asaba_profile::memory_snapshot(app),
            )
            .await?;
            client
                .suggest(
                    Task::Brief,
                    json!({
                        "profile": profile,
                        "memory": memory.markdown,
                        "cachedItems": signals.ai_brief_items,
                    }),
                )
                .await
                .map(|result| suggestion_item(HeartbeatKind::BriefPick, result, None))
        }
    };
    let finished_at = Utc::now().to_rfc3339();
    store::access(app, move |current| {
        if !still_configured(current, &store) {
            return false;
        }
        current.idle_count_today += 1;
        current.last_idle_at = Some(finished_at.clone());
        if memory {
            current.last_memory_run_at = Some(finished_at);
        }
        if let Some(item) = item {
            if brief {
                current.fired_tags_today.push(BRIEF_TAG.into());
            }
            current.add(item);
        }
        true
    })
    .await?;
    let _ = app.emit_to("main", UPDATED, ());
    Ok(())
}

async fn online_available(app: &tauri::AppHandle, store: &HeartbeatStore) -> bool {
    if branch(store, &sensors::local_system(), Utc::now()) != Some(Branch::Online)
        || app.state::<PetStage>().blocks_heartbeat()
    {
        return false;
    }
    match sensors::connect(app).await {
        Some(mut db) => !sensors::focus_active(&mut db).await,
        None => false,
    }
}

async fn run_online(
    app: &tauri::AppHandle,
    store: HeartbeatStore,
    system: LocalSystemSnapshot,
    signals: WorkspaceSignals,
    now: DateTime<Utc>,
) -> Result<(), String> {
    if signals.focus_active {
        return Ok(());
    }
    let Some((tag, data, project)) = online_signal(&store, &system, &signals, now) else {
        return Ok(());
    };
    let Some(client) = Client::configured(&store).await else {
        return Ok(());
    };
    let kind = if tag == "morning" {
        HeartbeatKind::Morning
    } else {
        HeartbeatKind::SystemNudge
    };
    let result = client
        .suggest(Task::Bubble, json!({"trigger":tag,"signals":data}))
        .await;
    let item = match result {
        Some(result) if online_available(app, &store).await => {
            Some(suggestion_item(kind, result, project))
        }
        _ => None,
    };
    let bubble = item.clone();
    let updated = store::access(app, move |current| {
        if !still_configured(current, &store) || current.has_fired(tag) {
            return false;
        }
        current.fired_tags_today.push(tag.into());
        if let Some(item) = item {
            current.bubble_count_today += 1;
            current.last_bubble_at = Some(Utc::now().to_rfc3339());
            current.add(item);
        }
        true
    })
    .await?;
    if let Some(bubble) =
        bubble.filter(|item| updated.inbox.iter().any(|stored| stored.id == item.id))
    {
        let _ = app.emit_to("main", UPDATED, ());
        let stage = app.state::<PetStage>();
        if stage.is_visible() && !stage.blocks_heartbeat() {
            let _ = app.emit_to("companion", "asaba-heartbeat-bubble", bubble);
        }
    }
    Ok(())
}

async fn tick(app: &tauri::AppHandle) -> Result<(), String> {
    let store = store::access(app, |_| false).await?;
    if !store.enabled {
        return Ok(());
    }
    let now = Utc::now();
    let system = sensors::local_system();
    if let Ok(mut snapshot) = app.state::<HeartbeatState>().snapshot.lock() {
        *snapshot = Some(system.clone());
    }
    match branch(&store, &system, now) {
        Some(Branch::Idle) => {
            let signals = sensors::workspace(app, now, true, !store.has_fired(BRIEF_TAG)).await;
            run_idle(app, store, signals, now).await?;
        }
        Some(Branch::Online) if !app.state::<PetStage>().blocks_heartbeat() => {
            let signals = sensors::workspace(app, now, false, false).await;
            run_online(app, store, system, signals, now).await?;
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn start(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut timer = tokio::time::interval_at(
            tokio::time::Instant::now() + Duration::from_secs(45),
            Duration::from_secs(60),
        );
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let _ = tick(&app).await;
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HeartbeatStatusView {
    enabled: bool,
    inbox: Vec<HeartbeatItem>,
    bubble_count_today: u32,
    idle_count_today: u32,
    uptime_hours: f64,
    memory_used_percent: u32,
    system_disk_free_gb: f64,
}

fn status_view(app: &tauri::AppHandle, store: HeartbeatStore) -> HeartbeatStatusView {
    let system = app
        .state::<HeartbeatState>()
        .snapshot
        .lock()
        .ok()
        .and_then(|snapshot| snapshot.clone())
        .unwrap_or_else(sensors::local_system);
    HeartbeatStatusView {
        enabled: store.enabled,
        inbox: store
            .inbox
            .into_iter()
            .filter(|item| !item.dismissed)
            .collect(),
        bubble_count_today: store.bubble_count_today,
        idle_count_today: store.idle_count_today,
        uptime_hours: system.uptime_hours,
        memory_used_percent: system.memory_used_percent,
        system_disk_free_gb: system.system_disk_free_gb,
    }
}

fn allow_main(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("请在主台设置浅羽心跳。".into())
    }
}

#[tauri::command]
pub(crate) async fn asaba_heartbeat_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<HeartbeatStatusView, String> {
    asaba_agent::allow_window(window.label())?;
    Ok(status_view(&app, store::access(&app, |_| false).await?))
}

#[tauri::command]
pub(crate) async fn asaba_heartbeat_set_enabled(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<HeartbeatStatusView, String> {
    allow_main(&window)?;
    let store = store::access(&app, move |store| {
        let changed = store.enabled != enabled;
        store.enabled = enabled;
        changed
    })
    .await?;
    let _ = app.emit_to("main", UPDATED, ());
    Ok(status_view(&app, store))
}

#[tauri::command]
pub(crate) async fn asaba_heartbeat_dismiss(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    item_id: String,
) -> Result<(), String> {
    asaba_agent::allow_window(window.label())?;
    store::access(&app, move |store| {
        let Some(item) = store
            .inbox
            .iter_mut()
            .find(|item| item.id == item_id && !item.dismissed)
        else {
            return false;
        };
        item.dismissed = true;
        true
    })
    .await?;
    let _ = app.emit_to("main", UPDATED, ());
    Ok(())
}

#[tauri::command]
pub(crate) async fn asaba_heartbeat_sync_provider(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    api_base_url: String,
    model: Option<String>,
) -> Result<(), String> {
    allow_main(&window)?;
    let provider = OpenAiProvider::parse(Some(&api_base_url))?;
    let model = model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty());
    if model.is_some_and(|model| !valid_model_id(model)) {
        return Err("模型 ID 无效。".into());
    }
    let model = model.map(str::to_owned);
    let base = Some(provider.base_url().to_owned());
    store::access(&app, move |store| {
        let changed = store.api_base_url != base || store.model != model;
        store.api_base_url = base;
        store.model = model;
        changed
    })
    .await?;
    Ok(())
}
