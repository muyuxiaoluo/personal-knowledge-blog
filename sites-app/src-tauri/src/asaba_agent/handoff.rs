use super::{
    api_client, broadcast,
    context::{
        completed_runs, conversation_messages, format_local_date, new_confirmed_context,
        recent_messages, user_message, workspace_context_with_handoff,
    },
    provider_key, resolve_model,
    sessions::{compact, session_title, SessionMeta},
    supports_deep_thinking, validate_session_id, with_session_store,
    ActiveRun, AgentEvent, AgentState, ChatCompletion, OpenAiProvider, ReasoningEffort, Sessions,
};
use crate::{asaba_profile, companion_codex::clip};
use chrono::{DateTime, Local, Utc};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::Mutex,
};
use tauri::Manager;
use uuid::Uuid;

const BRIEF_CHARS: usize = 4_000;
const BUSY: &str = "该对话正在整理交接，请稍候。";
const EMPTY: &str = "当前对话还没有可整理的内容。";
const PROMPT: &str = "第一行固定输出「标题：」加 6–14 个汉字的简短主题名，例如「标题：课程资料整理」。主题名只用汉字，省略英文、数字、空格和标点。第二行留空，然后写交接简报。\n\
请整理截至此刻的对话，写一份供新对话接续的简体中文 Markdown 交接简报，最多 1200 字。只陈述已经确认的事实，区分待确认问题和已得结论，严禁编造。逐字保留已经确认的资源 ID 和挂载路径。按以下四节输出：\n\
## 核心目标与已定约束\n记录已明确的方向、预算、风格、平台与禁忌。\n\
## 已确认对象与目录\n列出已确认的 projectId、taskId、noteId 和挂载目录。\n\
## 已查证的文件与结论\n列出相对路径或公开来源及关键结论，便于续聊直接引用。\n\
## 当前卡点与下一步\n列出待确认问题和下一步行动。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HandoffSessionResult {
    session_id: String,
    title: String,
    handoff_brief: String,
    source_session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_folder: Option<String>,
    workspace_folders: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_title: Option<String>,
}

struct Reservation<'a> {
    active: &'a Mutex<HashSet<String>>,
    session_id: &'a str,
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.lock() {
            active.remove(self.session_id);
        }
    }
}

fn verify_idle(active: &HashMap<String, ActiveRun>, id: &str) -> Result<(), String> {
    if active.values().any(|run| run.session_id == id) {
        return Err("该对话正在生成中，请等本轮完成后再整理交接。".into());
    }
    Ok(())
}

fn reserve<'a>(state: &'a AgentState, id: &'a str) -> Result<Reservation<'a>, String> {
    let active = state.active.lock().map_err(|_| "浅羽运行状态暂不可用。")?;
    verify_idle(&active, id)?;
    let mut handoffs = state
        .handoffs
        .lock()
        .map_err(|_| "浅羽运行状态暂不可用。")?;
    if !handoffs.insert(id.to_owned()) {
        return Err(BUSY.into());
    }
    Ok(Reservation {
        active: &state.handoffs,
        session_id: id,
    })
}

// Call while holding the normal run lock so starting a run and reserving a handoff are atomic.
pub(super) fn check_available(state: &AgentState, id: &str) -> Result<(), String> {
    let handoffs = state
        .handoffs
        .lock()
        .map_err(|_| "浅羽运行状态暂不可用。")?;
    if handoffs.contains(id) {
        return Err(BUSY.into());
    }
    Ok(())
}

fn confirmed_ids(store: &Sessions, source_id: &str) -> BTreeSet<String> {
    let mut ids = store
        .meta
        .get(source_id)
        .map(|meta| meta.handoff_resource_ids.clone())
        .unwrap_or_default();
    ids.extend(
        completed_runs(&store.runs, source_id)
            .flat_map(|run| &run.cards)
            .filter_map(|item| item.confirmed_action())
            .flat_map(|(_, _, resources)| resources),
    );
    ids
}

struct Source {
    messages: Vec<Value>,
    folders: Vec<String>,
    confirmed_ids: BTreeSet<String>,
}

