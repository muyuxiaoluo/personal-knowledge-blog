mod config;
mod protocol;
mod registry;
mod transport;

pub(crate) use protocol::McpExecutionResult;
pub(crate) use registry::{McpState, McpTurnSnapshot};

use crate::{
    asaba_agent::allow_window,
    asaba_tools::{ActionPlan, ToolOutput},
};
use config::{McpServerConfig, McpToolPolicy, McpTransport, McpTrustPolicy, Pairs};
use registry::McpServerView;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::Manager;

pub(crate) fn activity_label(snapshot: &McpTurnSnapshot, name: &str) -> Option<String> {
    snapshot
        .routes
        .get(name)
        .map(|binding| format!("使用外部工具：{}", binding.display_name))
}

pub(crate) fn receipt_summary(summary: &str) -> String {
    protocol::truncate(summary, 2000)
}

pub(crate) async fn execute_or_propose(
    app: &tauri::AppHandle,
    snapshot: &McpTurnSnapshot,
    name: &str,
    arguments: Value,
) -> Result<ToolOutput, String> {
    let binding = snapshot
        .routes
        .get(name)
        .ok_or("该外部工具不在本轮可用列表中。")?;
    if !arguments.is_object() {
        return Err("MCP 工具参数必须是 JSON 对象。".into());
    }
    match binding.policy {
        McpToolPolicy::Disabled => Err("此 MCP 工具已禁用。".into()),
        McpToolPolicy::AutoReadonly => {
            let result = app
                .state::<McpState>()
                .call(
                    app,
                    &binding.server_id,
                    &binding.tool_name,
                    &binding.revision,
                    &arguments,
                    true,
                )
                .await?;
            if !result.ok {
                return Err(result.summary);
            }
            Ok(ToolOutput {
                value: json!({"text":result.summary,"source":"外部 MCP 数据，仅供参考"}),
                card: None,
            })
        }
        McpToolPolicy::Confirm => {
            let plan = ActionPlan::McpToolCall {
                server_id: binding.server_id.clone(),
                server_name: binding.server_name.clone(),
                tool_name: binding.tool_name.clone(),
                display_name: binding.display_name.clone(),
                arguments,
                destructive: binding.destructive,
                binding_revision: binding.revision.clone(),
            };
            Ok(ToolOutput::card(plan.card(), Some(plan)))
        }
    }
}

pub(crate) async fn call_confirmed_tool(
    app: &tauri::AppHandle,
    plan: &ActionPlan,
) -> McpExecutionResult {
    let ActionPlan::McpToolCall {
        server_id,
        tool_name,
        arguments,
        binding_revision,
        ..
    } = plan
    else {
        return McpExecutionResult::failure("无效的 MCP 确认动作。".into());
    };
    app.state::<McpState>()
        .call(
            app,
            server_id,
            tool_name,
            binding_revision,
            arguments,
            false,
        )
        .await
        .unwrap_or_else(McpExecutionResult::failure)
}

#[tauri::command]
pub(crate) async fn asaba_mcp_list_servers(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<McpServerView>, String> {
    allow_window(window.label())?;
    app.state::<McpState>().list(&app).await
}

#[tauri::command]
pub(crate) async fn asaba_mcp_save_server(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    config: McpServerConfig,
    secrets: Option<Pairs>,
) -> Result<McpServerView, String> {
    allow_window(window.label())?;
    app.state::<McpState>()
        .save(&app, config, secrets.unwrap_or_default())
        .await
}

#[tauri::command]
pub(crate) async fn asaba_mcp_delete_server(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<(), String> {
    allow_window(window.label())?;
    app.state::<McpState>().delete(&app, &server_id).await
}

#[tauri::command]
pub(crate) async fn asaba_mcp_refresh_server(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
) -> Result<McpServerView, String> {
    allow_window(window.label())?;
    app.state::<McpState>().refresh(&app, &server_id).await
}

#[tauri::command]
pub(crate) async fn asaba_mcp_set_tool_policy(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    server_id: String,
    tool_name: String,
    policy: Option<McpToolPolicy>,
) -> Result<McpServerView, String> {
    allow_window(window.label())?;
    app.state::<McpState>()
        .set_policy(&app, &server_id, tool_name, policy)
        .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpPresetView {
    config: McpServerConfig,
    summary: String,
    available: bool,
    hint: Option<String>,
}

fn builtin_presets() -> Vec<McpPresetView> {
    let roots = [
        std::env::current_dir().ok(),
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf)),
    ];
    let node = if cfg!(windows) { "node.exe" } else { "node" };
    let has_node = std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(node).is_file()));
    [
        (
            "pc-health",
            "电脑深度体检与轻控制",
            "查看进程、磁盘、事件日志和电池，操作需确认。",
            true,
        ),
        (
            "bilibili-fav",
            "B 站吃灰收藏夹",
            "筛选较早收藏并查看视频简介，登录凭据可选。",
            false,
        ),
    ]
    .into_iter()
    .map(|(id, name, summary, enabled)| {
        let script = roots
            .iter()
            .flatten()
            .flat_map(|root| root.ancestors().take(5))
            .map(|root| root.join("mcp-servers").join(format!("{id}-mcp.mjs")))
            .find(|path| path.is_file())
            .and_then(|path| std::fs::canonicalize(path).ok());
        let hint = if enabled && !cfg!(windows) {
            Some("电脑体检工具仅支持 Windows。".into())
        } else if !has_node {
            Some("未在 PATH 中找到 Node.js。".into())
        } else if script.is_none() {
            Some("未在应用或工作目录附近找到推荐 MCP 脚本。".into())
        } else {
            None
        };
        let mut env = Pairs::new();
        let mut secret_env_keys = Vec::new();
        if id == "bilibili-fav" {
            env.insert("BILI_UID".into(), String::new());
            secret_env_keys.push("BILI_SESSDATA".into());
        }
        McpPresetView {
            config: McpServerConfig {
                id: id.into(),
                name: name.into(),
                enabled,
                trust_policy: McpTrustPolicy::TrustReadonlyAnnotations,
                tool_overrides: Default::default(),
                transport: McpTransport::Stdio {
                    command: "node".into(),
                    cwd: None,
                    env,
                    secret_env_keys,
                    args: script
                        .as_deref()
                        .map(crate::asaba_tools::folder_explore::display_path)
                        .into_iter()
                        .collect(),
                },
            },
            summary: summary.into(),
            available: hint.is_none(),
            hint,
        }
    })
    .collect()
}

#[tauri::command]
pub(crate) async fn asaba_mcp_builtin_presets(
    window: tauri::WebviewWindow,
) -> Result<Vec<McpPresetView>, String> {
    allow_window(window.label())?;
    tauri::async_runtime::spawn_blocking(builtin_presets)
        .await
        .map_err(|_| "无法探测推荐 MCP。".into())
}
