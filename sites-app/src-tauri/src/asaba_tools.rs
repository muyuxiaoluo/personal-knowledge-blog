use crate::{
    asaba_note_taxonomy::{normalize_tags, NoteCategory, NoteTaxonomy},
    asaba_image_search::{self, SearchImages, VisualItem},
    asaba_profile, asaba_web_search, companion_codex::clip, companion_worker,
};
use chrono::{Days, Local, TimeZone};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{pool::PoolConnection, Row, Sqlite, SqliteConnection};
#[cfg(test)]
use sqlx::{sqlite::SqliteConnectOptions, Connection};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
};
use tauri::Manager;
use uuid::Uuid;

mod document_extract;
mod document_vision;
pub(crate) mod folder_explore;
pub(crate) mod project_docs;
mod project_workspaces;
use project_workspaces::{project_proposal, query_projects, PROJECT_PROPOSAL_DESCRIPTION};
#[cfg(test)]
pub(super) use project_workspaces::revision as project_revision_from;
#[cfg(all(test, windows))]
use folder_explore::is_cloud_reparse_tag;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum PersistedRef {
    Project { id: String },
    Task { id: String },
    Note { id: String },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WorkspaceKind {
    #[default]
    Goal,
    Maintenance,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "mode",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum ProjectChange {
    NewProject {
        project_title: String,
        outcome: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace_kind: Option<WorkspaceKind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action_title: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        milestones: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bound_folder: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        bound_folders: Vec<String>,
    },
    UpdateProject {
        project_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        outcome: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace_kind: Option<WorkspaceKind>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        add_milestones: Vec<String>,
    },
    AddAction {
        project_id: String,
        action_title: String,
    },
    UpdateCheckpoint {
        project_id: String,
        checkpoint: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action_title: Option<String>,
        #[serde(default)]
        mark_checked: bool,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ActionPlan {
    Project {
        change: ProjectChange,
        expected_project_updated_at: Option<String>,
    },
    SaveNote {
        title: String,
        markdown: String,
        sources: Vec<String>,
        #[serde(flatten)]
        taxonomy: NoteTaxonomy,
    },
    UpdateProfile {
        markdown: String,
        summary: String,
    },
    McpToolCall {
        server_id: String,
        server_name: String,
        tool_name: String,
        display_name: String,
        arguments: Value,
        destructive: bool,
        binding_revision: String,
    },
    Worker {
        title: String,
        repository: String,
        task_brief: String,
        project_id: Option<String>,
        base: String,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ActionCard {
    ProjectProposal {
        id: String,
        title: String,
        summary: String,
        payload: ProjectChange,
        confirmed: bool,
    },
    NoteProposal {
        id: String,
        title: String,
        markdown: String,
        #[serde(flatten)]
        taxonomy: NoteTaxonomy,
        confirmed: bool,
    },
    ProfileProposal {
        id: String,
        summary: String,
        markdown: String,
        confirmed: bool,
    },
    McpToolCall {
        id: String,
        server_id: String,
        server_name: String,
        tool_name: String,
        display_name: String,
        summary: String,
        arguments_preview: String,
        destructive: bool,
        confirmed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ok: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result_summary: Option<String>,
    },
    CuratedPicks {
        id: String,
        badge: String,
        items: Vec<Pick>,
        #[serde(skip_serializing_if = "Option::is_none")]
        note_content_to_save: Option<String>,
        confirmed: bool,
    },
    VisualGallery {
        id: String,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
        items: Vec<VisualItem>,
    },
    WorkerDispatch {
        id: String,
        title: String,
        repository: String,
        task_brief: String,
        confirmed: bool,
    },
    WorkerResult {
        job_id: String,
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        diff_preview: Option<String>,
        applied: bool,
    },
}

impl ActionCard {
    pub(super) fn id(&self) -> &str {
        match self {
            Self::ProjectProposal { id, .. }
            | Self::NoteProposal { id, .. }
            | Self::ProfileProposal { id, .. }
            | Self::McpToolCall { id, .. }
            | Self::CuratedPicks { id, .. }
            | Self::VisualGallery { id, .. }
            | Self::WorkerDispatch { id, .. } => id,
            Self::WorkerResult { job_id, .. } => job_id,
        }
    }

    pub(super) fn confirmed(&self) -> bool {
        match self {
            Self::ProjectProposal { confirmed, .. }
            | Self::NoteProposal { confirmed, .. }
            | Self::ProfileProposal { confirmed, .. }
            | Self::McpToolCall { confirmed, .. }
            | Self::CuratedPicks { confirmed, .. }
            | Self::WorkerDispatch { confirmed, .. } => *confirmed,
            Self::WorkerResult { .. } | Self::VisualGallery { .. } => false,
        }
    }

    pub(super) fn confirm(&mut self, plan: &ActionPlan) {
        match (self, plan) {
            (
                Self::ProjectProposal {
                    title,
                    summary,
                    payload,
                    confirmed,
                    ..
                },
                ActionPlan::Project { change, .. },
            ) => {
                let (new_title, new_summary) = change.preview();
                *title = new_title.into();
                *summary = new_summary.into();
                *payload = change.clone();
                *confirmed = true;
            }
            (
                Self::NoteProposal {
                    title,
                    markdown,
                    taxonomy,
                    confirmed,
                    ..
                },
                ActionPlan::SaveNote {
                    title: edited_title,
                    markdown: edited,
                    taxonomy: edited_taxonomy,
                    ..
                },
            ) => {
                *title = edited_title.clone();
                *markdown = edited.clone();
                *taxonomy = edited_taxonomy.clone();
                *confirmed = true;
            }
            (
                Self::ProfileProposal { markdown, confirmed, .. },
                ActionPlan::UpdateProfile { markdown: edited, .. },
            ) => {
                *markdown = edited.clone();
                *confirmed = true;
            }
            (Self::McpToolCall { confirmed, .. }, ActionPlan::McpToolCall { .. }) => {
                *confirmed = true;
            }
            (
                Self::CuratedPicks {
                    note_content_to_save,
                    confirmed,
                    ..
                },
                ActionPlan::SaveNote { markdown, .. },
            ) => {
                *note_content_to_save = Some(markdown.clone());
                *confirmed = true;
            }
            (
                Self::WorkerDispatch {
                    task_brief,
                    confirmed,
                    ..
                },
                ActionPlan::Worker {
                    task_brief: edited, ..
                },
            ) => {
                *task_brief = edited.clone();
                *confirmed = true;
            }
            _ => {}
        }
    }
}

impl ProjectChange {
    fn preview(&self) -> (&str, &str) {
        match self {
            Self::NewProject {
                project_title,
                outcome,
                ..
            } => (project_title, outcome),
            Self::AddAction { action_title, .. } => (action_title, "为已有项目新增行动"),
            Self::UpdateProject { project_title, outcome, .. } => (
                project_title.as_deref().unwrap_or("修改项目建议"),
                outcome.as_deref().unwrap_or("更新已有项目"),
            ),
            Self::UpdateCheckpoint { checkpoint, mark_checked, .. } => (
                if *mark_checked { "记录巡检结论" } else { "更新项目断点" },
                checkpoint,
            ),
        }
    }

    fn normalized(self) -> Result<Self, String> {
        Ok(match self {
            Self::NewProject {
                project_title,
                outcome,
                workspace_kind,
                action_title,
                mut milestones,
                bound_folder,
                bound_folders,
            } => {
                if workspace_kind == Some(WorkspaceKind::Maintenance) {
                    milestones.clear();
                }
                if milestones.len() > 8 {
                    return Err("最多可添加八个阶段。".into());
                }
                Self::NewProject {
                    project_title: checked(project_title, 160)?,
                    outcome: checked(outcome, 1200)?,
                    workspace_kind,
                    action_title: action_title.map(|value| checked(value, 160)).transpose()?,
                    milestones: milestones
                        .into_iter()
                        .map(|value| checked(value, 160))
                        .collect::<Result<_, _>>()?,
                    bound_folder,
                    bound_folders,
                }
            }
            Self::UpdateProject { project_id, project_title, outcome, workspace_kind, mut add_milestones } => {
                if workspace_kind == Some(WorkspaceKind::Maintenance) {
                    add_milestones.clear();
                }
                if add_milestones.len() > 8 {
                    return Err("最多可添加八个阶段。".into());
                }
                if project_title.is_none() && outcome.is_none() && workspace_kind.is_none() && add_milestones.is_empty() {
                    return Err("请至少填写名称、目标、形态或追加阶段中的一项。".into());
                }
                Self::UpdateProject {
                    project_id: checked(project_id, 300)?,
                    project_title: project_title.map(|value| checked(value, 160)).transpose()?,
                    outcome: outcome.map(|value| checked(value, 1200)).transpose()?,
                    workspace_kind,
                    add_milestones: add_milestones.into_iter().map(|value| checked(value, 160)).collect::<Result<_, _>>()?,
                }
            }
            Self::AddAction {
                project_id,
                action_title,
            } => Self::AddAction {
                project_id: checked(project_id, 300)?,
                action_title: checked(action_title, 160)?,
            },
            Self::UpdateCheckpoint { project_id, checkpoint, action_title, mark_checked } => Self::UpdateCheckpoint {
                project_id: checked(project_id, 300)?,
                checkpoint: checked(checkpoint, 400)?,
                action_title: action_title.map(|value| checked(value, 160)).transpose()?,
                mark_checked,
            },
        })
    }
}

impl ActionPlan {
    pub(super) fn persisted_ref(&self, id: &str) -> Option<PersistedRef> {
        match self {
            Self::Project {
                change: ProjectChange::NewProject { .. },
                ..
            } => Some(PersistedRef::Project {
                id: format!("project-asaba-{id}"),
            }),
            Self::Project {
                change: ProjectChange::AddAction { .. },
                ..
            } => Some(PersistedRef::Task {
                id: format!("task-asaba-{id}"),
            }),
            Self::Project {
                change: ProjectChange::UpdateCheckpoint { project_id, .. } | ProjectChange::UpdateProject { project_id, .. }, ..
            } => Some(PersistedRef::Project { id: project_id.clone() }),
            Self::SaveNote { .. } => Some(PersistedRef::Note {
                id: format!("notes/asaba-{id}"),
            }),
            Self::Worker { .. } | Self::UpdateProfile { .. } | Self::McpToolCall { .. } => None,
        }
    }

    pub(super) fn card(&self) -> ActionCard {
        let id = Uuid::new_v4().to_string();
        match self {
            Self::Project { change, .. } => {
                let (title, summary) = change.preview();
                ActionCard::ProjectProposal {
                    id,
                    title: title.into(),
                    summary: summary.into(),
                    payload: change.clone(),
                    confirmed: false,
                }
            }
            Self::SaveNote {
                title, markdown, taxonomy, ..
            } => ActionCard::NoteProposal {
                id,
                title: title.clone(),
                markdown: markdown.clone(),
                taxonomy: taxonomy.clone(),
                confirmed: false,
            },
            Self::UpdateProfile { markdown, summary } => ActionCard::ProfileProposal {
                id,
                summary: summary.clone(),
                markdown: markdown.clone(),
                confirmed: false,
            },
            Self::McpToolCall { server_id, server_name, tool_name, display_name, arguments, destructive, .. } => ActionCard::McpToolCall {
                id, server_id: server_id.clone(), server_name: server_name.clone(), tool_name: tool_name.clone(),
                display_name: display_name.clone(), summary: format!("执行「{display_name}」"),
                arguments_preview: arguments.to_string(), destructive: *destructive, confirmed: false,
                ok: None, result_summary: None,
            },
            Self::Worker {
                title,
                repository,
                task_brief,
                ..
            } => ActionCard::WorkerDispatch {
                id,
                title: title.clone(),
                repository: repository.clone(),
                task_brief: task_brief.clone(),
                confirmed: false,
            },
        }
    }

    pub(super) fn edited(&self, patch: Option<Value>) -> Result<Self, String> {
        let Some(patch) = patch else {
            return Ok(self.clone());
        };
        let edits = patch.as_object().ok_or("编辑内容必须是对象。")?;
        let mut draft = serde_json::to_value(self).map_err(|_| "无法编码动作。")?;
        let (target, allowed) = match self {
            Self::Project {
                change: ProjectChange::NewProject { .. },
                ..
            } => (
                &mut draft["change"],
                &["projectTitle", "outcome", "workspaceKind", "actionTitle", "milestones"][..],
            ),
            Self::Project {
                change: ProjectChange::AddAction { .. },
                ..
            } => (&mut draft["change"], &["actionTitle"][..]),
            Self::Project {
                change: ProjectChange::UpdateCheckpoint { .. }, ..
            } => (&mut draft["change"], &["checkpoint", "actionTitle"][..]),
            Self::Project {
                change: ProjectChange::UpdateProject { .. }, ..
            } => (&mut draft["change"], &["projectTitle", "outcome"][..]),
            Self::SaveNote { .. } => (&mut draft, &["title", "markdown", "category", "tags"][..]),
            Self::UpdateProfile { .. } => (&mut draft, &["markdown"][..]),
            Self::McpToolCall { .. } => return Err("外部工具的确认参数不可更改。".into()),
            Self::Worker { .. } => (&mut draft, &["taskBrief"][..]),
        };
        for (name, value) in edits {
            if !allowed.contains(&name.as_str()) {
                return Err("待确认动作的类型和目标已锁定。".into());
            }
            target[name] = value.clone();
        }
        decode::<Self>(draft)?.normalized()
    }

    pub(super) async fn revalidate(&self, app: &tauri::AppHandle) -> Result<(), String> {
        if let Self::Project { change: ProjectChange::NewProject { bound_folder, bound_folders, .. }, .. } = self {
            for folder in bound_folders.iter().chain(bound_folder.iter()) {
                folder_explore::validate_workspace_root(folder)?;
            }
        }
        if let Self::Project {
            change,
            expected_project_updated_at,
        } = self
        {
            let actual = project_revision(app, change).await?;
            validate_project_revision(actual.as_deref(), expected_project_updated_at.as_deref())?;
        }
        if let Self::SaveNote {
            taxonomy: NoteTaxonomy { project_id: Some(id), .. }, ..
        } = self {
            let mut db = acquire(app).await?;
            validate_note_project(&mut db, id).await?;
        }
        Ok(())
    }

    fn normalized(self) -> Result<Self, String> {
        Ok(match self {
            Self::Project {
                change,
                expected_project_updated_at,
            } => Self::Project {
                change: change.normalized()?,
                expected_project_updated_at,
            },
            Self::SaveNote {
                title,
                markdown,
                sources,
                mut taxonomy,
            } => {
                taxonomy.tags = normalize_tags(taxonomy.tags, &[], 4);
                taxonomy.project_id = taxonomy.project_id.map(|id| checked(id, 300)).transpose()?;
                Self::SaveNote { title: checked(title, 160)?, markdown: checked(markdown, 4000)?, sources, taxonomy }
            }
            Self::UpdateProfile { markdown, summary } => {
                asaba_profile::validate_profile_size(&markdown)?;
                if markdown.trim().is_empty() {
                    return Err("个人档案内容不能为空。".into());
                }
                Self::UpdateProfile { markdown, summary: checked(summary, 120)? }
            }
            plan @ Self::McpToolCall { .. } => plan,
            Self::Worker {
                title,
                repository,
                task_brief,
                project_id,
                base,
            } => Self::Worker {
                title: checked(title, 100)?,
                repository,
                task_brief: checked(task_brief, 4000)?,
                project_id,
                base,
            },
        })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Pick {
    title: String,
    reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    price_or_tag: Option<String>,
    url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) image_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Picks {
    badge: Option<String>,
    items: Vec<Pick>,
    note_content_to_save: Option<String>,
}

const PICK_TAG_MAX_CHARS: usize = 40;

impl Picks {
    fn present(self, searched: &HashSet<String>) -> Result<ToolOutput, String> {
        if !(1..=3).contains(&self.items.len()) {
            return Err("精选需要一至三条来源。".into());
        }
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        for pick in self.items {
            let url = asaba_web_search::public_url(&pick.url)
                .filter(|url| searched.contains(url) && seen.insert(url.clone()))
                .ok_or("精选链接必须来自本轮搜索结果，且不得重复。")?;
            items.push(Pick {
                title: checked(pick.title, 160)?,
                reason: checked(pick.reason, 300)?,
                price_or_tag: pick
                    .price_or_tag
                    .map(|value| checked(value, PICK_TAG_MAX_CHARS))
                    .transpose()?,
                url,
                image_url: pick.image_url.and_then(|value| asaba_image_search::image_url(&value)),
            });
        }
        let note_content_to_save = self
            .note_content_to_save
            .map(|value| checked(value, 4000))
            .transpose()?;
        let badge = self
            .badge
            .map(|value| checked(value, 80))
            .transpose()?
            .unwrap_or_else(|| "精选".into());
        let plan = note_content_to_save
            .as_ref()
            .map(|markdown| ActionPlan::SaveNote {
                title: badge.clone(),
                markdown: markdown.clone(),
                sources: items.iter().map(|item| item.url.clone()).collect(),
                taxonomy: NoteTaxonomy { category: Some(NoteCategory::Sources), ..Default::default() },
            });
        Ok(ToolOutput::card(
            ActionCard::CuratedPicks {
                id: Uuid::new_v4().to_string(),
                badge,
                items,
                note_content_to_save,
                confirmed: false,
            },
            plan,
        ))
    }
}

pub(super) struct ToolOutput {
    pub(super) value: Value,
    pub(super) card: Option<(ActionCard, Option<ActionPlan>)>,
}

impl ToolOutput {
    pub(super) fn card(card: ActionCard, plan: Option<ActionPlan>) -> Self {
        Self {
            value: json!({"cardId":card.id(),"status":if plan.is_some() { "awaiting_confirmation" } else { "presented" }}),
            card: Some((card, plan)),
        }
    }

    fn proposal(plan: ActionPlan) -> Self {
        Self::card(plan.card(), Some(plan))
    }
}

fn decode<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|_| "工具参数的字段或类型不正确。".into())
}

pub(super) fn checked(value: String, limit: usize) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > limit {
        return Err(format!("文本应为 1 到 {limit} 个字符。"));
    }
    Ok(value.into())
}

#[cfg(test)]
mod mounted_proposal_tests {
    use super::*;
    #[test]
    fn mounted_binding_is_backend_supplied_and_cannot_be_forged_or_edited() {
        let fixture = folder_explore::tests::Fixture::new();
        let folder = folder_explore::display_path(&fixture.0);
        let value = json!({"mode":"new_project","projectTitle":"目录立项","outcome":"明确目标","bindMountedFolder":true});
        assert!(project_proposal(value.clone(), &[]).unwrap_err().contains("尚未挂载"));
        let change = project_proposal(value.clone(), &[folder.clone()]).unwrap();
        assert_eq!(serde_json::to_value(&change).unwrap()["boundFolder"], folder);
        let mut forged = value; forged["boundFolder"] = json!(&folder);
        assert!(project_proposal(forged, &[folder.clone()]).is_err());
        let plan = ActionPlan::Project { change, expected_project_updated_at: None };
        assert!(plan.edited(Some(json!({"boundFolder":"C:/other"}))).is_err());
        assert_eq!(serde_json::to_value(plan.edited(Some(json!({"projectTitle":"微调"}))).unwrap()).unwrap()["change"]["boundFolder"], folder);
        assert!(project_proposal(json!({"mode":"add_action","projectId":"p","actionTitle":"下一步","bindMountedFolder":true}),&[folder.clone()]).is_err());
        assert!(project_proposal(json!({"mode":"new_project","projectTitle":"项目","outcome":"目标","bindMountedFolder":"true"}),&[folder.clone()]).is_err());
        let old = project_proposal(json!({"mode":"new_project","projectTitle":"旧卡片","outcome":"无绑定"}), &[]).unwrap();
        assert!(serde_json::to_value(old).unwrap().get("boundFolder").is_none());
    }

    #[test]
    fn edits_workspace_kind_and_reads_historical_session_plans() {
        let original = json!({"type":"project","change":{
            "mode":"new_project","projectTitle":"历史项目","outcome":"完成实验","milestones":["第一阶段"]
        },"expectedProjectUpdatedAt":null});
        let old: ActionPlan = serde_json::from_value(original.clone()).unwrap();
        let ActionPlan::Project { change: ProjectChange::NewProject { workspace_kind, .. }, .. } = &old else {
            panic!("expected a new project");
        };
        assert_eq!(workspace_kind.unwrap_or_default(), WorkspaceKind::Goal);
        assert_eq!(serde_json::to_value(&old).unwrap(), original);
        let maintenance = old.edited(Some(json!({"workspaceKind":"maintenance"}))).unwrap();
        let change = &serde_json::to_value(&maintenance).unwrap()["change"];
        assert_eq!(change["workspaceKind"], "maintenance");
        assert!(change.get("milestones").is_none());
        let goal = maintenance.edited(Some(json!({"workspaceKind":"goal","milestones":["验证"]}))).unwrap();
        assert_eq!(serde_json::to_value(goal).unwrap()["change"]["milestones"], json!(["验证"]));
        assert!(old.edited(Some(json!({"workspaceKind":"other"}))).is_err());
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectsInput {
    project_id: Option<String>,
    query: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchInput {
    query: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AttachmentInput {
    attachment_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteInput {
    title: String,
    markdown: String,
    category: Option<NoteCategory>,
    #[serde(default)]
    tags: Vec<String>,
    project_id: Option<String>,
}

impl NoteInput {
    fn plan(self) -> Result<ActionPlan, String> {
        ActionPlan::SaveNote {
            title: self.title, markdown: self.markdown, sources: Vec::new(),
            taxonomy: NoteTaxonomy { category: self.category, tags: self.tags, project_id: self.project_id },
        }.normalized()
    }
}

pub(super) const PROFILE_UPDATE_TOOL: &str = "propose_profile_update";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProfileInput {
    summary: String,
    markdown: String,
}

pub(super) fn propose_profile_update(value: Value) -> Result<ToolOutput, String> {
    let ProfileInput { summary, markdown } = decode(value)?;
    let plan = ActionPlan::UpdateProfile { summary, markdown }.normalized()?;
    Ok(ToolOutput::proposal(plan))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkerInput {
    title: String,
    repository: Option<String>,
    project_id: Option<String>,
    task_brief: String,
}

fn function(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({"type":"function","function":{"name":name,"description":description,"parameters":{
        "type":"object","properties":properties,"required":required,"additionalProperties":false
    }}})
}

pub(super) fn tool_definitions() -> Vec<Value> {
    let string = json!({"type":"string"});
    vec![
        function("read_user_profile", "只读个人档案。", json!({}), &[]),
        function(PROFILE_UPDATE_TOOL, "生成待用户确认的个人档案更新卡。markdown 必须是完整的 profile.md，包含应保留的现有内容，UTF-8 不超过 32 KiB。",
            json!({"summary":{"type":"string","maxLength":120},"markdown":string}), &["summary","markdown"]),
        function("query_projects", "无参返回活跃项目精简摘要。用 projectId 或 query 查看匹配项目详情、行动、进展和公开运维指令。", json!({"projectId":string,"query":string}), &[]),
        function("list_folder_tree", "浏览授权目录树。多目录时省略 folder 可列出各目录的顶层结构，指定编号、唯一目录名或完整绑定路径可深入查看。", json!({"projectId":string,"folder":string,"subPath":string,"maxDepth":{"type":"integer","minimum":1,"maximum":4}}), &[]),
        function("search_folder_content", "在授权目录中检索 UTF-8 文本及 DOCX、PDF、PPTX、XLSX 正文的关键词，忽略大小写；可按扩展名缩小范围。省略 folder 可跨多个已挂载目录检索。", json!({"query":{"type":"string","minLength":1,"maxLength":120},"projectId":string,"folder":string,"subPath":string,"fileExt":string}), &["query"]),
        function("read_folder_file", "按行分页读取授权目录内的文本及 DOCX、PDF、PPTX、XLSX 正文，富文档支持最多 50 MiB。path 必须为相对路径，多目录时用 folder 指定目录，或在 path 前加目录名。", json!({"path":string,"projectId":string,"folder":string,"startLine":{"type":"integer","minimum":1},"maxLines":{"type":"integer","minimum":1,"maximum":260}}), &["path"]),
        function("inspect_document_image", "使用视觉模型查看授权目录中 DOCX 的指定嵌入图片（用 imageIndex，从 1 开始）或 PDF 的指定页（用 page，从 1 开始），用于解读实验曲线、框图、公式或复杂扫描页。",
            json!({"path":string,"question":{"type":"string","maxLength":300},"projectId":string,"folder":string,"imageIndex":{"type":"integer","minimum":1},"page":{"type":"integer","minimum":1}}), &["path","question"]),
        function("search_notes", "按关键词检索本地笔记与文章。", json!({"query":string}), &["query"]),
        function("read_window_timeline", "读取今日前台应用停留时长与近期窗口标题。窗口标题只能说明前台显示过什么，不能证明用户做过什么。", json!({}), &[]),
        function("search_project_history", "按关键词检索项目的历史决定、进展日志、已确认成果、观察记录和提案评估。可选 projectId。", json!({"query":string,"projectId":string}), &["query"]),
        function("read_finance_reminders", "读取本地订阅汇总、七天扣费提醒和待结清挂账。仅在用户询问这些财务事项时使用。金额单位为分。", json!({}), &[]),
        function("read_ambient_sensors", "只读天气、近七天睡眠步数、体感备注和餐食摘要、今日专注及 AI 资讯缓存。", json!({}), &[]),
        function("web_search", "用公开关键词检索网页，返回可引用来源。", json!({"query":string}), &["query"]),
        function("search_images", "用公开关键词只读检索参考图并显示对话图廊。请勿把用户私密资料传给图片源。",
            json!({"query":{"type":"string","minLength":1,"maxLength":128},"caption":{"type":"string","maxLength":120},
                "count":{"type":"integer","minimum":1,"maximum":4,"default":4}}), &["query"]),
        function("read_local_file", "读取本轮明确附带文件的正文。使用附件 ID。", json!({"attachmentId":string}), &["attachmentId"]),
        function("save_note", "生成待用户确认的笔记保存卡，附上合适的大类与短标签。projectId 仅用已知的准确项目 ID。",
            json!({"title":string,"markdown":string,"category":{"type":"string","enum":["knowledge","practice","reflection","sources"]},
                "tags":{"type":"array","maxItems":4,"items":{"type":"string","maxLength":24}},"projectId":string}), &["title","markdown"]),
        function("propose_project_change", PROJECT_PROPOSAL_DESCRIPTION,
            json!({"mode":{"type":"string","enum":["new_project","add_action","update_checkpoint","update_project"]},"projectTitle":string,
                "outcome":{"type":"string","description":"1–2 句人话（建议 30–80 字），只说交付结果或服务职责，省略每周工时、细目、历史进展和断点。"},
                "workspaceKind":{"type":"string","enum":["goal","maintenance"],"description":"用于立项或修改已有项目。有明确交付物或阶段目标选 goal，持续运维选 maintenance 并省略 milestones。"},
                "projectId":string,"actionTitle":{"type":"string","description":"一次可着手的具体一步，建议 15–90 分钟；跨周阶段放入 milestones。"},
                "checkpoint":{"type":"string","maxLength":400,"description":"2–3 句白话（建议 40–120 字），只写上次停在哪、下次先做什么。省略提交哈希、公式推导、多支线排期和断点标题前缀。"},"markChecked":{"type":"boolean"},
                "milestones":{"type":"array","maxItems":8,"items":string},"bindMountedFolder":{"type":"boolean","description":"仅 new_project 可用，true 时由后端填入当前会话已挂载目录并在确认立项后自动绑定。"}}), &["mode"]),
        function("dispatch_cli_worker", "生成待确认的 Codex 委托。提供用户本次明示的仓库路径或已有项目 ID。",
            json!({"title":string,"repository":string,"projectId":string,"taskBrief":string}), &["title","taskBrief"]),
        function("present_curated_picks", "呈现至多三条有来源的精选，存档文字可选。priceOrTag 上限 40 字符，促销备注写入 reason。",
            json!({"badge":string,"items":{"type":"array","minItems":1,"maxItems":3,"items":{"type":"object",
                "properties":{"title":string,"reason":string,"priceOrTag":{"type":"string","maxLength":PICK_TAG_MAX_CHARS},"url":string,
                    "imageUrl":{"type":"string","description":"可选，仅使用本轮 search_images 为同一来源返回的图片 URL。省略时自动尝试补图。"}},
                "required":["title","reason","url"],"additionalProperties":false}},"noteContentToSave":string}), &["items"]),
    ]
}

pub(super) fn activity(name: &str) -> &'static str {
    match name {
        "read_user_profile" => "读取个人档案",
        PROFILE_UPDATE_TOOL => "准备个人档案更新",
        "query_projects" => "查询项目",
        "list_folder_tree" => "浏览文件夹目录树",
        "search_folder_content" => "检索文件夹内容",
        "read_folder_file" => "读取文件夹文件",
        "inspect_document_image" => "查看文档图片",
        "search_notes" => "检索本地笔记",
        "read_window_timeline" => "读取窗口时间轴",
        "search_project_history" => "检索项目历史",
        "read_finance_reminders" => "读取订阅与挂账提醒",
        "read_ambient_sensors" => "读取本地传感器",
        "web_search" => "检索公开资料",
        "search_images" => "检索参考图",
        "read_local_file" => "读取附件",
        "save_note" => "准备笔记草稿",
        "propose_project_change" => "准备项目建议",
        "dispatch_cli_worker" => "准备 Codex 委托",
        "present_curated_picks" => "整理精选",
        _ => "处理工具调用",
    }
}

fn mentions_repository_path(input: &str, path: &str) -> bool {
    let normalize = |value: &str| {
        let value = value.replace('\\', "/");
        if cfg!(windows) {
            value.to_lowercase()
        } else {
            value
        }
    };
    normalize(input).contains(&normalize(path))
}

pub(super) struct Tools<'a> {
    pub(super) app: &'a tauri::AppHandle,
    pub(super) client: &'a reqwest::Client,
    pub(super) user_input: &'a str,
    pub(super) attachments: Attachments,
    pub(super) searched: HashSet<String>,
    pub(super) searched_pages: Vec<(String, String)>,
    pub(super) verified_images: Vec<VisualItem>,
    pub(super) workspace_folders: Vec<String>,
}

impl Tools<'_> {
    pub(super) async fn execute(&mut self, name: &str, value: Value) -> Result<ToolOutput, String> {
        let value = match name {
            "read_user_profile" => {
                let _: Empty = decode(value)?;
                let (profile_md, memory) = futures_util::future::try_join(
                    asaba_profile::profile(self.app),
                    asaba_profile::memory_snapshot(self.app),
                ).await?;
                json!({
                    "markdown": profile_md,
                    "memoryMarkdown": memory.markdown,
                    "memoryUpdatedAt": memory.updated_at,
                })
            }
            "query_projects" => {
                let bindings = companion_worker::bound_repositories(self.app)?;
                let mut db = acquire(self.app).await?;
                query_projects(&mut db, decode(value)?, &bindings).await?
            }
            "list_folder_tree" | "search_folder_content" | "read_folder_file" => {
                let bindings = companion_worker::bound_repositories(self.app)?;
                let workspace = self.workspace_folders.clone();
                let name = name.to_owned();
                let cache = self.app.path().app_cache_dir().ok().map(|dir| dir.join("asaba-doc-cache"));
                tauri::async_runtime::spawn_blocking(move || {
                    folder_explore::execute(&name, &bindings, &workspace, value, cache.as_deref())
                })
                .await
                .map_err(|_| "无法读取项目文件夹。")??
            }
            "inspect_document_image" => {
                let bindings = companion_worker::bound_repositories(self.app)?;
                let workspace = self.workspace_folders.clone();
                let request = tauri::async_runtime::spawn_blocking(move || {
                    document_vision::prepare(&bindings, &workspace, value)
                }).await.map_err(|_| "无法提取文档图片。")??;
                let key = tauri::async_runtime::spawn_blocking(crate::deepseek_api::deepseek_api_key)
                    .await.map_err(|_| "无法读取视觉服务凭据。")?
                    .map_err(|_| "查看文档图片需要配置 DeepSeek 官方 API Key。")?;
                document_vision::inspect(self.client, &key, request).await?
            }
            "search_notes" => {
                let args: SearchInput = decode(value)?;
                let mut db = acquire(self.app).await?;
                search_notes(&mut db, &checked(args.query, 128)?).await?
            }
            "read_window_timeline" => {
                let _: Empty = decode(value)?;
                crate::asaba::window_timeline_for_agent(self.app)?
            }
            "search_project_history" => {
                let args: ProjectsInput = decode(value)?;
                let query = checked(args.query.ok_or("请输入项目历史关键词。")?, 128)?;
                let id = args.project_id.map(|value| checked(value, 300)).transpose()?;
                let mut db = acquire(self.app).await?;
                search_project_history(&mut db, &query, id.as_deref()).await?
            }
            "read_finance_reminders" => {
                let _: Empty = decode(value)?;
                let mut db = acquire(self.app).await?;
                read_finance_reminders(&mut db, &Local::now().format("%Y-%m-%d").to_string()).await?
            }
            "read_ambient_sensors" => {
                let _: Empty = decode(value)?;
                let mut db = acquire(self.app).await?;
                ambient(&mut db, Local::now()).await?
            }
            "web_search" => {
                let args: SearchInput = decode(value)?;
                let query = checked(args.query, 128)?;
                let key =
                    tauri::async_runtime::spawn_blocking(crate::deepseek_api::deepseek_api_key)
                        .await
                        .map_err(|_| "无法读取联网检索凭据。")?
                        .map_err(|_| "联网检索需要配置 DeepSeek 官方 API Key。")?;
                let sources = asaba_web_search::search(self.client, &key, &query, 8).await?;
                self.searched
                    .extend(sources.iter().map(|source| source.url.clone()));
                self.searched_pages = sources.iter().map(|source| (source.url.clone(), source.title.clone())).collect();
                json!({"sources":sources})
            }
            "search_images" => {
                let (query, caption, count) = decode::<SearchImages>(value)?.validated()?;
                let items = asaba_image_search::search(self.app, self.client, &query, count, &self.searched_pages).await;
                self.searched.extend(items.iter().map(|item| item.source_url.clone()));
                self.verified_images.extend(items.iter().cloned());
                return Ok(image_gallery(query, caption, items));
            }
            "read_local_file" => {
                let args: AttachmentInput = decode(value)?;
                self.attachments.read(&args.attachment_id).await?
            }
            "save_note" => {
                let args: NoteInput = decode(value)?;
                let plan = args.plan()?;
                plan.revalidate(self.app).await?;
                return Ok(ToolOutput::proposal(plan));
            }
            PROFILE_UPDATE_TOOL => return propose_profile_update(value),
            "propose_project_change" => {
                let change = project_proposal(value, &self.workspace_folders)?;
                let expected_project_updated_at = project_revision(self.app, &change).await?;
                return Ok(ToolOutput::proposal(ActionPlan::Project {
                    change,
                    expected_project_updated_at,
                }));
            }
            "dispatch_cli_worker" => {
                let args: WorkerInput = decode(value)?;
                let supplied = args
                    .repository
                    .map(|path| checked(path, 2048))
                    .transpose()?;
                let project_id = args.project_id.map(|id| checked(id, 300)).transpose()?;
                let explicitly_requested = supplied.as_ref().is_some_and(|path| mentions_repository_path(self.user_input, path));
                let (repository, base) = companion_worker::agent_repository(
                    self.app,
                    project_id.as_deref(),
                    supplied.as_deref(),
                    explicitly_requested,
                )
                .await?;
                return Ok(ToolOutput::proposal(
                    ActionPlan::Worker {
                        title: args.title,
                        repository,
                        task_brief: args.task_brief,
                        project_id,
                        base,
                    }
                    .normalized()?,
                ));
            }
            "present_curated_picks" => {
                let mut output = decode::<Picks>(value)?.present(&self.searched)?;
                if let Some((ActionCard::CuratedPicks { items, .. }, _)) = &mut output.card {
                    enrich_picks(items, &self.verified_images).await;
                }
                return Ok(output);
            }
            _ => return Err("未知工具。".into()),
        };
        Ok(ToolOutput { value, card: None })
    }
}

pub(super) fn image_gallery(query: String, caption: Option<String>, items: Vec<VisualItem>) -> ToolOutput {
    let value = json!({"query":query,"items":items});
    let card = (!items.is_empty()).then(|| (ActionCard::VisualGallery {
        id: Uuid::new_v4().to_string(), query, caption, items,
    }, None));
    ToolOutput { value, card }
}

async fn enrich_picks(items: &mut [Pick], verified: &[VisualItem]) {
    futures_util::future::join_all(items.iter_mut().map(|pick| async move {
        let matching = verified.iter().filter(|image| image.source_url == pick.url);
        let supplied = pick.image_url.take();
        pick.image_url = matching.clone()
            .find(|image| supplied.as_deref() == Some(&image.image_url))
            .or_else(|| matching.clone().next())
            .map(|image| image.image_url.clone());
        if pick.image_url.is_none() {
            pick.image_url = asaba_image_search::extract_og_image(&pick.url).await;
        }
    })).await;
}

async fn acquire(app: &tauri::AppHandle) -> Result<PoolConnection<Sqlite>, String> {
    let databases = app.state::<tauri_plugin_sql::DbInstances>();
    crate::database::acquire(&databases)
        .await
        .map_err(db_error)?
        .ok_or_else(|| "本机资料库尚未打开。".into())
}

#[cfg(test)]
async fn open_readonly(path: &std::path::Path) -> Result<SqliteConnection, String> {
    let mut options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false)
        .pragma("query_only", "ON")
        .busy_timeout(std::time::Duration::from_secs(2));
    if cfg!(windows) {
        options = options.serialized(true).statement_cache_capacity(0);
    }
    SqliteConnection::connect_with(&options)
        .await
        .map_err(db_error)
}

fn db_error(error: sqlx::Error) -> String {
    match &error {
        sqlx::Error::Database(error) if error.code().as_deref() == Some("5") => {
            "本机资料库繁忙，请稍后再试。".into()
        }
        _ => "本机资料库暂不可读取。".into(),
    }
}

async fn has_table(db: &mut SqliteConnection, table: &str) -> Result<bool, String> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)")
        .bind(table)
        .fetch_one(db)
        .await
        .map_err(db_error)
}

pub(super) async fn read_receipt(
    app: &tauri::AppHandle,
    action_id: &str,
) -> Result<Option<PersistedRef>, String> {
    let mut db = acquire(app).await?;
    read_receipt_from(&mut db, action_id).await
}

async fn read_receipt_from(
    db: &mut SqliteConnection,
    action_id: &str,
) -> Result<Option<PersistedRef>, String> {
    if !has_table(&mut *db, "app_meta").await? {
        return Ok(None);
    }
    let record: Option<String> = sqlx::query_scalar("SELECT value FROM app_meta WHERE key=?")
        .bind(format!("asaba_agent_action:{action_id}"))
        .fetch_optional(&mut *db)
        .await
        .map_err(db_error)?;
    record
        .map(|record| serde_json::from_str(&record).map_err(|_| "写入回执格式不正确。".into()))
        .transpose()
}

pub(super) async fn read_receipt_project_revision(app: &tauri::AppHandle, action_id: &str) -> Result<Option<String>, String> {
    let mut db = acquire(app).await?;
    sqlx::query_scalar("SELECT value FROM app_meta WHERE key=?")
        .bind(format!("asaba_agent_project_revision:{action_id}"))
        .fetch_optional(&mut *db)
        .await
        .map_err(db_error)
}

pub(super) async fn project_revision(app: &tauri::AppHandle, change: &ProjectChange) -> Result<Option<String>, String> {
    if matches!(change, ProjectChange::NewProject { .. }) {
        return Ok(None);
    }
    let mut db = acquire(app).await?;
    project_workspaces::revision(&mut db, change).await
}

pub(super) fn validate_project_revision(actual: Option<&str>, expected: Option<&str>) -> Result<(), String> {
    if actual == expected { Ok(()) } else { Err("项目已变化，请重新生成建议。".into()) }
}

async fn validate_note_project(db: &mut SqliteConnection, id: &str) -> Result<(), String> {
    let found: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM projects WHERE id=? AND is_draft=0 AND status!='completed')")
        .bind(id).fetch_one(db).await.map_err(db_error)?;
    found.then_some(()).ok_or_else(|| "笔记关联项目不可用，请重新选择。".into())
}

fn like(query: &str) -> String {
    format!(
        "%{}%",
        query
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    )
}

fn parse_json(text: String) -> Value {
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

async fn articles_have_column(db: &mut SqliteConnection, name: &str) -> Result<bool, String> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pragma_table_info('articles') WHERE name=?)")
        .bind(name)
        .fetch_one(db)
        .await
        .map_err(db_error)
}

async fn search_notes(db: &mut SqliteConnection, query: &str) -> Result<Value, String> {
    let has_project = articles_have_column(&mut *db, "project_id").await?;
    let project = if has_project { "a.project_id" } else { "NULL" };
    let output = |fts: bool| {
        format!(
        "SELECT json_object('id',a.id,'title',substr(a.title,1,160),'collection',a.collection,'projectId',{project},
          'excerpt',CASE WHEN instr(lower(a.body),lower(?1))>0 THEN substr(a.body,max(1,instr(lower(a.body),lower(?1))-60),360)
          ELSE substr(coalesce(nullif(a.summary,''),a.body),1,360) END,'updatedAt',a.updated_at)
         FROM articles a WHERE a.deleted_at IS NULL AND {} ORDER BY a.updated_at DESC,a.id LIMIT 8",
        if fts { "a.id IN (SELECT id FROM articles_fts WHERE articles_fts MATCH ?2)" }
        else { "(a.title LIKE ?2 ESCAPE '\\' OR a.summary LIKE ?2 ESCAPE '\\' OR a.body LIKE ?2 ESCAPE '\\' OR a.tags_json LIKE ?2 ESCAPE '\\')" }
    )
    };
    let mut notes = Vec::new();
    if has_table(&mut *db, "articles_fts").await? {
        let phrase = format!("\"{}\"", query.replace('"', "\"\""));
        notes = sqlx::query_scalar::<_, String>(&output(true))
            .bind(query)
            .bind(phrase)
            .fetch_all(&mut *db)
            .await
            .unwrap_or_default();
    }
    if notes.len() < 8 {
        for row in sqlx::query_scalar::<_, String>(&output(false))
            .bind(query)
            .bind(like(query))
            .fetch_all(&mut *db)
            .await
            .map_err(db_error)?
        {
            if !notes.contains(&row) {
                notes.push(row);
            }
        }
    }
    Ok(json!({"notes":notes.into_iter().take(8).map(parse_json).collect::<Vec<_>>()}))
}

async fn search_project_history(db: &mut SqliteConnection, query: &str, project_id: Option<&str>) -> Result<Value, String> {
    // All SQL fragments are fixed. The query, project and LIKE pattern are bound.
    let log_body = "CASE WHEN body LIKE '行动推进｜%' AND json_valid(substr(body,6))
        THEN trim(coalesce(json_extract(substr(body,6),'$.title'),'') || ' · '
            || coalesce(json_extract(substr(body,6),'$.result'),'') || ' · 下一步：'
            || coalesce(json_extract(substr(body,6),'$.nextFocus'),''))
        ELSE body END";
    let sources = [
        ("project_logs", format!("SELECT id,project_id,created_at AS date,'log' AS entry_type,{log_body} AS content FROM project_logs")),
        ("project_accumulations", "SELECT id,project_id,updated_at AS date,
            CASE kind WHEN 'confirmed_outcome' THEN 'confirmed_outcome' ELSE 'observation' END AS entry_type,
            title || ' · ' || completed_work || ' · ' || takeaway || ' · ' || reference AS content
            FROM project_accumulations".into()),
        ("project_proposals", "SELECT id,project_id,updated_at AS date,'proposal' AS entry_type,
            title || ' · ' || problem || ' · ' || expected_value || ' · ' || cost || ' · ' || status || ' · ' || review_note AS content
            FROM project_proposals".into()),
    ];
    let pattern = like(query);
    let mut entries = Vec::new();
    for (table, source) in sources {
        if !has_table(&mut *db, table).await? {
            continue;
        }
        let sql = format!("SELECT id,project_id,date,entry_type,
            substr(content,max(1,instr(lower(content),lower(?1))-90),420) AS excerpt
            FROM ({source}) WHERE project_id IS NOT NULL AND (?2 IS NULL OR project_id=?2)
            AND content LIKE ?3 ESCAPE '\\' ORDER BY date DESC,id LIMIT 10");
        let rows = sqlx::query(&sql).bind(query).bind(project_id).bind(&pattern)
            .fetch_all(&mut *db).await.map_err(db_error)?;
        for row in rows {
            let excerpt: String = row.get("excerpt");
            let excerpt = excerpt.strip_prefix("接续点｜")
                .and_then(|log| log.splitn(3, '｜').nth(2))
                .unwrap_or(&excerpt)
                .split_whitespace().collect::<Vec<_>>().join(" ");
            entries.push((row.get::<String, _>("date"), row.get::<String, _>("id"),
                json!({"projectId":row.get::<String,_>("project_id"),
                       "type":row.get::<String,_>("entry_type"),
                       "date":row.get::<String,_>("date"),"excerpt":excerpt})));
        }
    }
    entries.sort_unstable_by(|a,b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    Ok(json!({"entries":entries.into_iter().take(10).map(|(_,_,entry)|entry).collect::<Vec<_>>() }))
}

async fn finance_rows(db: &mut SqliteConnection, sql: &str, today: &str) -> Result<Vec<Value>, String> {
    Ok(sqlx::query_scalar::<_, String>(sql)
        .bind(today).fetch_all(db).await.map_err(db_error)?
        .into_iter().map(parse_json).collect())
}

async fn read_finance_reminders(db: &mut SqliteConnection, today: &str) -> Result<Value, String> {
    let has_subscriptions = has_table(&mut *db, "finance_subscriptions").await?;
    let has_settlements = has_table(&mut *db, "finance_pending_settlements").await?;
    let (active, yearly, upcoming, past_due) = if has_subscriptions {
        let (active, yearly): (i64, i64) = sqlx::query_as(
            "SELECT count(*), coalesce(sum(amount_cents * CASE billing_cycle
                WHEN 'monthly' THEN 12 WHEN 'quarterly' THEN 4 ELSE 1 END), 0)
             FROM finance_subscriptions WHERE active=1"
        ).fetch_one(&mut *db).await.map_err(db_error)?;
        let subscription_rows = "SELECT json_object('name',substr(name,1,120),'amountCents',amount_cents,
                'billingCycle',billing_cycle,'nextBillingDate',next_billing_date)
             FROM finance_subscriptions WHERE active=1";
        let upcoming = finance_rows(&mut *db, &format!(
            "{subscription_rows} AND next_billing_date BETWEEN ?1 AND date(?1,'+7 days')
             ORDER BY next_billing_date,id LIMIT 10"), today).await?;
        let past_due = finance_rows(&mut *db, &format!(
            "{subscription_rows} AND next_billing_date<?1 ORDER BY next_billing_date,id LIMIT 10"),
            today).await?;
        (active, yearly, upcoming, past_due)
    } else { (0, 0, Vec::new(), Vec::new()) };

    let (total, remaining, overdue_count, recent, overdue) = if has_settlements {
        let is_overdue = "(CASE WHEN coalesce(expected_return_date,'')='' THEN occurred_at<date(?1,'-30 days') ELSE expected_return_date<?1 END)";
        let totals = format!(
            "SELECT count(*),coalesce(sum(amount_cents-settled_cents),0),coalesce(sum({is_overdue}),0)
             FROM finance_pending_settlements WHERE status='open'");
        let (total, remaining, overdue_count): (i64, i64, i64) = sqlx::query_as(&totals)
            .bind(today).fetch_one(&mut *db).await.map_err(db_error)?;
        let standard = format!(
            "SELECT json_object('kind',kind,'title',substr(title,1,120),'remainingCents',amount_cents-settled_cents,
                'occurredAt',occurred_at,'expectedReturnDate',nullif(expected_return_date,''),
                'overdue',json(CASE WHEN {is_overdue} THEN 'true' ELSE 'false' END))
             FROM finance_pending_settlements WHERE status='open'");
        let recent = finance_rows(&mut *db, &format!("{standard} ORDER BY occurred_at DESC,id LIMIT 10"), today).await?;
        let overdue = finance_rows(&mut *db, &format!("{standard} AND {is_overdue} ORDER BY occurred_at,id LIMIT 10"), today).await?;
        (total, remaining, overdue_count, recent, overdue)
    } else { (0, 0, 0, Vec::new(), Vec::new()) };

    Ok(json!({"asOf":today,
        "subscriptions":{"available":has_subscriptions,"activeCount":active,"monthlyCents":yearly / 12 + i64::from(yearly % 12 >= 6),
            "yearlyCents":yearly,"upcoming":upcoming,"overdue":past_due},
        "settlements":{"available":has_settlements,"openCount":total,"outstandingCents":remaining,
            "overdueCount":overdue_count,"overdue":overdue,"recent":recent}
    }))
}

async fn cache(
    db: &mut SqliteConnection,
    key: &str,
    now: chrono::DateTime<Local>,
) -> Result<Option<Value>, String> {
    if !has_table(db, "dashboard_cache").await? {
        return Ok(None);
    }
    let row = sqlx::query(
        "SELECT payload_json,fetched_at,expires_at FROM dashboard_cache WHERE cache_key=?",
    )
    .bind(key)
    .fetch_optional(db)
    .await
    .map_err(db_error)?;
    Ok(row.and_then(|row| {
        let data = parse_json(row.get("payload_json"));
        if data.is_null() {
            return None;
        }
        let expires: String = row.get("expires_at");
        let stale =
            chrono::DateTime::parse_from_rfc3339(&expires).map_or(true, |value| value <= now);
        Some(json!({"data":data,"fetchedAt":row.get::<String,_>("fetched_at"),"stale":stale}))
    }))
}

async fn ambient(db: &mut SqliteConnection, now: chrono::DateTime<Local>) -> Result<Value, String> {
    let today = now.date_naive();
    let day = today.to_string();
    let since = today
        .checked_sub_days(Days::new(6))
        .ok_or("日期超出范围。")?
        .to_string();
    let focus = if has_table(&mut *db, "focus_sessions").await? {
        let midnight = today
            .and_hms_opt(0, 0, 0)
            .and_then(|time| Local.from_local_datetime(&time).earliest())
            .ok_or("无法确定本地日期起点。")?
            .to_rfc3339();
        Some(sqlx::query_scalar::<_,i64>("SELECT coalesce(sum(duration_seconds),0) FROM focus_sessions
             WHERE ended_at IS NOT NULL AND duration_seconds>0 AND julianday(started_at)>=julianday(?) AND julianday(started_at)<=julianday(?)")
            .bind(midnight).bind(now.to_rfc3339()).fetch_one(&mut *db).await.map_err(db_error)?)
    } else {
        None
    };
    let mut health = BTreeMap::<String, Value>::new();
    if has_table(&mut *db, "health_daily_logs").await? {
        let columns: Vec<String> =
            sqlx::query_scalar("SELECT name FROM pragma_table_info('health_daily_logs')")
                .fetch_all(&mut *db).await.map_err(db_error)?;
        let optional = |name: &'static str| if columns.iter().any(|column| column == name) { name } else { "NULL" };
        let sql = format!(
            "SELECT log_date,steps,sleep_start,sleep_end,{} AS minutes,{} AS feelings,{} AS note
             FROM health_daily_logs WHERE log_date BETWEEN ? AND ?",
            optional("sleep_minutes"), optional("feeling_tags_json"), optional("note"),
        );
        for row in sqlx::query(&sql)
            .bind(&since)
            .bind(&day)
            .fetch_all(&mut *db)
            .await
            .map_err(db_error)?
        {
            let mut record = json!({"steps":row.get::<Option<i64>,_>("steps"),
                "sleepStart":row.get::<String,_>("sleep_start"),"sleepEnd":row.get::<String,_>("sleep_end"),
                "sleepMinutes":row.get::<Option<i64>,_>("minutes")});
            let feelings = health_tags(row.get("feelings"), &["状态不错", "有点困", "脑子发糊", "熬夜后遗症", "偏累"]);
            if !feelings.is_empty() {
                record["feelingTags"] = json!(feelings);
            }
            if let Some(note) = row.get::<Option<String>, _>("note") {
                let note = health_excerpt(&note, 120);
                if !note.is_empty() {
                    record["note"] = json!(note);
                }
            }
            health.insert(row.get("log_date"), record);
        }
    }
    if has_table(&mut *db, "health_xiaomi_days").await? {
        for row in sqlx::query(
            "SELECT log_date,state_json FROM health_xiaomi_days WHERE log_date BETWEEN ? AND ?",
        )
        .bind(&since)
        .bind(&day)
        .fetch_all(&mut *db)
        .await
        .map_err(db_error)?
        {
            let raw = parse_json(row.get("state_json"));
            if !raw["latest"].is_object() {
                continue;
            }
            let entry = health
                .entry(row.get("log_date"))
                .or_insert_with(|| json!({}));
            if entry["steps"].is_null() && raw["stepsLocked"] != true {
                entry["steps"] = raw["latest"]["steps"].clone();
            }
            if entry["sleepMinutes"].is_null()
                && raw["sleepLocked"] != true
                && entry["sleepStart"].as_str().unwrap_or("").is_empty()
            {
                entry["sleepMinutes"] = raw["latest"]["sleep"]["sleepMinutes"].clone();
                entry["sleepStart"] = raw["latest"]["sleep"]["sleepStart"].clone();
                entry["sleepEnd"] = raw["latest"]["sleep"]["sleepEnd"].clone();
            }
            entry["xiaomiSyncedAt"] = raw["syncedAt"].clone();
        }
    }
    let meals = recent_health_meals(&mut *db, &since, &day).await?;
    let weather = if has_table(&mut *db, "dashboard_preferences").await? {
        let location: Option<(Option<f64>,Option<f64>,String)> = sqlx::query_as(
            "SELECT latitude,longitude,timezone FROM dashboard_preferences WHERE id=1 AND weather_enabled=1")
            .fetch_optional(&mut *db).await.map_err(db_error)?;
        if let Some((Some(lat), Some(lon), timezone)) = location {
            cache(&mut *db, &format!("weather:{lat:.4}:{lon:.4}"), now).await?.map(|cached| {
                let data = &cached["data"];
                let forecast = data["daily"].as_array().and_then(|days| days.iter().find(|value| value["date"] == day));
                let current = data["current"]["time"].as_str().filter(|value| value.starts_with(&day)).map(|_| data["current"].clone());
                json!({"timezone":timezone,"current":current,"today":forecast,"fetchedAt":cached["fetchedAt"],"stale":cached["stale"]})
            })
        } else {
            None
        }
    } else {
        None
    };
    let brief = cache(&mut *db, "aihot:brief", now).await?.map(|cached| {
        let data = &cached["data"];
        let daily = (data["daily"]["date"] == day).then(|| data["daily"].clone());
        let items: Vec<_> = data["items"].as_array().into_iter().flatten()
            .filter(|item| item["publishedAt"].as_str().and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .is_some_and(|time| time.with_timezone(&Local).date_naive() == today))
            .take(3).map(|item| json!({"title":item["title"],"summary":item["summary"],"url":item["aihotUrl"]})).collect();
        json!({"daily":daily,"items":items,"fetchedAt":cached["fetchedAt"],"stale":cached["stale"]})
    });
    Ok(json!({"date":day,"weather":weather,"health":health,"meals":meals,"focusSeconds":focus,"aiBrief":brief}))
}

fn health_excerpt(text: &str, limit: usize) -> String {
    let plain: String = text.chars().take(limit * 4)
        .map(|character| if character.is_control() { ' ' } else { character })
        .collect();
    clip(&plain.split_whitespace().collect::<Vec<_>>().join(" "), limit)
}

fn health_tags(encoded: Option<String>, allowlist: &[&str]) -> Vec<String> {
    let value = encoded.map(parse_json).unwrap_or(Value::Null);
    allowlist.iter().filter(|tag| value.as_array().is_some_and(|values|
        values.iter().any(|item| item.as_str() == Some(**tag))))
        .map(|tag| (*tag).into()).collect()
}

async fn recent_health_meals(db: &mut SqliteConnection, since: &str, today: &str) -> Result<Vec<Value>, String> {
    if !has_table(db, "health_meals").await? {
        return Ok(Vec::new());
    }
    let has_tags: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info('health_meals') WHERE name='structure_tags_json')",
    ).fetch_one(&mut *db).await.map_err(db_error)?;
    let tags = if has_tags { "structure_tags_json" } else { "NULL" };
    let rows = sqlx::query(&format!(
        "SELECT meal_date,slot,eaten_at,substr(description,1,640) AS description,{tags} AS tags
         FROM health_meals WHERE meal_date BETWEEN ? AND ? AND length(trim(description))>0
         AND slot IN ('breakfast','lunch','dinner','snack')
         ORDER BY meal_date DESC,eaten_at,slot LIMIT 28",
    )).bind(since).bind(today).fetch_all(&mut *db).await.map_err(db_error)?;
    Ok(rows.into_iter().filter_map(|row| {
        let description = health_excerpt(row.get::<&str, _>("description"), 160);
        if description.is_empty() {
            return None;
        }
        let mut meal = json!({"date":row.get::<String,_>("meal_date"), "slot":row.get::<String,_>("slot"),
            "eatenAt":row.get::<String,_>("eaten_at"), "description":description});
        let selected: Option<String> = row.get("tags");
        if selected.is_some() {
            meal["structureTags"] = json!(health_tags(selected, &[
                "碳水为主", "缺绿叶菜", "蛋白偏少", "蛋白充足", "蔬菜充足", "清淡均衡", "晚餐偏晚", "夜宵/偏晚加餐",
            ]));
        }
        Some(meal)
    }).collect())
}

const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Attachments(Vec<Attachment>);

struct Attachment {
    name: String,
    content: AttachmentContent,
}

enum AttachmentContent {
    Document { format: Option<document_extract::RichFormat>, file: File },
    Image { url: Option<String> },
}

impl Attachments {
    pub(super) fn open(paths: Vec<String>) -> Result<Self, String> {
        if paths.len() > 5 {
            return Err("每轮最多可附带五个文件。".into());
        }
        let mut files = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for path in paths {
            let path = PathBuf::from(path);
            if !path.is_absolute() {
                return Err("附件需要使用本机绝对路径。".into());
            }
            let path = path.canonicalize().map_err(|_| "无法定位附件。")?;
            if !seen.insert(path.clone()) {
                continue;
            }
            if !path.is_file() {
                return Err("附件须为普通文件。".into());
            }
            let name = path.file_name().and_then(|name| name.to_str())
                .ok_or("附件文件名无法读取。")?.to_owned();
            let extension = path.extension().and_then(|v| v.to_str()).unwrap_or_default().to_ascii_lowercase();
            if extension == "doc" {
                return Err(document_extract::LEGACY_DOC_ERROR.into());
            }
            let file = File::open(path).map_err(|_| "无法打开附件。")?;
            let info = file.metadata().map_err(|_| "无法读取附件大小。")?;
            if !info.is_file() {
                return Err("附件须为普通文件。".into());
            }
            let image_mime = match extension.as_str() {
                "png" => Some("image/png"),
                "jpg" | "jpeg" => Some("image/jpeg"),
                "webp" => Some("image/webp"),
                _ => None,
            };
            let content = if let Some(mime) = image_mime {
                if info.len() > MAX_IMAGE_BYTES {
                    return Err("每张图片不能超过 4 MiB。".into());
                }
                AttachmentContent::Image { url: Some(image_data_url(file, mime)?) }
            } else {
                let format = document_extract::RichFormat::from_extension(&extension);
                if format.is_some() && info.len() > document_extract::MAX_RICH_DOC_BYTES {
                    return Err("每份富文档附件不能超过 50 MiB。".into());
                }
                if format.is_none() && info.len() > MAX_TEXT_FILE_BYTES {
                    return Err("每份文本附件不能超过 2 MiB。".into());
                }
                AttachmentContent::Document { format, file }
            };
            files.push(Attachment { name, content });
        }
        Ok(Self(files))
    }

    pub(super) fn prompt_list(&self) -> String {
        self.0
            .iter()
            .enumerate()
            .map(|(index, file)| {
                let name: String = file.name.chars().filter(|char| !char.is_control()).collect();
                let name = clip(&name, 160);
                match file.content {
                    AttachmentContent::Document { .. } => format!("- {}（attachment-{}）", name, index + 1),
                    AttachmentContent::Image { .. } => format!("- [附图：{name}]"),
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub(super) fn take_image_parts(&mut self) -> Vec<Value> {
        self.0.iter_mut().filter_map(|file| {
            let AttachmentContent::Image { url } = &mut file.content else { return None };
            Some(json!({"type":"image_url","image_url":{"url":url.take()?}}))
        }).collect()
    }

    async fn read(&self, id: &str) -> Result<Value, String> {
        let index = id
            .strip_prefix("attachment-")
            .and_then(|value| value.parse::<usize>().ok())
            .and_then(|value| value.checked_sub(1));
        let attachment = index
            .and_then(|index| self.0.get(index))
            .ok_or("只能读取本轮附带的文件。")?;
        let AttachmentContent::Document { file, format } = &attachment.content else {
            return Err("图片由本轮对话直接提供，无须读取正文。".into());
        };
        let mut file = file.try_clone().map_err(|_| "无法读取附件。")?;
        let format = *format;
        let (content, truncated) = tauri::async_runtime::spawn_blocking(move || {
            file.seek(SeekFrom::Start(0))
                .map_err(|_| "无法读取附件。")?;
            if let Some(format) = format {
                let document = document_extract::extract_from_file(file, format)?;
                Ok::<_, String>((document.text, document.truncated))
            } else {
                Ok((attachment_text(file)?, false))
            }
        })
        .await
        .map_err(|_| "附件读取任务失败。")??;
        Ok(
            json!({"name":attachment.name,"text":clip(&content,12_000),"truncated":truncated || content.chars().count()>12_000}),
        )
    }
}

fn image_data_url(reader: impl Read, mime: &str) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut bytes = Vec::new();
    reader.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "无法读取图片。")?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("每张图片不能超过 4 MiB。".into());
    }
    if !crate::attachments::image_has_mime(&bytes, mime) {
        return Err("图片内容损坏、尺寸过大或与扩展名不符。请使用 PNG、JPG 或 WebP。".into());
    }
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn attachment_text(reader: impl Read) -> Result<String, String> {
    let bytes = attachment_bytes(reader)?;
    let value = String::from_utf8(bytes).map_err(|_| "仅支持 UTF-8 文本。")?;
    if value.contains('\0') {
        return Err("仅支持 UTF-8 文本。".into());
    }
    Ok(value)
}

fn attachment_bytes(reader: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_TEXT_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取附件。")?;
    if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Err("文本附件正文不能超过 2 MiB。".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use sqlx::Executor;
    use std::fs;

    #[test]
    fn repository_mentions_allow_mixed_path_separators() {
        let input = r"请在 D:\Work/Asaba\Project 里检查导出功能";
        assert!(mentions_repository_path(input, r"D:/Work\Asaba/Project"));
        assert_eq!(
            mentions_repository_path(input, r"d:/work\asaba/project"),
            cfg!(windows)
        );
        assert!(!mentions_repository_path(input, r"D:\Work\Unrelated"));
    }

    #[test]
    fn ambient_reads_only_recent_health_notes_tags_and_meals() {
        tauri::async_runtime::block_on(async {
            let mut db = SqliteConnection::connect(":memory:").await.unwrap();
            let now = Local.with_ymd_and_hms(2026, 11, 23, 12, 0, 0).unwrap();
            db.execute("CREATE TABLE health_daily_logs(log_date,steps,sleep_start,sleep_end,sleep_minutes,note,feeling_tags_json);
                INSERT INTO health_daily_logs VALUES
                ('2026-11-23',4200,'23:35','07:30',455,'昨晚 赶工','[\"有点困\",\"无关标签\"]'),
                ('2026-11-17',100,'','',NULL,'','[]'),
                ('2026-11-16',100,'23:00','07:00',480,'过期数据','[]');
                CREATE TABLE health_meals(meal_date,slot,eaten_at,description,structure_tags_json);
                INSERT INTO health_meals VALUES
                ('2026-11-23','dinner','21:10','米饭土豆丝','[\"晚餐偏晚\",\"蛋白偏少\"]'),
                ('2026-11-17','lunch','12:30','鸡胸肉西兰花糙米',NULL),
                ('2026-11-16','lunch','12:15','过期餐食',NULL),
                ('2026-11-24','lunch','12:30','未来不返回',NULL),
                ('2026-11-23','snack','','  ',NULL);").await.unwrap();
            let result = ambient(&mut db, now).await.unwrap();
            assert_eq!(result["health"]["2026-11-23"]["feelingTags"], json!(["有点困"]));
            assert_eq!(result["health"]["2026-11-23"]["note"], "昨晚 赶工");
            assert_eq!(result["health"]["2026-11-23"]["sleepMinutes"], 455);
            assert!(result["health"]["2026-11-16"].is_null());
            assert_eq!(result["meals"].as_array().unwrap().len(), 2);
            assert_eq!(result["meals"][0], json!({"date":"2026-11-23","slot":"dinner",
                "eatenAt":"21:10","description":"米饭土豆丝","structureTags":["蛋白偏少","晚餐偏晚"]}));
            assert_eq!(result["meals"][1]["date"], "2026-11-17");
            assert!(result["meals"][1].get("structureTags").is_none());
            assert_eq!(health_excerpt("有点困\n\0昨晚赶工", 120), "有点困 昨晚赶工");
        });
    }

    #[test]
    fn finance_reminders_are_bounded_and_compatible_with_missing_tables() {
        use sqlx::Connection as _;
        tauri::async_runtime::block_on(async {
            let mut db = SqliteConnection::connect(":memory:").await.unwrap();
            let day = "2026-11-23";
            let empty = read_finance_reminders(&mut db, day).await.unwrap();
            assert_eq!(empty["subscriptions"]["available"], false);
            assert_eq!(empty["subscriptions"]["upcoming"], json!([]));
            assert_eq!(empty["subscriptions"]["overdue"], json!([]));
            assert_eq!(empty["settlements"]["available"], false);
            assert_eq!(empty["settlements"]["recent"], json!([]));
            db.execute("CREATE TABLE finance_subscriptions(id,name,amount_cents INTEGER,billing_cycle,next_billing_date,active INTEGER);
                INSERT INTO finance_subscriptions VALUES
                  ('1','云','1212','monthly','2026-11-30',1),
                  ('2','季付','1200','quarterly','2026-12-01',1),
                  ('3','年付','6000','yearly','2026-11-20',1),
                  ('4','停用','9999','monthly','2026-11-23',0);
                CREATE TABLE finance_pending_settlements(id,kind,title,amount_cents INTEGER,settled_cents INTEGER,status,occurred_at,expected_return_date);
                INSERT INTO finance_pending_settlements VALUES
                  ('1','deposit','旧押金',10000,3000,'open','2026-10-23',''),
                  ('2','advance','恰好三十天',5000,0,'open','2026-10-24',''),
                  ('3','lent','预计今天',100,0,'open','2026-09-01','2026-11-23'),
                  ('4','refundable','已结清',100,100,'settled','2026-10-01','');").await.unwrap();
            let result = read_finance_reminders(&mut db, day).await.unwrap();
            assert_eq!(result["subscriptions"]["activeCount"], 3);
            assert_eq!(result["subscriptions"]["monthlyCents"], 2112);
            assert_eq!(result["subscriptions"]["yearlyCents"], 25344);
            assert_eq!(result["subscriptions"]["upcoming"].as_array().unwrap().len(), 1);
            assert_eq!(result["subscriptions"]["upcoming"][0]["nextBillingDate"], "2026-11-30");
            assert_eq!(result["subscriptions"]["overdue"].as_array().unwrap().len(), 1);
            assert_eq!(result["subscriptions"]["overdue"][0]["nextBillingDate"], "2026-11-20");
            assert_eq!(result["settlements"]["openCount"], 3);
            assert_eq!(result["settlements"]["outstandingCents"], 12100);
            assert_eq!(result["settlements"]["overdueCount"], 1);
            assert_eq!(result["settlements"]["overdue"][0]["title"], "旧押金");
        });
    }

    #[test]
    fn oversized_images_and_mislabeled_content_are_rejected() {
        assert!(image_data_url(std::io::repeat(0), "image/png").unwrap_err().contains("4 MiB"));
        assert!(image_data_url(&b"not a png"[..], "image/png").is_err());
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, 1, 1);
            encoder.set_color(png::ColorType::Rgb);
            let mut encoder = encoder.write_header().unwrap();
            encoder.write_image_data(&[10, 25, 40]).unwrap();
        }
        assert!(image_data_url(png_bytes.as_slice(), "image/png").unwrap().starts_with("data:image/png;base64,"));
        assert!(image_data_url(png_bytes.as_slice(), "image/jpeg").is_err());
    }

    #[test]
    fn project_history_searches_legacy_logs_then_merges_outcomes_and_reviews() {
        use sqlx::Connection as _;
        tauri::async_runtime::block_on(async {
            let mut db = SqliteConnection::connect(":memory:").await.unwrap();
            assert_eq!(search_project_history(&mut db, "验收", None).await.unwrap()["entries"], json!([]));
            db.execute(r#"CREATE TABLE project_logs(id TEXT,project_id TEXT,body TEXT,created_at TEXT);
                INSERT INTO project_logs VALUES ('1','p','行动推进｜{"title":"原型","result":"完成验收","nextFocus":"写说明"}','2026-11-20');
                INSERT INTO project_logs VALUES ('2','other','临时验收','2026-11-22');
                INSERT INTO project_logs VALUES ('3','p','测试通过率 95%','2026-11-21');"#).await.unwrap();
            let logs = search_project_history(&mut db, "验收", Some("p")).await.unwrap();
            let entries = logs["entries"].as_array().unwrap();
            assert_eq!(entries.len(), 1);
            assert_eq!(entries[0]["type"], "log");
            assert_eq!(entries[0]["excerpt"], "原型 · 完成验收 · 下一步：写说明");
            assert_eq!(search_project_history(&mut db, "%", None).await.unwrap()["entries"].as_array().unwrap().len(), 1);
            db.execute(r#"CREATE TABLE project_accumulations(id TEXT,project_id TEXT,kind TEXT,title TEXT,completed_work TEXT,takeaway TEXT,reference TEXT,updated_at TEXT);
                INSERT INTO project_accumulations VALUES ('4','p','confirmed_outcome','原型','验收已通过','','','2026-11-23');
                INSERT INTO project_accumulations VALUES ('5','p','other','观察记录','验收时的边界','','','2026-11-21');
                CREATE TABLE project_proposals(id TEXT,project_id TEXT,title TEXT,problem TEXT,expected_value TEXT,cost TEXT,status TEXT,review_note TEXT,updated_at TEXT);
                INSERT INTO project_proposals VALUES ('6','p','方案','','','','accepted','验收中评估为可行','2026-11-22');"#).await.unwrap();
            let results = search_project_history(&mut db, "验收", Some("p")).await.unwrap();
            let kinds: Vec<_> = results["entries"].as_array().unwrap().iter()
                .map(|row| row["type"].as_str().unwrap()).collect();
            assert_eq!(kinds, ["confirmed_outcome", "proposal", "observation", "log"]);
        });
    }

    #[test]
    fn tool_names_are_unique_and_validation_rejects_unknown_arguments() {
        let tools = tool_definitions();
        let names = tools
            .iter()
            .map(|tool| tool["function"]["name"].as_str().unwrap())
            .collect::<HashSet<_>>();
        assert!(!names.contains("inspect_project_folder"));
        for name in ["list_folder_tree", "search_folder_content", "read_folder_file"] {
            assert!(names.contains(name));
        }
        assert_eq!(names.len(), tools.len());
        assert!(decode::<Empty>(json!({})).is_ok());
        assert!(decode::<Empty>(json!({"unexpected":1})).is_err());
        assert!(decode::<ProjectsInput>(json!({"projectId":1})).is_err());
        assert!(decode::<SearchInput>(json!({})).is_err());
        assert!(checked("a".repeat(129), 128).is_err());
        assert!(decode::<AttachmentInput>(json!({"path":"somewhere"})).is_err());
        assert!(decode::<NoteInput>(json!({"markdown":"正文"})).is_err());
        assert!(decode::<WorkerInput>(
            json!({"title":"开发任务","taskBrief":"更新导出说明","command":"extra"})
        )
        .is_err());
        assert!(decode::<ProjectChange>(
            json!({"mode":"add_action","projectId":"p","actionTitle":"A","milestones":[]})
        )
        .is_err());
        let project = decode::<ProjectChange>(json!({"mode":"new_project","projectTitle":"计划","outcome":"产出","milestones":["第一阶段"]})).unwrap().normalized().unwrap();
        assert!(matches!(project, ProjectChange::NewProject { .. }));
        let plan = ActionPlan::Project {
            change: ProjectChange::AddAction {
                project_id: "id".into(),
                action_title: "草案".into(),
            },
            expected_project_updated_at: Some("snapshot".into()),
        };
        assert!(plan.edited(Some(json!({"projectId":"another"}))).is_err());
        assert!(plan.edited(Some(json!({"actionTitle":" "}))).is_err());
        assert_ne!(
            plan.edited(Some(json!({"actionTitle":"编辑后的标题"})))
                .unwrap(),
            plan
        );
    }

    #[test]
    fn image_search_schema_and_gallery_define_read_only_bounded_results() {
        let tools = tool_definitions();
        let schema = &tools.iter().find(|tool| tool["function"]["name"] == "search_images")
            .unwrap()["function"]["parameters"];
        assert_eq!(schema["required"], json!(["query"]));
        assert_eq!(schema["properties"]["count"]["maximum"], 4);
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(activity("search_images"), "检索参考图");
        assert_eq!(decode::<SearchImages>(json!({"query":" 键盘 "})).unwrap().validated().unwrap(),
            ("键盘".into(), None, 4));
        for invalid in [json!({"query":"a","count":0}), json!({"query":"a","count":5}), json!({"query":" "})] {
            assert!(decode::<SearchImages>(invalid).unwrap().validated().is_err());
        }
        assert!(decode::<SearchImages>(json!({"query":"a","file":"local.png"})).is_err());
        assert!(image_gallery("搜索".into(), None, vec![]).card.is_none());
    }

    #[test]
    fn curated_image_is_taken_from_the_verified_pool_for_the_same_source() {
        let url = "https://source.example/page";
        let draft: Picks = decode(json!({"items":[{"title":"外观","reason":"有来源","url":url,
            "imageUrl":"https://unverified.example/other.png"}]})).unwrap();
        let output = draft.present(&HashSet::from([url.to_owned()])).unwrap();
        let (ActionCard::CuratedPicks { mut items, .. }, None) = output.card.unwrap() else { panic!("expected read-only picks"); };
        let verified: Vec<VisualItem> = serde_json::from_value(json!([
            {"title":"测试图","imageUrl":"https://cdn.example/photo.png","sourceUrl":url,"domain":"source.example"},
            {"title":"其他来源","imageUrl":"https://cdn.example/different.png","sourceUrl":"https://source.example/other","domain":"source.example"}
        ])).unwrap();
        tauri::async_runtime::block_on(enrich_picks(&mut items, &verified));
        assert_eq!(items[0].image_url.as_deref(), Some("https://cdn.example/photo.png"));
    }

    #[test]
    fn note_plans_carry_valid_taxonomy_and_keep_the_confirmed_project() {
        let payload = json!({
            "title":"配置记录","markdown":"重启后检查日志","category":"practice",
            "tags":[" ROS2 ","ros2","排查","终端","配置","超出上限"],"projectId":" p "
        });
        let plan = decode::<NoteInput>(payload.clone()).unwrap().plan().unwrap();
        let mut card = plan.card();
        let proposed = serde_json::to_value(&card).unwrap();
        assert_eq!(proposed["category"], "practice");
        assert_eq!(proposed["projectId"], "p");
        assert_eq!(proposed["tags"], json!(["ROS2","排查","终端","配置"]));
        let edited = plan.edited(Some(json!({"category":"knowledge","tags":["日志"]}))).unwrap();
        card.confirm(&edited);
        let confirmed = serde_json::to_value(card).unwrap();
        assert_eq!(confirmed["category"], "knowledge");
        assert_eq!(confirmed["tags"], json!(["日志"]));
        assert_eq!(confirmed["projectId"], "p");
        assert!(plan.edited(Some(json!({"projectId":"another"}))).is_err());
        let mut invalid = payload;
        invalid["category"] = json!("career");
        assert!(decode::<NoteInput>(invalid).is_err());
        let old_card = json!({"id":"old","type":"note_proposal","title":"旧笔记","markdown":"原文","confirmed":false});
        assert!(serde_json::from_value::<ActionCard>(old_card).is_ok());
        tauri::async_runtime::block_on(async {
            use sqlx::Executor;
            let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
            db.execute("CREATE TABLE projects(id,status,is_draft); INSERT INTO projects VALUES('p','active',0),('archived','completed',0),('draft','active',1);").await.unwrap();
            assert!(validate_note_project(&mut db, "p").await.is_ok());
            for id in ["archived", "draft", "missing"] {
                assert!(validate_note_project(&mut db, id).await.is_err());
            }
        });
    }

    #[test]
    fn picks_require_distinct_urls_from_this_run() {
        let found = HashSet::from(["https://example.org/real".to_owned()]);
        let selection = |url: &str| json!({"title":"精选","reason":"有出处","url":url});
        let draft = |items: Vec<Value>| {
            decode::<Picks>(json!({"items":items,"noteContentToSave":"比较结果"})).unwrap()
        };
        let output = draft(vec![selection("https://example.org/real#part")])
            .present(&found)
            .unwrap();
        let (card, note) = output.card.unwrap();
        assert_eq!(
            serde_json::to_value(card).unwrap()["items"][0]["url"],
            "https://example.org/real"
        );
        assert!(
            matches!(note, Some(ActionPlan::SaveNote {
                sources, taxonomy: NoteTaxonomy { category: Some(NoteCategory::Sources), .. }, ..
            }) if sources == ["https://example.org/real"])
        );
        assert!(draft(vec![selection("https://example.org/made-up")])
            .present(&found)
            .is_err());
        assert!(draft(vec![selection("https://example.org/real")])
            .present(&HashSet::new())
            .is_err());
        assert!(draft(vec![
            selection("https://example.org/real"),
            selection("https://example.org/real#duplicate")
        ])
        .present(&found)
        .is_err());
        assert!(draft(vec![]).present(&found).is_err());
    }

    #[test]
    fn pick_tag_accepts_40_characters_and_rejects_41() {
        let url = "https://example.org/real";
        let found = HashSet::from([url.to_owned()]);
        let draft = |tag: &str| {
            decode::<Picks>(json!({"items":[{
                "title":"精选", "reason":"有出处", "priceOrTag":tag, "url":url
            }]}))
            .unwrap()
        };
        let tag = "价".repeat(40);
        let (card, _) = draft(&tag).present(&found).unwrap().card.unwrap();
        assert_eq!(
            serde_json::to_value(card).unwrap()["items"][0]["priceOrTag"],
            tag
        );
        assert_eq!(
            draft(&"价".repeat(41)).present(&found).err().as_deref(),
            Some("文本应为 1 到 40 个字符。")
        );
    }

    #[test]
    fn unlisted_attachments_large_documents_and_bad_docx_are_rejected() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        assert!(runtime
            .block_on(Attachments::default().read("C:/private.txt"))
            .is_err());
        assert!(Attachments::open(vec!["relative.txt".into()]).is_err());
        assert!(attachment_bytes(std::io::repeat(b'a')).is_err());
        let fixture = folder_explore::tests::Fixture::new();
        let path = fixture.0.join("note.docx");
        let paths = vec![folder_explore::display_path(&path)];
        fixture.write("note.docx", b"not a docx");
        let invalid = Attachments::open(paths.clone()).unwrap();
        assert!(runtime.block_on(invalid.read("attachment-1")).is_err());
        drop(invalid);
        let mut archive = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        use std::io::Write;
        archive
            .start_file(
                "word/document.xml",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        archive
            .write_all(b"<w:document><w:p><w:r><w:t>a &amp; b</w:t></w:r></w:p></w:document>")
            .unwrap();
        fixture.write("note.docx", archive.finish().unwrap().into_inner());
        let valid = Attachments::open(paths).unwrap();
        assert_eq!(runtime.block_on(valid.read("attachment-1")).unwrap()["text"], "a & b\n");
    }

    #[cfg(windows)]
    #[test]
    fn only_known_windows_cloud_tags_are_allowed_through_the_reparse_check() {
        use windows_sys::Win32::System::SystemServices::{
            IO_REPARSE_TAG_APPEXECLINK, IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_F,
            IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_ONEDRIVE, IO_REPARSE_TAG_SYMLINK,
        };

        for tag in [
            IO_REPARSE_TAG_CLOUD,
            IO_REPARSE_TAG_CLOUD_F,
            IO_REPARSE_TAG_ONEDRIVE,
        ] {
            assert!(is_cloud_reparse_tag(tag));
        }
        for tag in [
            0,
            IO_REPARSE_TAG_SYMLINK,
            IO_REPARSE_TAG_MOUNT_POINT,
            IO_REPARSE_TAG_APPEXECLINK,
        ] {
            assert!(!is_cloud_reparse_tag(tag));
        }
    }

    #[test]
    fn project_folder_is_read_only_scoped_and_bounded() {
        let fixture = std::env::current_dir().unwrap().join("target").join(format!("asaba-folder-{}", Uuid::new_v4()));
        let root = fixture.join("资料");
        fs::create_dir_all(root.join("chapters")).unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("README.md"), "论文资料").unwrap();
        fs::write(
            root.join("chapters").join("正文.txt"),
            "章".repeat(6_001),
        )
        .unwrap();
        fs::write(fixture.join("outside.txt"), "私密").unwrap();
        fs::write(root.join(".env"), "secret").unwrap();
        for index in 0..100 {
            fs::write(root.join(format!("资料-{index}.txt")), "").unwrap();
        }
        let bindings = HashMap::from([(
            "p".to_owned(),
            vec![root.canonicalize()
                .unwrap()
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_owned()],
        )]);
        let list = |project: &str| {
            folder_explore::execute("list_folder_tree", &bindings, &[], json!({"projectId":project}), None)
        };
        let read = |path: &str| {
            folder_explore::execute("read_folder_file", &bindings, &[], json!({"projectId":"p","path":path}), None)
        };
        let listing = list("p").unwrap();
        assert_eq!(listing["readme"]["text"], "论文资料");
        assert_eq!(listing["count"], 100);
        assert_eq!(listing["truncated"], true);
        assert!(listing["entries"].as_str().unwrap().starts_with("D chapters ("));
        assert!(!listing.to_string().contains("node_modules"));
        let file = read(r"chapters\正文.txt").unwrap();
        assert_eq!(file["hasMore"], true);
        assert_eq!(file["content"].as_str().unwrap().chars().count(), 6_000);
        for path in [
            "../outside.txt",
            r"chapters\..\..\outside.txt",
            "C:/outside.txt",
            "/outside.txt",
            r"\\server\share",
            ".env",
            "node_modules",
            "README.md:secret",
            "chapters/.. /outside.txt",
        ] {
            assert!(read(path).is_err(), "{path}");
        }
        assert!(list("missing").unwrap_err().contains("项目与行动"));

        #[cfg(unix)]
        let link = std::os::unix::fs::symlink(&fixture, root.join("escape"));
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_dir(&fixture, root.join("escape"));
        if link.is_ok() {
            assert!(read("escape/outside.txt").is_err());
            assert!(!list("p").unwrap().to_string().contains("escape"));
            fs::remove_dir(root.join("escape"))
                .or_else(|_| fs::remove_file(root.join("escape")))
                .unwrap();
        }
        fs::remove_dir_all(fixture).unwrap();
    }

    #[test]
    fn queries_legacy_database_without_mutating_or_creating_it() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let path = std::env::temp_dir().join(format!("asaba-{}.db", Uuid::new_v4()));
        runtime.block_on(async {
            assert!(open_readonly(&path).await.is_err());
            assert!(!path.exists());
            let mut fixture = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&path).create_if_missing(true)).await.unwrap();
            fixture.execute("CREATE TABLE articles(id,title,collection,summary,body,tags_json,updated_at,deleted_at,project);
                INSERT INTO articles VALUES('n','中文条目','notes','','同一篇中文笔记','[]','2026-11-20',NULL,'项目');
                INSERT INTO articles VALUES('gone','中文删除','notes','','旧内容','[]','2026-11-21','2026-11-21','项目');
                CREATE VIRTUAL TABLE articles_fts USING fts5(id,title);
                INSERT INTO articles_fts VALUES('n','中文条目'),('gone','中文删除');
                CREATE TABLE health_daily_logs(log_date,steps,sleep_start,sleep_end);
                INSERT INTO health_daily_logs VALUES('2026-11-21',100,'23:00','07:00');
                CREATE TABLE dashboard_cache(cache_key,payload_json,fetched_at,expires_at);
                INSERT INTO dashboard_cache VALUES('aihot:brief','{\"daily\":{\"date\":\"2026-11-21\",\"lead\":\"AI资讯\"},\"items\":[]}',
                    '2026-11-20T00:00:00Z','2026-11-20T03:00:00Z');
                CREATE TABLE focus_sessions(started_at,ended_at,duration_seconds);
                CREATE TABLE projects(id,title,outcome,status,is_draft,planning_mode,updated_at);
                INSERT INTO projects VALUES('p','项目','结果','active',0,'direct','v1');
                CREATE TABLE project_milestones(id,project_id,title,definition_of_done,status,sort_order,due_date);
                CREATE TABLE project_tasks(id,project_id,milestone_id,title,status,due_date,current_focus,waiting_for,resume_action,deleted_at,sort_order);
                INSERT INTO project_tasks VALUES('t','p',NULL,'等答复','waiting','','','答复','催办',NULL,10);
                INSERT INTO project_tasks VALUES('deleted','p',NULL,'删除','next','','','','','deleted',20);
                CREATE TABLE project_logs(id,project_id,task_id,kind,body,created_at);
                INSERT INTO project_logs VALUES('a','p','t','general','旧日志','2026-11-20'),('b','p','t','general','新日志','2026-11-21');
                CREATE TABLE app_meta(key TEXT PRIMARY KEY,value TEXT);
                INSERT INTO app_meta VALUES('asaba_agent_action:action','{\"type\":\"note\",\"id\":\"notes/asaba-action\"}');").await.unwrap();
            let start = Local.with_ymd_and_hms(2026,11,21,0,0,0).unwrap();
            for (time, end, length) in [(start-chrono::Duration::minutes(5),true,600),(start+chrono::Duration::hours(1),true,300),(start+chrono::Duration::hours(2),false,500)] {
                sqlx::query("INSERT INTO focus_sessions VALUES(?,?,?)").bind(time.to_rfc3339())
                    .bind(end.then(|| (time+chrono::Duration::minutes(10)).to_rfc3339())).bind(length).execute(&mut fixture).await.unwrap();
            }
            fixture.close().await.unwrap();
            let mut connection = open_readonly(&path).await.unwrap();
            assert!(connection.execute("CREATE TABLE cant_write(x)").await.is_err());
            let found = search_notes(&mut connection, "中文").await.unwrap();
            assert_eq!(found["notes"].as_array().unwrap().len(),1);
            assert_eq!(found["notes"][0]["id"],"n");
            let reading = ambient(&mut connection, Local.with_ymd_and_hms(2026,11,21,12,0,0).unwrap()).await.unwrap();
            assert_eq!(reading["health"]["2026-11-21"]["steps"],100);
            assert!(reading["health"]["2026-11-21"]["sleepMinutes"].is_null());
            assert!(reading["health"]["2026-11-21"].get("feelingTags").is_none());
            assert!(reading["health"]["2026-11-21"].get("note").is_none());
            assert_eq!(reading["meals"], json!([]));
            assert_eq!(reading["focusSeconds"],300);
            assert_eq!(reading["aiBrief"]["stale"],true);
            assert!(reading["weather"].is_null());
            let projects = query_projects(&mut connection, ProjectsInput { project_id:None,query:None }, &HashMap::from([("p".into(),vec!["D:/资料".into()])])).await.unwrap();
            assert_eq!(projects["projects"][0]["boundFolder"],"D:/资料");
            assert_eq!(projects["projects"][0]["linkedNoteCount"],1);
            assert_eq!(projects["projects"][0]["actions"].as_array().unwrap().len(),1);
            assert_eq!(projects["projects"][0]["actions"][0]["id"],"t");
            assert_eq!(projects["projects"][0]["logs"][0]["body"],"新日志");
            assert_eq!(read_receipt_from(&mut connection,"action").await.unwrap(),Some(PersistedRef::Note{id:"notes/asaba-action".into()}));
            connection.close().await.unwrap();
        });
        std::fs::remove_file(path).unwrap();
    }
}
