use super::{broadcast_card, with_sessions, ActionConfirmResult, Sessions};
use crate::asaba_mcp::{self, McpExecutionResult, McpState};
use crate::asaba_tools::{self, ActionCard, ActionPlan, PersistedRef, ProjectChange};
use serde_json::Value;
use tauri::Manager;

type Confirmation = (String, String, ActionCard);

enum McpConfirmation {
    Cached(McpExecutionResult),
    Uncertain,
    Execute(ActionPlan),
}

pub(super) async fn confirm_mcp(
    app: &tauri::AppHandle,
    action_id: &str,
    edits: Option<Value>,
) -> Result<ActionConfirmResult, String> {
    let state = app.state::<McpState>();
    let _confirmation = state.confirmations.lock().await;
    let next = with_sessions(app, |store| {
        let (_, _, entry) = store.card_mut(action_id).ok_or("找不到待确认动作。")?;
        if let ActionCard::McpToolCall { confirmed: true, ok: Some(ok), result_summary: Some(summary), .. } = &entry.card {
            return Ok((McpConfirmation::Cached(McpExecutionResult { ok: *ok, summary: summary.clone() }), false));
        }
        if edits.is_some() {
            return Err("外部工具的确认参数不可更改。".into());
        }
        if entry.frozen {
            return Ok((McpConfirmation::Uncertain, false));
        }
        Ok((McpConfirmation::Execute(entry.freeze(None)?), true))
    })?;
    let result = match next {
        McpConfirmation::Cached(result) => return Ok(ActionConfirmResult::McpExecuted { ok: result.ok, summary: result.summary }),
        McpConfirmation::Uncertain => McpExecutionResult {
            ok: false, summary: "上次执行的结果未能保存，请先核对外部系统。".into(),
        },
        McpConfirmation::Execute(plan) => asaba_mcp::call_confirmed_tool(app, &plan).await,
    };
    let summary = asaba_mcp::receipt_summary(&result.summary);
    let (session_id, run_id, card) = with_sessions(app, |store| {
        let (session_id, run_id, entry) = store.card_mut(action_id).ok_or("找不到待确认动作。")?;
        let Some(plan @ ActionPlan::McpToolCall { .. }) = entry.plan.as_ref().filter(|_| entry.frozen) else {
            return Err("找不到已冻结的外部工具动作。".into());
        };
        let ActionCard::McpToolCall { ok, result_summary, .. } = &mut entry.card else {
            return Err("外部工具回执与确认卡不匹配。".into());
        };
        *ok = Some(result.ok);
        *result_summary = Some(summary.clone());
        entry.card.confirm(plan);
        Ok(((session_id.to_owned(), run_id.to_owned(), entry.card.clone()), true))
    })?;
    broadcast_card(app, session_id, run_id, card);
    Ok(ActionConfirmResult::McpExecuted { ok: result.ok, summary })
}

impl Sessions {
    pub(super) fn confirm_action(
        &mut self,
        action_id: &str,
        reference: Option<&PersistedRef>,
        revision: Option<&str>,
    ) -> Result<Option<Confirmation>, String> {
        let run = self
            .runs
            .iter_mut()
            .find(|run| run.cards.iter().any(|entry| entry.card.id() == action_id))
            .ok_or("找不到待确认动作。")?;
        let entry = run
            .cards
            .iter_mut()
            .find(|entry| entry.card.id() == action_id)
            .ok_or("找不到待确认动作。")?;
        let plan = entry.plan.as_ref().ok_or("这张卡片没有待确认动作。")?;
        if let Some(reference) = reference {
            entry.check_receipt(reference)?;
        } else if !entry.frozen || !matches!(plan, ActionPlan::Worker { .. } | ActionPlan::UpdateProfile { .. }) {
            return Err("这张卡片没有可直接确认的动作。".into());
        }
        if entry.card.confirmed() {
            return Ok(None);
        }
        // Confirmation can apply edited titles. Keep the title already sent to the model.
        entry.history_title = Some(crate::companion_codex::clip(entry.summary_parts().1, 100));
        entry.card.confirm(plan);
        let committed = (
            run.session_id.clone(),
            run.run_id.clone(),
            entry.card.clone(),
        );
        if let (
            Some(new),
            ActionPlan::Project {
                change,
                expected_project_updated_at: Some(old),
            },
        ) = (revision, plan)
        {
            let change = change.clone();
            let old = old.clone();
            for sibling in &mut run.cards {
                if sibling.frozen || sibling.card.confirmed() {
                    continue;
                }
                let Some(ActionPlan::Project {
                    change: pending,
                    expected_project_updated_at: expected,
                }) = &mut sibling.plan
                else {
                    continue;
                };
                if expected.as_deref() == Some(old.as_str()) && advances(&change, pending) {
                    *expected = Some(new.to_owned());
                }
            }
        }
        Ok(Some(committed))
    }
}

