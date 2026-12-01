use crate::{asaba, asaba_profile};
use chrono::{DateTime, Local, NaiveDate, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::Manager;
use uuid::Uuid;

const MAX_STORE_BYTES: u64 = 256 * 1024;
pub(super) const BUBBLE_LIMIT: u32 = 3;
pub(super) const IDLE_LIMIT: u32 = 2;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct HeartbeatStore {
    pub(super) enabled: bool,
    pub(super) api_base_url: Option<String>,
    pub(super) model: Option<String>,
    pub(super) day: String,
    pub(super) bubble_count_today: u32,
    pub(super) idle_count_today: u32,
    pub(super) last_bubble_at: Option<String>,
    pub(super) last_idle_at: Option<String>,
    pub(super) fired_tags_today: Vec<String>,
    pub(super) last_memory_run_at: Option<String>,
    pub(super) inbox: Vec<HeartbeatItem>,
}

impl Default for HeartbeatStore {
    fn default() -> Self {
        Self {
            enabled: true,
            api_base_url: None,
            model: None,
            day: String::new(),
            bubble_count_today: 0,
            idle_count_today: 0,
            last_bubble_at: None,
            last_idle_at: None,
            fired_tags_today: Vec::new(),
            last_memory_run_at: None,
            inbox: Vec::new(),
        }
    }
}

impl HeartbeatStore {
    fn roll_day(&mut self, day: NaiveDate) -> bool {
        let day = day.to_string();
        if self.day == day {
            return false;
        }
        self.day = day;
        self.bubble_count_today = 0;
        self.idle_count_today = 0;
        self.fired_tags_today.clear();
        true
    }

    pub(super) fn allows_bubble(&self, now: DateTime<Utc>) -> bool {
        self.bubble_count_today < BUBBLE_LIMIT
            && cooled_down(&self.last_bubble_at, now, TimeDelta::minutes(90))
    }

    pub(super) fn allows_idle(&self, now: DateTime<Utc>) -> bool {
        self.idle_count_today < IDLE_LIMIT
            && cooled_down(&self.last_idle_at, now, TimeDelta::minutes(120))
    }

    pub(super) fn has_fired(&self, tag: &str) -> bool {
        self.fired_tags_today.iter().any(|seen| seen == tag)
    }

    pub(super) fn add(&mut self, item: HeartbeatItem) {
        self.inbox.insert(0, item);
        self.inbox.truncate(12);
    }
}

pub(super) fn timestamp(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|value| value.with_timezone(&Utc))
}

pub(super) fn cooled_down(last: &Option<String>, now: DateTime<Utc>, cooldown: TimeDelta) -> bool {
    last.as_deref()
        .and_then(timestamp)
        .is_none_or(|last| now - last >= cooldown)
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum HeartbeatKind {
    Morning,
    SystemNudge,
    MemoryUpdated,
    DraftSuggestion,
    BriefPick,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HeartbeatItem {
    pub(super) id: String,
    kind: HeartbeatKind,
    title: String,
    bubble_text: String,
    detail_text: String,
    prompt: Option<String>,
    project_id: Option<String>,
    created_at: String,
    pub(super) dismissed: bool,
}

impl HeartbeatItem {
    pub(super) fn new(
        kind: HeartbeatKind,
        bubble_text: String,
        detail_text: String,
        prompt: Option<String>,
        project_id: Option<String>,
    ) -> Self {
        let title = match kind {
            HeartbeatKind::Morning => "晨间轻建议",
            HeartbeatKind::SystemNudge => "电脑体检提醒",
            HeartbeatKind::MemoryUpdated => "手账已整理",
            HeartbeatKind::DraftSuggestion => "草稿建议",
            HeartbeatKind::BriefPick => "早报摘录",
        };
        Self {
            id: Uuid::new_v4().to_string(),
            kind,
            title: title.into(),
            bubble_text,
            detail_text,
            prompt,
            project_id,
            created_at: Utc::now().to_rfc3339(),
            dismissed: false,
        }
    }
}

pub(super) async fn access(
    app: &tauri::AppHandle,
    change: impl FnOnce(&mut HeartbeatStore) -> bool + Send + 'static,
) -> Result<HeartbeatStore, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = asaba::data_dir(&app)?.join("heartbeat.json");
        let state = app.state::<super::HeartbeatState>();
        let _guard = state
            .store_lock
            .lock()
            .map_err(|_| "浅羽心跳状态暂不可用。")?;
        let mut store = match asaba_profile::read_limited(&path, MAX_STORE_BYTES)? {
            Some(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "浅羽心跳记录无法解析，原文件已保留。")?,
            None => HeartbeatStore::default(),
        };
        let rolled = store.roll_day(Local::now().date_naive());
        if change(&mut store) || rolled {
            let bytes = serde_json::to_vec(&store).map_err(|_| "无法保存浅羽心跳状态。")?;
            if bytes.len() as u64 > MAX_STORE_BYTES {
                return Err("浅羽心跳记录不能超过 256 KiB。".into());
            }
            asaba_profile::write_atomic(&path, &bytes)?;
        }
        Ok(store)
    })
    .await
    .map_err(|_| "浅羽心跳状态暂不可用。")?
}

#[derive(Default)]
pub(crate) struct HeartbeatState {
    store_lock: Mutex<()>,
    pub(super) snapshot: Mutex<Option<super::sensors::LocalSystemSnapshot>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asaba_heartbeat::{
        branch, online_signal,
        sensors::{LocalSystemSnapshot, WorkspaceSignals},
        Branch,
    };

    #[test]
    fn budgets_reset_per_day_and_locked_desktops_block_both_branches() {
        let now = timestamp("2026-11-29T10:00:00Z").unwrap();
        let mut store = HeartbeatStore::default();
        let mut system = LocalSystemSnapshot {
            desktop_unlocked: true,
            ..Default::default()
        };
        assert_eq!(branch(&store, &system, now), Some(Branch::Online));
        store.last_bubble_at = Some(now.to_rfc3339());
        assert!(branch(&store, &system, now + TimeDelta::minutes(89)).is_none());
        assert_eq!(
            branch(&store, &system, now + TimeDelta::minutes(90)),
            Some(Branch::Online)
        );
        store.bubble_count_today = BUBBLE_LIMIT;
        assert!(branch(&store, &system, now + TimeDelta::minutes(90)).is_none());
        system.memory_used_percent = 90;
        let signals = WorkspaceSignals::default();
        assert_eq!(
            online_signal(&store, &system, &signals, now).unwrap().0,
            "memory"
        );
        store.fired_tags_today.push("memory".into());
        assert!(online_signal(&store, &system, &signals, now).is_none());

        system.idle_seconds = 900;
        store.last_idle_at = Some(now.to_rfc3339());
        assert!(branch(&store, &system, now + TimeDelta::minutes(119)).is_none());
        let later = now + TimeDelta::minutes(120);
        assert_eq!(branch(&store, &system, later), Some(Branch::Idle));
        store.idle_count_today = IDLE_LIMIT;
        assert!(branch(&store, &system, later).is_none());

        store.day = "2026-11-29".into();
        assert!(store.roll_day(now.date_naive().succ_opt().unwrap()));
        assert_eq!((store.bubble_count_today, store.idle_count_today), (0, 0));
        assert!(!store.has_fired("memory"));
        assert!(!store.allows_bubble(now + TimeDelta::minutes(89)));
        assert_eq!(branch(&store, &system, later), Some(Branch::Idle));

        system.desktop_unlocked = false;
        assert!(branch(&store, &system, later).is_none());
        system.idle_seconds = 0;
        assert!(branch(&store, &system, later).is_none());
    }
}
