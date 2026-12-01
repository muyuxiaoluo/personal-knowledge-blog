use super::{
    asaba_profile::MAX_SESSIONS_BYTES, context::{new_confirmed_context, recent_messages}, validate_session_id, ActionPlan, ActiveRun,
    RunStatus, Sessions, StoredRun, MAX_RUNS,
};
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    cmp::Ordering,
    collections::{BTreeSet, HashMap, HashSet},
};

pub(super) const SESSIONS_SIZE_ERROR: &str = "浅羽会话记录已达大小上限。";

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) workspace_folder: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) workspace_folders: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) project_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) handoff_brief: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) handoff_created_at: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub(super) handoff_resource_ids: BTreeSet<String>,
}

impl SessionMeta {
    pub(super) fn project(id: Option<String>, title: Option<String>) -> Result<Self, String> {
        if let Some(id) = &id {
            validate_session_id(id).map_err(|_| "项目编号无效。")?;
        }
        Ok(Self {
            project_id: id,
            project_title: title
                .map(|title| compact(&title, 120))
                .filter(|title| !title.is_empty()),
            ..Self::default()
        })
    }
}

impl SessionMeta {
    pub(super) fn folders(&self) -> &[String] {
        if self.workspace_folders.is_empty() {
            self.workspace_folder.as_slice()
        } else {
            &self.workspace_folders
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSessionSummary {
    session_id: String,
    title: String,
    project_id: Option<String>,
    project_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_folder: Option<String>,
    workspace_folders: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_session_id: Option<String>,
    turn_count: usize,
    running: bool,
    created_at: String,
    updated_at: String,
    preview: String,
}

pub(super) fn compact(text: &str, limit: usize) -> String {
    text.split_whitespace()
        .filter(|word| word.chars().any(|c| !c.is_control()))
        .flat_map(|word| {
            word.chars()
                .filter(|c| !c.is_control())
                .chain(std::iter::once(' '))
        })
        .take(limit)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

pub(super) fn session_title(meta: Option<&SessionMeta>, first: Option<&StoredRun>) -> String {
    meta.and_then(|meta| meta.title.clone()).unwrap_or_else(|| {
        first.map(|run| compact(&run.input, 24))
            .filter(|preview| !preview.is_empty())
            .unwrap_or_else(|| "未命名对话".into())
    })
}

fn compare_time(a: &str, b: &str) -> Ordering {
    DateTime::parse_from_rfc3339(a)
        .ok()
        .cmp(&DateTime::parse_from_rfc3339(b).ok())
}

fn retireable(run: &StoredRun) -> bool {
    run.status != RunStatus::Running
        && run.cards.iter().all(|item| {
            item.plan.is_none()
                || (item.card.confirmed() && !matches!(item.plan, Some(ActionPlan::Worker { .. })))
                || run
                    .worker_results
                    .iter()
                    .any(|result| result.id() == item.card.id())
        })
}

impl Sessions {
    fn prune_meta(&mut self) {
        let alive: HashSet<_> = self
            .runs
            .iter()
            .map(|run| run.session_id.as_str())
            .collect();
        self.meta.retain(|id, meta| {
            alive.contains(id.as_str()) || !meta.folders().is_empty() || meta.handoff_brief.is_some()
        });
    }

    pub(super) fn start_run(
        &mut self,
        mut run: StoredRun,
        project: SessionMeta,
        thinking: bool,
    ) -> Result<(Vec<Value>, String), String> {
        let mounted = self.meta.get(&run.session_id).map(SessionMeta::folders).unwrap_or_default();
        if mounted != project.folders() {
            return Err("本会话的挂载目录已变更。请确认当前挂载后重发。".into());
        }
        if self.runs.len() >= MAX_RUNS {
            let index = self
                .runs
                .iter()
                .position(retireable)
                .ok_or("待处理的浅羽会话已达上限。")?;
            self.runs.remove(index);
        }
        let history = recent_messages(&self.runs, &run.session_id, thinking);
        let (confirmed_context, announced_action_ids) = new_confirmed_context(&self.runs, &run.session_id);
        run.confirmed_context.clone_from(&confirmed_context);
        run.announced_action_ids = announced_action_ids;
        if project.project_id.is_some() || project.project_title.is_some() {
            let meta = self.meta.entry(run.session_id.clone()).or_default();
            if project.project_id.is_some() {
                meta.project_id = project.project_id;
            }
            if project.project_title.is_some() {
                meta.project_title = project.project_title;
            }
        }
        self.runs.push(run);
        self.prune_meta();
        Ok((history, confirmed_context))
    }

    pub(super) fn encode(&mut self, keep_run: Option<&str>) -> Result<Vec<u8>, String> {
        let serialize =
            |store: &Sessions| serde_json::to_vec(store).map_err(|_| "无法编码浅羽会话。".to_owned());
        let bytes = serialize(self)?;
        let limit = MAX_SESSIONS_BYTES as usize;
        if bytes.len() <= limit {
            return Ok(bytes);
        }

        let mut remaining = bytes.len();
        for run in &mut self.runs {
            if run.status == RunStatus::Running || keep_run == Some(run.run_id.as_str()) || run.turn_messages.is_empty() {
                continue;
            }
            // Clearing the vector omits the field and its separating comma.
            remaining -= b",\"turnMessages\":".len() + serde_json::to_vec(&run.turn_messages)
                .map_err(|_| "无法编码浅羽会话。")?.len();
            run.turn_messages.clear();
            if remaining <= limit {
                return serialize(self);
            }
        }

        // Evict the oldest eligible records only after clearing eligible tool traces.
        let mut retire = HashSet::new();
        for (index, run) in self.runs.iter().enumerate() {
            if keep_run == Some(run.run_id.as_str()) || !retireable(run) {
                continue;
            }
            let size = serde_json::to_vec(run)
                .map_err(|_| "无法编码浅羽会话。")?
                .len();
            remaining -= size;
            retire.insert(index);
            if remaining <= limit {
                break;
            }
        }
        let mut index = 0;
        self.runs.retain(|_| {
            let keep = !retire.contains(&index);
            index += 1;
            keep
        });
        self.prune_meta();
        let bytes = serialize(self)?;
        if bytes.len() > limit {
            return Err(SESSIONS_SIZE_ERROR.into());
        }
        Ok(bytes)
    }

    pub(super) fn encode_preserving_history(&self) -> Result<Vec<u8>, String> {
        let bytes = serde_json::to_vec(self).map_err(|_| "无法编码浅羽会话。")?;
        if bytes.len() > MAX_SESSIONS_BYTES as usize {
            return Err(SESSIONS_SIZE_ERROR.into());
        }
        Ok(bytes)
    }

    pub(super) fn summaries(
        &self,
        active: &HashMap<String, ActiveRun>,
    ) -> Vec<AgentSessionSummary> {
        let running: HashSet<_> = active.values().map(|run| run.session_id.as_str()).collect();
        let mut sessions: HashMap<&str, (usize, &StoredRun, &StoredRun)> = HashMap::new();
        for run in &self.runs {
            let (count, _, last) = sessions.entry(&run.session_id).or_insert((0, run, run));
            *count += 1;
            if compare_time(&run.updated_at, &last.updated_at) != Ordering::Less {
                *last = run;
            }
        }
        let mut summaries: Vec<_> = sessions
            .iter()
            .map(|(&id, &(turn_count, first, last))| (id, turn_count, Some(first), Some(last)))
            .chain(self.meta.iter().filter_map(|(id, meta)| {
                (meta.handoff_brief.is_some() && !sessions.contains_key(id.as_str()))
                    .then_some((id.as_str(), 0, None, None))
            }))
            .map(|(id, turn_count, first, last)| {
                let meta = self.meta.get(id);
                let handoff_time = meta.and_then(|meta| meta.handoff_created_at.as_deref()).unwrap_or_default();
                let last_text = last.map(|run| if run.assistant_text.trim().is_empty() {
                    run.input.as_str()
                } else {
                    run.assistant_text.as_str()
                }).or_else(|| meta.and_then(|meta| meta.handoff_brief.as_deref())).unwrap_or_default();
                AgentSessionSummary {
                    session_id: id.into(),
                    title: session_title(meta, first),
                    project_id: meta.and_then(|meta| meta.project_id.clone()),
                    project_title: meta.and_then(|meta| meta.project_title.clone()),
                    workspace_folder: meta.and_then(|meta| meta.folders().first().cloned()),
                    workspace_folders: meta.map(SessionMeta::folders).unwrap_or_default().to_vec(),
                    source_session_id: meta.and_then(|meta| meta.source_session_id.clone()),
                    turn_count,
                    running: running.contains(id),
                    created_at: if handoff_time.is_empty() { first.map(|run| run.created_at.clone()).unwrap_or_default() } else { handoff_time.into() },
                    updated_at: last.map(|run| run.updated_at.clone()).unwrap_or_else(|| handoff_time.into()),
                    preview: compact(last_text, 40),
                }
            })
            .collect();
        summaries.sort_by(|a, b| {
            compare_time(&b.updated_at, &a.updated_at).then_with(|| a.session_id.cmp(&b.session_id))
        });
        summaries
    }

    pub(super) fn rename_session(&mut self, id: &str, title: &str) -> Result<bool, String> {
        let title = compact(title, 60);
        if title.is_empty() {
            return Err("请输入对话名称。".into());
        }
        if !self.runs.iter().any(|run| run.session_id == id)
            && !self.meta.get(id).is_some_and(|meta| meta.handoff_brief.is_some())
        {
            return Err("找不到这段对话。".into());
        }
        let meta = self.meta.entry(id.into()).or_default();
        if meta.title.as_deref() == Some(&title) {
            return Ok(false);
        }
        meta.title = Some(title);
        Ok(true)
    }

    pub(super) fn delete_session(
        &mut self,
        id: &str,
        active: &HashMap<String, ActiveRun>,
    ) -> Result<bool, String> {
        if active.values().any(|run| run.session_id == id) {
            return Err("该对话正在生成中，请先停止再删除。".into());
        }
        let before = self.runs.len();
        self.runs.retain(|run| run.session_id != id);
        let removed_meta = self.meta.remove(id).is_some();
        Ok(self.runs.len() != before || removed_meta)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use tokio::sync::watch;

    fn run(id: &str, session_id: &str, time: &str) -> StoredRun {
        StoredRun {
            run_id: id.into(),
            session_id: session_id.into(),
            input: "  第一行\n 下一行  ".into(),
            attachment_list: String::new(),
            confirmed_context: String::new(),
            local_date: None,
            announced_action_ids: vec![],
            assistant_text: String::new(),
            turn_messages: Vec::new(),
            status: RunStatus::Completed,
            created_at: time.into(),
            updated_at: time.into(),
            error: None,
            cards: Vec::new(),
            worker_results: Vec::new(),
            usage: None,
        }
    }

    #[test]
    fn sessions_round_trip_old_picks_and_url_only_reference_cards() {
        let old = json!({"card":{"id":"old","type":"curated_picks","badge":"精选","confirmed":false,
            "items":[{"title":"旧条目","reason":"有来源","url":"https://source.example/old"}]},
            "plan":null,"frozen":false});
        let gallery = json!({"card":{"id":"one","type":"visual_gallery","query":"键盘","caption":"外观",
            "items":[{"title":"参考","imageUrl":"https://images.example/img.png",
                "thumbnailUrl":"https://images.example/thumb.png","sourceUrl":"https://source.example/new","domain":"source.example"}]},
            "plan":null,"frozen":false});
        let new_pick = json!({"card":{"id":"new-pick","type":"curated_picks","badge":"精选","confirmed":true,
            "items":[{"title":"新条目","reason":"有来源","url":"https://source.example/new",
                "imageUrl":"https://images.example/img.png"}]}, "plan":null,"frozen":true});
        let mut store = Sessions::default();
        let mut entry = run("r1", "s1", "2026-11-28T00:00:00Z");
        entry.cards = serde_json::from_value(json!([old, gallery, new_pick])).unwrap();
        store.runs.push(entry);
        let encoded = store.encode(None).unwrap();
        let encoded_text = String::from_utf8_lossy(&encoded);
        assert!(!encoded_text.contains("base64") && !encoded_text.contains("data:image"));
        let restored: Sessions = serde_json::from_slice(&encoded).unwrap();
        let cards = serde_json::to_value(&restored.runs[0].cards).unwrap();
        assert_eq!(cards[0]["card"], old["card"]);
        assert_eq!(cards[1]["card"], gallery["card"]);
        assert_eq!(cards[2]["card"], new_pick["card"]);
        assert!(restored.runs[0].cards[1].plan.is_none());
    }

    #[test]
    fn workspace_metadata_roundtrips_isolates_and_clears() {
        let mut store = Sessions::default();
        let meta = SessionMeta { workspace_folder: Some("D:/study".into()), ..Default::default() };
        store.meta.insert("a".into(), meta.clone());
        assert!(store.start_run(run("b0", "b", ""), meta.clone(), true).is_err());
        store.start_run(run("a1", "a", ""), meta.clone(), true).unwrap();
        store.start_run(run("b1", "b", ""), SessionMeta::default(), true).unwrap();
        store.start_run(run("a2", "a", ""), meta.clone(), true).unwrap();
        let restored: Sessions = serde_json::from_slice(&store.encode(None).unwrap()).unwrap();
        assert_eq!(restored.meta["a"].workspace_folder.as_deref(), Some("D:/study"));
        assert!(restored.meta.get("b").and_then(|meta| meta.workspace_folder.as_ref()).is_none());
        let summary = restored.summaries(&HashMap::new()).into_iter().find(|s| s.session_id == "a").unwrap();
        assert_eq!(serde_json::to_value(summary).unwrap()["workspaceFolder"], "D:/study");
        assert!(store.start_run(run("a3", "a", ""), SessionMeta::default(), true).is_err());
        store.meta.get_mut("a").unwrap().workspace_folder = None;
        assert!(store.start_run(run("a3", "a", ""), meta, true).is_err());
        store.start_run(run("a3", "a", ""), SessionMeta::default(), true).unwrap();
        assert!(store.meta["a"].workspace_folder.is_none());
    }

    #[test]
    fn legacy_session_file_loads_without_metadata_and_round_trips() {
        let legacy = r#"{"runs":[{"runId":"old","sessionId":"legacy","input":"之前的问题","assistantText":"之前的回答","status":"completed","createdAt":"2026-11-23T12:00:00Z","updatedAt":"2026-11-23T12:00:01Z","error":null,"cards":[],"workerResults":[]}]}"#;
        let mut store: Sessions = serde_json::from_str(legacy).unwrap();
        assert!(store.meta.is_empty());
        assert!(store.runs[0].usage.is_none());
        assert!(serde_json::to_value(super::super::RunView::from(&store.runs[0])).unwrap().get("usage").is_none());
        assert_eq!(
            serde_json::to_value(&store).unwrap(),
            serde_json::from_str::<Value>(legacy).unwrap()
        );
        assert!(store
            .rename_session("legacy", "  旧对话\u{0000}\n  标题  ")
            .unwrap());
        let bytes = store.encode(None).unwrap();
        let restored: Sessions = serde_json::from_slice(&bytes).unwrap();
        let summary = restored.summaries(&HashMap::new()).pop().unwrap();
        assert_eq!(summary.title, "旧对话 标题");
        assert_eq!(summary.preview, "之前的回答");
    }

    #[test]
    fn empty_handoff_is_listed_and_survives_pruning_and_serde() {
        let time = "2026-11-26T13:00:00Z";
        let mut store = Sessions::default();
        store.meta.insert("continued".into(), SessionMeta {
            title: Some("原对话（续）".into()), project_id: Some("p".into()), project_title: Some("项目".into()),
            handoff_brief: Some(format!("  交接\n 简报 {}", "字".repeat(55))),
            source_session_id: Some("source".into()), handoff_created_at: Some(time.into()),
            ..Default::default()
        });
        store.prune_meta();
        let bytes = store.encode(None).unwrap();
        let decoded: Value = serde_json::from_slice(&bytes).unwrap();
        let fields = &decoded["meta"]["continued"];
        assert_eq!(fields["sourceSessionId"], "source");
        assert_eq!(fields["handoffCreatedAt"], time);
        assert_eq!(fields["handoffBrief"], store.meta["continued"].handoff_brief.as_deref().unwrap());
        let mut restored: Sessions = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(restored.encode(None).unwrap(), bytes);
        let summary = restored.summaries(&HashMap::new()).pop().unwrap();
        assert_eq!(summary.session_id, "continued");
        assert_eq!(summary.title, "原对话（续）");
        assert_eq!(summary.turn_count, 0);
        assert!(!summary.running);
        assert_eq!(summary.created_at, time);
        assert_eq!(summary.updated_at, time);
        assert_eq!(summary.preview, format!("交接 简报 {}", "字".repeat(34)));
        assert_eq!(serde_json::to_value(&summary).unwrap()["sourceSessionId"], "source");
        restored.runs.push(run("original", "source", time));
        restored.runs.push(run("follow-up", "continued", time));
        let summaries = serde_json::to_value(restored.summaries(&HashMap::new())).unwrap();
        assert_eq!(summaries[0]["sourceSessionId"], "source");
        assert!(summaries[1].get("sourceSessionId").is_none());
        assert!(restored.rename_session("continued", "续聊").unwrap());
        assert!(restored.delete_session("continued", &HashMap::new()).unwrap());
        assert_eq!(restored.summaries(&HashMap::new())[0].session_id, "source");

        let legacy = json!({"workspaceFolder":"D:/legacy","title":"旧会话"});
        let restored: SessionMeta = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), legacy);
    }

    #[test]
    fn edited_confirmations_keep_the_prefix_and_announce_resource_ids_once() {
        use crate::asaba_agent::{context::user_message, StoredCard};
        use crate::asaba_tools::ProjectChange;

        let project_plan = |change| ActionPlan::Project {
            change,
            expected_project_updated_at: None,
        };
        let mut first = run("first", "s", "");
        first.cards = [
            project_plan(ProjectChange::NewProject {
                project_title: "原项目名".into(), outcome: "完成实验".into(), action_title: None,
                workspace_kind: None, milestones: vec![], bound_folder: None, bound_folders: vec![],
            }),
            project_plan(ProjectChange::AddAction { project_id: "existing".into(), action_title: "补实验".into() }),
            project_plan(ProjectChange::UpdateCheckpoint {
                project_id: "existing".into(), checkpoint: "已检查".into(), action_title: Some("复查".into()), mark_checked: false,
            }),
            ActionPlan::SaveNote { title: "原笔记名".into(), markdown: "正文".into(), sources: vec![], taxonomy: Default::default() },
        ].into_iter().map(|plan| StoredCard {
            card: plan.card(), plan: Some(plan), frozen: false, history_title: None,
        }).collect();
        let ids: Vec<_> = first.cards.iter().map(|item| item.card.id().to_owned()).collect();
        let mut store = Sessions { runs: vec![first], ..Sessions::default() };
        let prefix = serde_json::to_vec(&recent_messages(&store.runs, "s", true)).unwrap();
        for (id, edits) in ids.iter().zip([Some(json!({"projectTitle":"已存项目"})), None, None, Some(json!({"title":"已存笔记"}))]) {
            let plan = store.card_mut(id).unwrap().2.freeze(edits).unwrap();
            let reference = plan.persisted_ref(id).unwrap();
            store.confirm_action(id, Some(&reference), None).unwrap();
        }
        assert_eq!(serde_json::to_vec(&recent_messages(&store.runs, "s", true)).unwrap(), prefix);

        let mut second = run("second", "s", "");
        second.input = "长".repeat(3_010);
        second.attachment_list = "- 资料.md（attachment-1）".into();
        let (history, context) = store.start_run(second.clone(), SessionMeta::default(), true).unwrap();
        assert_eq!(serde_json::to_vec(&history).unwrap(), prefix);
        assert_eq!(context, format!(
            "近期已确认动作：\n- 项目「已存项目」（projectId=project-asaba-{}）\n- 任务「补实验」（projectId=existing，taskId=task-asaba-{}）\n- 项目「更新项目断点」（projectId=existing，taskId=task-asaba-{}）\n- 笔记「已存笔记」（noteId=notes/asaba-{}）",
            ids[0], ids[1], ids[2], ids[3],
        ));
        let live = serde_json::to_vec(&user_message(&second.input, &second.attachment_list, &context, None)).unwrap();
        let mut restored: Sessions = serde_json::from_slice(&store.encode(None).unwrap()).unwrap();
        let (history, context) = restored.start_run(run("third", "s", ""), SessionMeta::default(), true).unwrap();
        assert_eq!(serde_json::to_vec(&history[..2]).unwrap(), prefix);
        assert_eq!(serde_json::to_vec(&history[2]).unwrap(), live);
        assert!(context.is_empty());
        assert!(restored.runs[2].announced_action_ids.is_empty());
    }

    #[test]
    fn expanded_trace_keeps_identical_bytes_after_editing_and_confirming_a_card() {
        use super::super::StoredCard;

        let mut first = run("first", "s", "2026-11-26T11:00:00Z");
        let plan = ActionPlan::SaveNote { title: "原笔记".into(), markdown: "正文".into(), sources: vec![], taxonomy: Default::default() };
        let card = plan.card();
        let id = card.id().to_owned();
        first.cards.push(StoredCard { card, plan: Some(plan), frozen: false, history_title: None });
        first.turn_messages = vec![
            json!({"role":"assistant","content":null,"reasoning_content":"整理笔记","tool_calls":[{
                "id":"call","type":"function","function":{"name":"save_note","arguments":"{\"title\":\"原笔记\"}"}
            }]}),
            json!({"role":"tool","tool_call_id":"call","content":json!({"cardId":id,"status":"awaiting_confirmation"}).to_string()}),
            json!({"role":"assistant","content":"笔记草稿已整理。"}),
        ];
        let trace = serde_json::to_vec(&first.turn_messages).unwrap();
        let mut store = Sessions { runs: vec![first], ..Default::default() };
        let prefix = serde_json::to_vec(&recent_messages(&store.runs, "s", true)).unwrap();
        let plan = store.card_mut(&id).unwrap().2.freeze(Some(json!({"title":"用户确认后的笔记"}))).unwrap();
        let reference = plan.persisted_ref(&id).unwrap();
        store.confirm_action(&id, Some(&reference), None).unwrap();
        let (history, confirmation) = store.start_run(run("second", "s", ""), SessionMeta::default(), true).unwrap();
        assert_eq!(serde_json::to_vec(&history).unwrap(), prefix);
        assert_eq!(serde_json::to_vec(&store.runs[0].turn_messages).unwrap(), trace);
        assert_eq!(history.last().unwrap()["content"], "笔记草稿已整理。");
        assert_eq!(confirmation, format!("近期已确认动作：\n- 笔记「用户确认后的笔记」（noteId=notes/asaba-{id}）"));
        assert!(store.runs[1].user_message()["content"].as_str().unwrap().ends_with(&confirmation));
    }

    #[test]
    fn session_usage_round_trips_with_legacy_boolean_or_explicit_effort() {
        use super::super::{ReasoningEffort, RunView};

        let store = Sessions {
            runs: vec![run("old", "legacy", "2026-11-23T12:00:00Z")],
            ..Sessions::default()
        };
        let mut file = serde_json::to_value(store).unwrap();
        let usage = json!({
            "model": "deepseek-flash", "deepThinking": true, "apiCalls": 2,
            "promptTokens": 1000, "completionTokens": 100, "totalTokens": 1100, "cacheHitTokens": 900
        });
        file["runs"][0]["usage"] = usage.clone();
        for (name, effort) in [(None, None), (Some("max"), Some(ReasoningEffort::Max))] {
            if let Some(name) = name {
                file["runs"][0]["usage"]["reasoningEffort"] = json!(name);
            }
            let restored: Sessions = serde_json::from_str(&file.to_string()).unwrap();
            let stored = restored.runs[0].usage.as_ref().unwrap();
            assert!(stored.deep_thinking);
            assert_eq!(stored.reasoning_effort, effort);
            assert!(stored.calls.is_empty());
            assert_eq!(serde_json::to_value(&restored).unwrap(), file);
            assert_eq!(serde_json::to_value(RunView::from(&restored.runs[0])).unwrap()["usage"], file["runs"][0]["usage"]);
        }
    }

    #[test]
    fn summary_groups_by_session_and_uses_latest_activity_and_project() {
        let mut store = Sessions::default();
        let first = "2026-11-23T12:00:00Z";
        let latest = "2026-11-24T12:00:00.1Z";
        store
            .start_run(
                run("p1", "project:paper", first),
                SessionMeta::project(Some("paper".into()), Some("项目名称".into())).unwrap(),
                true,
            )
            .unwrap();
        let mut latest_run = run("p2", "project:paper", latest);
        latest_run.assistant_text = "界".repeat(50);
        store.start_run(latest_run, SessionMeta::default(), true).unwrap();
        store
            .start_run(
                run("other", "general", "2026-11-24T12:00:00Z"),
                SessionMeta::default(),
                true,
            )
            .unwrap();
        let (cancel, _) = watch::channel(false);
        let active = HashMap::from([(
            "p2".into(),
            ActiveRun {
                session_id: "project:paper".into(),
                cancel,
                text: Arc::new(Mutex::new(String::new())),
            },
        )]);
        let summaries = store.summaries(&active);
        assert_eq!(
            serde_json::to_value(&summaries[0]).unwrap(),
            json!({
                "sessionId":"project:paper", "title":"第一行 下一行", "projectId":"paper",
                "projectTitle":"项目名称", "turnCount":2, "running":true,
                "createdAt":first, "updatedAt":latest, "preview":"界".repeat(40),
            })
        );
        assert_eq!(summaries[1].session_id, "general");
        assert!(!summaries[1].running);
    }

    #[test]
    fn rename_and_delete_are_scoped_and_active_sessions_cannot_be_deleted() {
        let mut store = Sessions::default();
        for (run_id, session) in [("a", "one"), ("b", "one"), ("c", "two")] {
            store
                .start_run(run(run_id, session, ""), SessionMeta::default(), true)
                .unwrap();
        }
        assert!(store.rename_session("one", " \n\t\u{0000} ").is_err());
        assert!(store.rename_session("missing", "新标题").is_err());
        assert!(store.rename_session("one", &"名".repeat(65)).unwrap());
        assert_eq!(
            store.meta["one"].title.as_deref().unwrap().chars().count(),
            60
        );
        let (cancel, _) = watch::channel(false);
        let mut active = HashMap::from([(
            "a".into(),
            ActiveRun {
                session_id: "one".into(),
                cancel,
                text: Arc::new(Mutex::new(String::new())),
            },
        )]);
        assert!(store
            .delete_session("one", &active)
            .unwrap_err()
            .contains("请先停止"));
        assert!(store.delete_session("two", &active).unwrap());
        assert_eq!(store.runs.len(), 2);
        active.clear();
        assert!(store.delete_session("one", &active).unwrap());
        let restored: Sessions = serde_json::from_slice(&store.encode(None).unwrap()).unwrap();
        assert!(restored.runs.is_empty() && restored.meta.is_empty());
    }

    #[test]
    fn retirement_prunes_only_metadata_without_remaining_runs() {
        let mut store = Sessions::default();
        store.runs.extend((0..MAX_RUNS).map(|index| {
            let id = format!("room-{index}");
            run(&id, &id, "")
        }));
        store.rename_session("room-0", "最旧").unwrap();
        store.rename_session("room-1", "保留").unwrap();
        store
            .start_run(run("new", "new", ""), SessionMeta::default(), true)
            .unwrap();
        assert_eq!(store.runs.len(), 512);
        assert!(!store.meta.contains_key("room-0"));
        assert!(store.meta.contains_key("room-1"));
    }

    #[test]
    fn serialized_store_stays_within_original_byte_limit() {
        let mut store = Sessions::default();
        for index in 0..9 {
            let id = format!("session-{index}");
            let mut record = run(&id, &id, "");
            record.assistant_text = "\\".repeat(512 * 1024);
            store.start_run(record, SessionMeta::default(), true).unwrap();
        }
        store.rename_session("session-0", "将被淘汰").unwrap();
        assert!(store.encode(Some("session-8")).unwrap().len() <= MAX_SESSIONS_BYTES as usize);
        assert!(!store.meta.contains_key("session-0"));
        assert_eq!(store.runs.last().unwrap().session_id, "session-8");
    }

    #[test]
    fn storage_budget_clears_oldest_inactive_trace_before_retiring_dialogue() {
        use super::super::{RunUsage, StoredCard};

        let make_run = |id| {
            let mut record = run(id, "s", "");
            record.assistant_text = format!("回答 {id}");
            record.turn_messages = vec![json!({"role":"tool","content":"字".repeat(700_000)})];
            record
        };
        let mut old = make_run("old");
        let plan = ActionPlan::SaveNote { title: "待确认笔记".into(), markdown: "正文".into(), sources: vec![], taxonomy: Default::default() };
        old.cards.push(StoredCard { card: plan.card(), plan: Some(plan), frozen: false, history_title: None });
        old.usage = Some(serde_json::from_value::<RunUsage>(json!({
            "model":"deepseek-flash", "deepThinking":true, "apiCalls":2,
            "promptTokens":100, "completionTokens":30, "totalTokens":130
        })).unwrap());
        let mut active = make_run("active");
        active.status = RunStatus::Running;
        let mut store = Sessions { runs: vec![active, make_run("keep"), old, make_run("new")], ..Default::default() };
        let expected = serde_json::to_value(&store).unwrap();
        assert!(serde_json::to_vec(&store).unwrap().len() > MAX_SESSIONS_BYTES as usize);
        let bytes = store.encode(Some("keep")).unwrap();
        assert!(bytes.len() <= MAX_SESSIONS_BYTES as usize);
        let actual: Value = serde_json::from_slice(&bytes).unwrap();
        let mut expected = expected;
        expected["runs"][2].as_object_mut().unwrap().remove("turnMessages");
        assert_eq!(actual, expected);
        assert!(store.runs[2].turn_messages.is_empty());
    }
}