impl Source {
    fn read(
        store: &Sessions,
        id: &str,
        now: DateTime<Utc>,
        thinking: bool,
    ) -> Result<Self, String> {
        if completed_runs(&store.runs, id).next().is_none() {
            return Err(EMPTY.into());
        }
        let meta = store.meta.get(id);
        let folders = meta.map(SessionMeta::folders).unwrap_or_default().to_vec();
        let brief = meta.and_then(|meta| meta.handoff_brief.as_deref());
        let mut prompt = PROMPT.to_owned();
        if !folders.is_empty() {
            prompt.push_str("\n\n当前挂载目录（参考资料）：\n");
            prompt.push_str(&folders.join("\n"));
        }
        let local_date = format_local_date(now.with_timezone(&Local).date_naive());
        let messages = conversation_messages(
            recent_messages(&store.runs, id, thinking),
            user_message(&prompt, "", &new_confirmed_context(&store.runs, id).0, Some(&local_date)),
            workspace_context_with_handoff(&folders, brief, None),
            Vec::new(),
        );
        Ok(Self {
            messages,
            folders,
            confirmed_ids: confirmed_ids(store, id),
        })
    }
}

fn resource_mentioned(text: &str, resource: &str) -> bool {
    let Some((_, id)) = resource.split_once('=') else {
        return false;
    };
    if id.is_empty() {
        return false;
    }
    let id_char = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '.' | ':');
    text.match_indices(id).any(|(offset, _)| {
        !text[..offset].chars().next_back().is_some_and(id_char)
            && !text[offset + id.len()..]
                .chars()
                .next()
                .is_some_and(id_char)
    })
}

fn resource_index(ids: impl Iterator<Item = impl AsRef<str>>) -> String {
    let mut index = String::new();
    for resource in ids {
        if index.is_empty() {
            index.push_str("\n\n## 已确认资源索引");
        }
        index.push_str("\n- ");
        index.push_str(resource.as_ref());
    }
    index
}

fn finalize_brief(content: &str, ids: &BTreeSet<String>) -> Result<String, String> {
    let content = content.trim();
    if content.is_empty() {
        return Err("服务商未生成交接简报，请重试。".into());
    }
    let missing =
        |brief: &str| resource_index(ids.iter().filter(|id| !resource_mentioned(brief, id)));
    let mut brief = clip(content, BRIEF_CHARS);
    let mut index = missing(&brief);
    if brief.chars().count() + index.chars().count() > BRIEF_CHARS {
        let reserve = resource_index(ids.iter()).chars().count();
        if reserve >= BRIEF_CHARS {
            return Err("已确认资源索引超出简报上限，原对话已保留。".into());
        }
        brief = clip(content, BRIEF_CHARS - reserve);
        index = missing(brief.trim_end());
    }
    Ok(format!("{}{index}", brief.trim_end()))
}

fn continuation_title(title: &str) -> String {
    const SUFFIX: &str = "（续）";
    let title = title.strip_suffix(SUFFIX).unwrap_or(title);
    format!("{}{SUFFIX}", compact(title, 60 - SUFFIX.chars().count()))
}

fn split_brief_title(content: &str) -> (Option<String>, &str) {
    let Some((first, body)) = content.trim_start().split_once('\n') else {
        return (None, content);
    };
    let heading = first.strip_prefix("# ");
    let line = heading.unwrap_or(first).trim();
    let Some(candidate) = line.strip_prefix("标题：")
        .or_else(|| line.strip_prefix("标题:"))
        .or(heading)
    else {
        return (None, content);
    };
    let title = compact(candidate, 25);
    if (2..=24).contains(&title.chars().count()) && !body.trim().is_empty() {
        return (Some(title), body);
    }
    (None, content)
}

fn prepare_destination(
    store: &Sessions,
    source_id: &str,
    session_id: String,
    folders: Vec<String>,
    mut ids: BTreeSet<String>,
    content: &str,
    created_at: String,
) -> Result<(HandoffSessionResult, SessionMeta), String> {
    let first = completed_runs(&store.runs, source_id).last().ok_or(EMPTY)?;
    let source_meta = store.meta.get(source_id);
    // Cards can be confirmed while the model is preparing the brief.
    ids.extend(confirmed_ids(store, source_id));
    let (title, brief) = split_brief_title(content);
    let result = HandoffSessionResult {
        session_id,
        title: title.unwrap_or_else(|| continuation_title(&session_title(source_meta, Some(first)))),
        handoff_brief: finalize_brief(brief, &ids)?,
        source_session_id: source_id.to_owned(),
        workspace_folder: folders.first().cloned(),
        workspace_folders: folders,
        project_id: source_meta.and_then(|meta| meta.project_id.clone()),
        project_title: source_meta.and_then(|meta| meta.project_title.clone()),
    };
    let meta = SessionMeta {
        title: Some(result.title.clone()),
        handoff_brief: Some(result.handoff_brief.clone()),
        source_session_id: Some(result.source_session_id.clone()),
        handoff_created_at: Some(created_at),
        workspace_folder: None,
        workspace_folders: result.workspace_folders.clone(),
        project_id: result.project_id.clone(),
        project_title: result.project_title.clone(),
        handoff_resource_ids: ids,
    };
    Ok((result, meta))
}