fn advances(committed: &ProjectChange, pending: &ProjectChange) -> bool {
    use ProjectChange::{AddAction, UpdateCheckpoint};
    match (committed, pending) {
        (
            AddAction { project_id, .. },
            AddAction {
                project_id: pending_id,
                ..
            }
            | UpdateCheckpoint {
                project_id: pending_id,
                ..
            },
        )
        | (
            UpdateCheckpoint { project_id, .. },
            AddAction {
                project_id: pending_id,
                ..
            },
        ) => project_id == pending_id,
        _ => false,
    }
}

pub(super) fn mark_confirmed(
    app: &tauri::AppHandle,
    action_id: &str,
    reference: Option<&PersistedRef>,
    revision: Option<&str>,
) -> Result<(), String> {
    let update = with_sessions(app, |store| {
        let update = store.confirm_action(action_id, reference, revision)?;
        let changed = update.is_some();
        Ok((update, changed))
    })?;
    if let Some((session_id, run_id, card)) = update {
        broadcast_card(app, session_id, run_id, card);
    }
    Ok(())
}

pub(super) async fn receipt_matches(
    app: &tauri::AppHandle,
    action_id: &str,
    reference: &PersistedRef,
) -> Result<bool, String> {
    match asaba_tools::read_receipt(app, action_id).await? {
        Some(receipt) if receipt == *reference => Ok(true),
        Some(_) => Err("写入回执与确认动作不匹配。".into()),
        None => Ok(false),
    }
}

pub(super) async fn mark_repository_committed(
    app: &tauri::AppHandle,
    action_id: &str,
    reference: &PersistedRef,
    plan: &ActionPlan,
    reported_revision: Option<&str>,
) -> Result<(), String> {
    let mut revision = None;
    if let ActionPlan::Project {
        change,
        expected_project_updated_at: Some(_),
    } = plan
    {
        // The transactional receipt also supports recovery after the window or app closes.
        let written = asaba_tools::read_receipt_project_revision(app, action_id).await?;
        if let Some(written) = written {
            let actual = asaba_tools::project_revision(app, change)
                .await
                .ok()
                .flatten();
            if verified_revision(reported_revision, &written, actual.as_deref()) {
                revision = Some(written);
            }
        }
    }
    mark_confirmed(app, action_id, Some(reference), revision.as_deref())
}

fn verified_revision(reported: Option<&str>, written: &str, actual: Option<&str>) -> bool {
    reported.is_none_or(|reported| reported == written)
        && asaba_tools::validate_project_revision(actual, Some(written)).is_ok()
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use super::*;
    use crate::asaba_agent::{RunStatus, StoredCard, StoredRun};
    use sqlx::{Connection, SqliteConnection};

    const T0: &str = "2026-11-26T00:00:00.000Z";
    const T1: &str = "2026-11-26T00:00:00.001Z";
    const T2: &str = "2026-11-26T00:00:00.002Z";
    const T3: &str = "2026-11-26T00:00:00.003Z";

    fn card(id: &str, project_id: &str, checkpoint: bool) -> StoredCard {
        let change = if checkpoint {
            ProjectChange::UpdateCheckpoint {
                project_id: project_id.into(),
                checkpoint: id.into(),
                action_title: None,
                mark_checked: false,
            }
        } else {
            ProjectChange::AddAction {
                project_id: project_id.into(),
                action_title: id.into(),
            }
        };
        StoredCard {
            card: ActionCard::ProjectProposal {
                id: id.into(),
                title: id.into(),
                summary: id.into(),
                payload: change.clone(),
                confirmed: false,
            },
            plan: Some(ActionPlan::Project {
                change,
                expected_project_updated_at: Some(T0.into()),
            }),
            frozen: false,
            history_title: None,
        }
    }

    fn run(id: &str, cards: Vec<StoredCard>) -> StoredRun {
        StoredRun {
            run_id: id.into(),
            session_id: "session".into(),
            input: String::new(),
            attachment_list: String::new(),
            confirmed_context: String::new(),
            local_date: None,
            announced_action_ids: vec![],
            assistant_text: String::new(),
            turn_messages: Vec::new(),
            status: RunStatus::Completed,
            created_at: T0.into(),
            updated_at: T0.into(),
            error: None,
            cards,
            worker_results: vec![],
            usage: None,
        }
    }

    #[test]
    fn profile_proposal_validates_streamed_markdown_and_serializes_confirmation() {
        let limit = crate::asaba_profile::MAX_PROFILE_BYTES as usize;
        let arguments = json!({"summary":"补充近期目标","markdown":"a".repeat(limit)}).to_string();
        let frame = json!({"choices":[{"finish_reason":"tool_calls","delta":{"tool_calls":[{
            "index":0,"id":"profile","function":{"name":asaba_tools::PROFILE_UPDATE_TOOL,"arguments":arguments}
        }]}}]});
        let mut decoder = super::super::StreamDecoder::default();
        decoder.push(format!("data: {frame}\n\n").as_bytes(), &mut |_| Ok(())).unwrap();
        let completion = decoder.finish().unwrap();
        let input = serde_json::from_str(&completion.calls[0].arguments).unwrap();
        let proposal = asaba_tools::propose_profile_update(input).unwrap();
        assert_eq!(proposal.value["status"], "awaiting_confirmation");
        let (card, plan) = proposal.card.unwrap();
        assert!(matches!(card, ActionCard::ProfileProposal { confirmed: false, .. }));
        let id = card.id().to_owned();
        let mut sessions = Sessions {
            runs: vec![run("profile-run", vec![StoredCard { card, plan, frozen: false, history_title: None }])],
            ..Default::default()
        };
        assert!(sessions.confirm_action(&id, None, None).is_err());
        let (_, _, entry) = sessions.card_mut(&id).unwrap();
        assert!(entry.freeze(Some(json!({"markdown":"中文".repeat(limit / 6 + 1)}))).is_err());
        assert!(entry.freeze(Some(json!({"summary":"改写说明"}))).is_err());
        let edited = "# 个人档案\n\n## 近期目标\n准备答辩\n";
        entry.freeze(Some(json!({"markdown":edited}))).unwrap();
        let (_, _, confirmed) = sessions.confirm_action(&id, None, None).unwrap().unwrap();
        assert_eq!(serde_json::to_value(confirmed).unwrap(), json!({
            "id":id,"type":"profile_proposal","summary":"补充近期目标","markdown":edited,"confirmed":true
        }));
        assert!(sessions.confirm_action(&id, None, None).unwrap().is_none());
    }

    async fn fixture() -> SqliteConnection {
        let mut db = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE projects(id TEXT PRIMARY KEY, status TEXT, is_draft INTEGER, updated_at TEXT)")
            .execute(&mut db).await.unwrap();
        sqlx::query("INSERT INTO projects VALUES ('p', 'active', 0, ?)")
            .bind(T0)
            .execute(&mut db)
            .await
            .unwrap();
        db
    }

    fn proposal<'a>(store: &'a Sessions, id: &str) -> (&'a ProjectChange, &'a str) {
        let Some(ActionPlan::Project {
            change,
            expected_project_updated_at: Some(expected),
        }) = &store.card(id).unwrap().plan
        else {
            panic!("missing project proposal");
        };
        (change, expected)
    }

    async fn revalidate(
        db: &mut SqliteConnection,
        store: &Sessions,
        id: &str,
    ) -> Result<(), String> {
        let (change, expected) = proposal(store, id);
        let actual = asaba_tools::project_revision_from(db, change).await?;
        asaba_tools::validate_project_revision(actual.as_deref(), Some(expected))
    }

    fn freeze(store: &mut Sessions, id: &str) -> PersistedRef {
        store
            .card_mut(id)
            .unwrap()
            .2
            .freeze(None)
            .unwrap()
            .persisted_ref(id)
            .unwrap()
    }

    async fn write_revision(db: &mut SqliteConnection, revision: &str) {
        sqlx::query("UPDATE projects SET updated_at=? WHERE id='p'")
            .bind(revision)
            .execute(db)
            .await
            .unwrap();
    }

    async fn commit(db: &mut SqliteConnection, store: &mut Sessions, id: &str, next: &str) {
        revalidate(db, store, id).await.unwrap();
        let reference = freeze(store, id);
        write_revision(db, next).await;
        let actual = asaba_tools::project_revision_from(db, proposal(store, id).0)
            .await
            .unwrap();
        assert!(verified_revision(Some(next), next, actual.as_deref()));
        store
            .confirm_action(id, Some(&reference), actual.as_deref())
            .unwrap();
    }

    #[test]
    fn three_same_project_cards_confirm_against_each_successive_revision() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let mut frozen = card("frozen", "p", false);
            frozen.freeze(None).unwrap();
            let mut store = Sessions {
                runs: vec![
                    run(
                        "first",
                        vec![
                            card("a", "p", false),
                            card("b", "p", false),
                            card("c", "p", true),
                            card("other-project", "q", false),
                            frozen,
                        ],
                    ),
                    run("second", vec![card("other-run", "p", false)]),
                ],
                ..Sessions::default()
            };
            commit(&mut db, &mut store, "a", T1).await;
            assert_eq!(proposal(&store, "b").1, T1);
            assert_eq!(proposal(&store, "c").1, T1);
            for id in ["frozen", "other-project", "other-run"] {
                assert_eq!(proposal(&store, id).1, T0);
            }
            commit(&mut db, &mut store, "b", T2).await;
            commit(&mut db, &mut store, "c", T3).await;
            assert!(["a", "b", "c"]
                .iter()
                .all(|id| store.card(id).unwrap().card.confirmed()));
            assert_eq!(proposal(&store, "a").1, T0);
        });
    }

    #[test]
    fn checkpoint_advances_actions_and_preserves_the_other_checkpoint_lock() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let mut store = Sessions {
                runs: vec![run(
                    "run",
                    vec![
                        card("first", "p", true),
                        card("second", "p", true),
                        card("action", "p", false),
                    ],
                )],
                ..Sessions::default()
            };
            commit(&mut db, &mut store, "first", T1).await;
            assert_eq!(proposal(&store, "action").1, T1);
            assert_eq!(proposal(&store, "second").1, T0);
            commit(&mut db, &mut store, "action", T2).await;
            assert_eq!(
                revalidate(&mut db, &store, "second").await.unwrap_err(),
                "项目已变化，请重新生成建议。"
            );
        });
    }

    #[test]
    fn external_edit_blocks_a_sibling_even_when_it_precedes_the_receipt() {
        tauri::async_runtime::block_on(async {
            let mut db = fixture().await;
            let mut store = Sessions {
                runs: vec![run(
                    "run",
                    vec![card("a", "p", false), card("b", "p", false)],
                )],
                ..Sessions::default()
            };
            let reference = freeze(&mut store, "a");
            write_revision(&mut db, T1).await;
            write_revision(&mut db, T2).await;
            let actual = asaba_tools::project_revision_from(&mut db, proposal(&store, "a").0)
                .await
                .unwrap();
            let advance = verified_revision(Some(T1), T1, actual.as_deref()).then_some(T1);
            assert!(advance.is_none());
            assert!(!verified_revision(actual.as_deref(), T1, actual.as_deref()));
            store
                .confirm_action("a", Some(&reference), advance)
                .unwrap();
            assert!(store.card("a").unwrap().card.confirmed());
            assert_eq!(proposal(&store, "b").1, T0);
            assert_eq!(
                revalidate(&mut db, &store, "b").await.unwrap_err(),
                "项目已变化，请重新生成建议。"
            );
        });
    }
}