pub(super) async fn create(
    app: &tauri::AppHandle,
    source_id: String,
    model: Option<String>,
    api_base_url: Option<String>,
) -> Result<HandoffSessionResult, String> {
    validate_session_id(&source_id)?;
    let model = resolve_model(model)?;
    let provider = OpenAiProvider::parse(api_base_url.as_deref())?;
    let effort =
        supports_deep_thinking(&model, provider.is_deepseek()).then_some(ReasoningEffort::Low);
    let state = app.state::<AgentState>();
    let reservation = reserve(&state, &source_id)?;
    let source = with_session_store(app, |store| {
        Source::read(store, &source_id, Utc::now(), effort.is_some())
    })?;
    let (provider, key) = provider_key(provider).await?;
    let client = api_client()?;
    let chat = ChatCompletion {
        model: &model,
        provider: &provider,
        client: &client,
        key: key.as_deref(),
        reasoning_effort: effort,
        extra_tools: &[],
    };
    let completion = chat.complete(&source.messages, false, |_| Ok(())).await?;
    if !completion.calls.is_empty() {
        return Err("服务商未按要求返回交接简报，请重试。".into());
    }
    let folders = tauri::async_runtime::spawn_blocking(move || {
        use crate::asaba_tools::folder_explore::{display_path, validate_workspace_root};
        source.folders.iter().filter_map(|path| validate_workspace_root(path).ok().map(|root| display_path(&root))).collect()
    }).await.unwrap_or_default();
    let result = with_session_store(app, |store| {
        let (result, meta) = prepare_destination(
            store,
            &source_id,
            format!("asaba-{}", Uuid::new_v4()),
            folders,
            source.confirmed_ids,
            &completion.content,
            Utc::now().to_rfc3339(),
        )?;
        let mut next = store.clone();
        next.meta.insert(result.session_id.clone(), meta);
        asaba_profile::write_sessions(app, &next.encode_preserving_history()?)?;
        *store = next;
        Ok(result)
    })?;
    drop(reservation);
    broadcast(
        app,
        AgentEvent::WorkspaceChanged {
            session_id: result.session_id.clone(),
        },
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::super::{chat_body, ActionPlan, StoredCard, StoredRun};
    use super::*;
    use crate::asaba_tools::ProjectChange;
    use serde_json::json;
    use std::sync::Arc;

    const TIME: &str = "2026-11-26T12:00:00Z";

    fn run(session: &str) -> StoredRun {
        serde_json::from_value(json!({
            "runId":"run", "sessionId":session, "input":"原始需求", "assistantText":"已看过目录", "status":"completed",
            "createdAt":TIME, "updatedAt":TIME, "error":null, "cards":[], "workerResults":[],
            "turnMessages":[
                {"role":"assistant","content":null,"reasoning_content":"应先查目录","tool_calls":[{
                    "id":"call","type":"function","function":{"name":"list_folder_tree","arguments":"{}"}
                }]},
                {"role":"tool","tool_call_id":"call","content":"F README.md (512B, 2026-11-26)"},
                {"role":"assistant","content":"目录已核对"}
            ]
        })).unwrap()
    }

    fn card(plan: ActionPlan, confirmed: bool) -> StoredCard {
        let mut card = plan.card();
        if confirmed {
            card.confirm(&plan);
        }
        StoredCard {
            card,
            plan: Some(plan),
            frozen: confirmed,
            history_title: None,
        }
    }

    #[test]
    fn reuses_normal_messages_with_old_brief_and_sets_tool_choice_none() {
        let now: DateTime<Utc> = TIME.parse().unwrap();
        let folder = "D:/workspace/fixture";
        let brief = "## 旧简报\n已确认平台限制";
        let store = Sessions {
            runs: vec![run("source")],
            meta: HashMap::from([(
                "source".into(),
                SessionMeta {
                    workspace_folder: Some(folder.into()),
                    handoff_brief: Some(brief.into()),
                    ..Default::default()
                },
            )]),
        };
        let prepared = Source::read(&store, "source", now, true).unwrap();
        let plain = conversation_messages(
            recent_messages(&store.runs, "source", true),
            user_message("继续", "", "", None),
            workspace_context_with_handoff(&[folder.into()], Some(brief), None),
            vec![],
        );
        let prefix =
            |messages: &[Value]| serde_json::to_vec(&messages[..messages.len() - 1]).unwrap();
        assert_eq!(prefix(&prepared.messages), prefix(&plain));
        let body = chat_body(
            "deepseek-flash",
            &prepared.messages,
            false,
            true,
            ReasoningEffort::Low,
            &[],
        );
        assert_eq!(body["tool_choice"], "none");
        assert_eq!(body["thinking"]["type"], "enabled");
        assert_eq!(body["reasoning_effort"], "low");
        assert_eq!(body["messages"][2]["role"], "user");
        assert_eq!(body["messages"][3]["reasoning_content"], "应先查目录");
        assert_eq!(body["messages"][5]["reasoning_content"], "");
        assert!(body["messages"][6]["content"]
            .as_str()
            .unwrap()
            .contains(folder));
        assert_eq!(
            body["tools"],
            chat_body("deepseek-flash", &plain, true, true, ReasoningEffort::Low, &[])["tools"]
        );

        let third_party = Source::read(&store, "source", now, false).unwrap();
        let body = chat_body(
            "custom-model",
            &third_party.messages,
            false,
            false,
            ReasoningEffort::None,
            &[],
        );
        assert_eq!(body["tool_choice"], "none");
        assert!(body.get("thinking").is_none());
        assert!(body["messages"][3].get("reasoning_content").is_none());
    }

    #[test]
    fn destination_uses_valid_first_line_title_and_falls_back_for_legacy_briefs() {
        let mut store = Sessions { runs: vec![run("source")], ..Default::default() };
        store.meta.insert("source".into(), SessionMeta { title: Some("原始项目（续）".into()), ..Default::default() });
        let brief = "## 核心目标与已定约束\n确定平台";
        for first in ["标题：确认项目工作范围", "标题: 确认项目工作范围", "# 标题：确认项\u{0007}目工作范围", "# 确认项目工作范围"] {
            let content = format!("{first}\r\n\r\n{brief}");
            let (result, meta) = prepare_destination(&store, "source", "new".into(), vec![], BTreeSet::new(), &content, TIME.into()).unwrap();
            assert_eq!(result.title, "确认项目工作范围");
            assert_eq!(result.handoff_brief, brief);
            assert_eq!(meta.title.as_deref(), Some(result.title.as_str()));
        }
        for content in [brief.into(), format!("标题：字\n{brief}"), format!("标题：{}\n{brief}", "字".repeat(25))] {
            let (result, _) = prepare_destination(&store, "source", "new".into(), vec![], BTreeSet::new(), &content, TIME.into()).unwrap();
            assert_eq!(result.title, "原始项目（续）");
            assert!(result.handoff_brief.contains(brief));
        }
    }

    #[test]
    fn active_and_empty_sources_are_rejected_and_reservations_release() {
        let state = AgentState::default();
        let (cancel, _) = tokio::sync::watch::channel(false);
        state.active.lock().unwrap().insert(
            "run".into(),
            ActiveRun {
                session_id: "source".into(),
                cancel,
                text: Arc::default(),
            },
        );
        assert!(
            matches!(reserve(&state, "source"), Err(ref message) if message.contains("正在生成中"))
        );
        let other = reserve(&state, "other").unwrap();
        assert_eq!(check_available(&state, "other").unwrap_err(), BUSY);
        assert!(reserve(&state, "other").is_err());
        drop(other);
        assert!(reserve(&state, "other").is_ok());
        let mut interrupted = run("source");
        interrupted.status = super::super::RunStatus::Interrupted;
        let store = Sessions {
            runs: vec![interrupted, run("another")],
            ..Default::default()
        };
        assert!(
            matches!(Source::read(&store, "source", TIME.parse().unwrap(), true), Err(ref message) if message == EMPTY)
        );
    }

    #[test]
    fn new_session_inherits_valid_mount_and_verified_ids_without_modifying_source() {
        let path = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("asaba-handoff-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        let path = path.to_str().unwrap().to_owned();
        let folder =
            tauri::async_runtime::block_on(super::super::validated_workspaces(vec![path.clone()])).unwrap();
        assert_eq!(folder.len(), 1);
        let mut first = run("source");
        first.cards = vec![
            card(
                ActionPlan::Project {
                    change: ProjectChange::NewProject {
                        project_title: "项目".into(),
                        outcome: "交付".into(),
                        action_title: Some("任务".into()),
                        workspace_kind: None,
                        milestones: vec![],
                        bound_folder: None, bound_folders: vec![],
                    },
                    expected_project_updated_at: None,
                },
                true,
            ),
            card(
                ActionPlan::SaveNote {
                    title: "笔记".into(),
                    markdown: "正文".into(),
                    sources: vec![],
                    taxonomy: Default::default(),
                },
                true,
            ),
            card(
                ActionPlan::SaveNote {
                    title: "草稿".into(),
                    markdown: "正文".into(),
                    sources: vec![],
                    taxonomy: Default::default(),
                },
                false,
            ),
        ];
        let project = format!("project-asaba-{}", first.cards[0].card.id());
        let task = format!("task-asaba-{}", first.cards[0].card.id());
        let note = format!("notes/asaba-{}", first.cards[1].card.id());
        let pending = first.cards[2].card.id().to_owned();
        let mut store = Sessions {
            runs: vec![first],
            meta: HashMap::from([(
                "source".into(),
                SessionMeta {
                    title: Some("工作记录（续）".into()),
                    workspace_folders: folder.clone(),
                    project_id: Some("p".into()),
                    project_title: Some("实验".into()),
                    handoff_resource_ids: BTreeSet::from(["noteId=notes/asaba-earlier".into()]),
                    ..Default::default()
                },
            )]),
        };
        let before = serde_json::to_value(&store).unwrap();
        let (result, meta) = prepare_destination(
            &store,
            "source",
            "new".into(),
            folder.clone(),
            BTreeSet::new(),
            &format!("  ## 核心目标与已定约束\n目标。任务 `{task}`，另提到 `{project}-other`。  "),
            TIME.into(),
        )
        .unwrap();
        assert_eq!(result.workspace_folders, folder);
        assert_eq!(result.project_id.as_deref(), Some("p"));
        assert_eq!(result.project_title.as_deref(), Some("实验"));
        assert_eq!(result.title, "工作记录（续）");
        assert_eq!(result.source_session_id, "source");
        assert_eq!(meta.handoff_created_at.as_deref(), Some(TIME));
        assert!(result.handoff_brief.starts_with("## 核心目标"));
        let (_, index) = result
            .handoff_brief
            .split_once("## 已确认资源索引")
            .unwrap();
        assert!(index
            .lines()
            .any(|line| line == format!("- projectId={project}")));
        assert!(index.contains(&format!("noteId={note}")));
        assert!(index.contains("noteId=notes/asaba-earlier"));
        assert!(!index.contains(&pending));
        assert!(!index.contains(&task));
        assert!(meta
            .handoff_resource_ids
            .contains(&format!("taskId={task}")));
        store.meta.insert("new".into(), meta);
        let written: Value =
            serde_json::from_slice(&store.encode_preserving_history().unwrap()).unwrap();
        assert_eq!(written["runs"], before["runs"]);
        assert_eq!(written["meta"]["source"], before["meta"]["source"]);
        std::fs::remove_dir(&path).unwrap();
        let invalid =
            tauri::async_runtime::block_on(super::super::validated_workspaces(vec![path])).unwrap_or_default();
        let (result, _) = prepare_destination(
            &store,
            "source",
            "invalid".into(),
            invalid,
            BTreeSet::new(),
            "简报",
            TIME.into(),
        )
        .unwrap();
        assert!(result.workspace_folder.is_none());
    }

    #[test]
    fn brief_limit_keeps_ids_after_truncation_and_rejects_empty_text() {
        let ids = BTreeSet::from(["noteId=notes/asaba-confirmed".to_owned()]);
        let result = finalize_brief(
            &format!("{} `notes/asaba-confirmed`", "字".repeat(4_000)),
            &ids,
        )
        .unwrap();
        assert!(result.chars().count() <= BRIEF_CHARS);
        assert!(result.ends_with("- noteId=notes/asaba-confirmed"));
        assert!(finalize_brief(" \n ", &ids).is_err());
        let title = continuation_title(&"字".repeat(60));
        assert_eq!(title.chars().count(), 60);
        assert_eq!(title, continuation_title(&title));
    }
}
