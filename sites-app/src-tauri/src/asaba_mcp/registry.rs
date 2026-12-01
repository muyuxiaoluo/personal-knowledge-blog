use super::{
    config::{self, McpServerConfig, McpToolPolicy, McpTrustPolicy, Pairs},
    protocol::{self, McpExecutionResult, McpToolDescriptor},
    transport::Connection,
};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock, RwLock,
    },
};
use tokio::sync::{Mutex, OnceCell};

pub(super) type EffectiveToolPolicy = McpToolPolicy;

pub(super) fn effective_policy(
    server: &McpServerConfig,
    tool: &McpToolDescriptor,
) -> EffectiveToolPolicy {
    server
        .tool_overrides
        .get(&tool.name)
        .copied()
        .unwrap_or_else(|| {
            if server.trust_policy == McpTrustPolicy::TrustReadonlyAnnotations
                && tool.annotations.read_only_hint == Some(true)
                && tool.annotations.destructive_hint != Some(true)
            {
                McpToolPolicy::AutoReadonly
            } else {
                McpToolPolicy::Confirm
            }
        })
}

fn short_name(base: &str, server_id: &str, tool_name: &str, attempt: u32) -> String {
    let hash = Sha256::digest(format!("{server_id}\0{tool_name}\0{attempt}"));
    format!(
        "{}_{}",
        &base[..base.len().min(57)],
        hex::encode(&hash[..3])
    )
}

pub(super) fn expose_name(server_id: &str, tool_name: &str) -> String {
    let sanitized: String = tool_name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let name = format!("mcp__{server_id}__{sanitized}");
    if name.len() > 64 {
        short_name(&name, server_id, tool_name, 0)
    } else {
        name
    }
}

#[derive(Clone)]
pub(super) struct McpToolBinding {
    pub(super) server_id: String,
    pub(super) server_name: String,
    pub(super) tool_name: String,
    pub(super) display_name: String,
    pub(super) destructive: bool,
    pub(super) policy: EffectiveToolPolicy,
    pub(super) revision: String,
}

fn revision(config: &McpServerConfig, tool: &McpToolDescriptor) -> String {
    let encoded = serde_json::to_vec(&(config.revision(), tool)).expect("serializable MCP binding");
    hex::encode(Sha256::digest(encoded))
}

#[derive(Default)]
pub(crate) struct McpTurnSnapshot {
    pub(crate) tool_definitions: Vec<Value>,
    pub(super) routes: HashMap<String, McpToolBinding>,
}

fn snapshot(
    catalogs: impl Iterator<Item = (McpServerConfig, Vec<McpToolDescriptor>)>,
) -> McpTurnSnapshot {
    let mut rows: Vec<_> = catalogs
        .filter(|(server, _)| server.enabled)
        .flat_map(|(server, tools)| {
            tools.into_iter().filter_map(move |tool| {
                let policy = effective_policy(&server, &tool);
                (policy != McpToolPolicy::Disabled).then(|| (server.clone(), tool, policy))
            })
        })
        .collect();
    rows.sort_unstable_by(|a, b| (&a.0.id, &a.1.name).cmp(&(&b.0.id, &b.1.name)));
    let mut snapshot = McpTurnSnapshot::default();
    for (server, tool, policy) in rows.into_iter().take(32) {
        let base = expose_name(&server.id, &tool.name);
        let mut name = base.clone();
        let mut attempt = 1;
        while snapshot.routes.contains_key(&name) {
            name = short_name(&base, &server.id, &tool.name, attempt);
            attempt += 1;
        }
        let display_name = tool
            .annotations
            .title
            .as_deref()
            .filter(|title| !title.trim().is_empty())
            .map_or_else(
                || tool.name.clone(),
                |title| protocol::truncate(title.trim(), 256),
            );
        snapshot.tool_definitions.push(json!({"type":"function", "function":{
            "name":name, "description":format!("{} [外部工具: {}]", protocol::truncate(&tool.description, 2048), server.name),
            "parameters":tool.input_schema,
        }}));
        snapshot.routes.insert(
            name,
            McpToolBinding {
                revision: revision(&server, &tool),
                server_id: server.id,
                server_name: server.name,
                tool_name: tool.name,
                display_name,
                destructive: tool.annotations.destructive_hint == Some(true),
                policy,
            },
        );
    }
    snapshot
}

#[derive(Default)]
struct Catalog {
    tools: Vec<McpToolDescriptor>,
    discovered: bool,
    connected: bool,
    last_error: Option<String>,
}

struct Server {
    config: RwLock<McpServerConfig>,
    catalog: RwLock<Catalog>,
    connection: Mutex<Option<Connection>>,
    active: AtomicBool,
}

impl Server {
    fn new(config: McpServerConfig) -> Self {
        Self {
            config: RwLock::new(config),
            catalog: RwLock::new(Catalog::default()),
            connection: Mutex::new(None),
            active: AtomicBool::new(true),
        }
    }

    fn config(&self) -> McpServerConfig {
        self.config.read().expect("MCP config lock").clone()
    }

    fn catalog(&self) -> Vec<McpToolDescriptor> {
        self.catalog.read().expect("MCP catalog lock").tools.clone()
    }

    fn view(&self) -> McpServerView {
        let config = self.config();
        let catalog = self.catalog.read().expect("MCP catalog lock");
        let tools = catalog
            .tools
            .iter()
            .map(|tool| McpToolView {
                name: tool.name.clone(),
                title: tool.annotations.title.clone(),
                description: protocol::truncate(&tool.description, 2048),
                effective_policy: effective_policy(&config, tool),
            })
            .collect();
        McpServerView {
            secret_key_names: config.transport.secret_keys().to_vec(),
            config,
            connected: catalog.connected,
            last_error: catalog.last_error.clone(),
            tools,
        }
    }

    fn remember_tools(&self, mut tools: Vec<McpToolDescriptor>) {
        tools.sort_unstable_by(|a, b| a.name.cmp(&b.name));
        *self.catalog.write().expect("MCP catalog lock") = Catalog {
            tools,
            discovered: true,
            connected: true,
            last_error: None,
        };
    }

    fn record_failure(&self, error: &str) {
        let mut catalog = self.catalog.write().expect("MCP catalog lock");
        catalog.connected = false;
        catalog.last_error = Some(protocol::truncate(error, 8192));
    }
}

type Servers = RwLock<BTreeMap<String, Arc<Server>>>;

#[derive(Default)]
pub(crate) struct McpState {
    servers: OnceCell<Servers>,
    http: OnceLock<reqwest::Client>,
    settings: Mutex<()>,
    pub(crate) confirmations: Mutex<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpServerView {
    config: McpServerConfig,
    connected: bool,
    last_error: Option<String>,
    secret_key_names: Vec<String>,
    tools: Vec<McpToolView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpToolView {
    name: String,
    title: Option<String>,
    description: String,
    effective_policy: EffectiveToolPolicy,
}

impl McpState {
    async fn load(&self, app: &tauri::AppHandle) -> Result<&Servers, String> {
        self.servers
            .get_or_try_init(|| async {
                let app = app.clone();
                let configs = tauri::async_runtime::spawn_blocking(move || config::load(&app))
                    .await
                    .map_err(|_| "无法读取 MCP 配置。")??;
                Ok(RwLock::new(
                    configs
                        .into_iter()
                        .map(|config| (config.id.clone(), Arc::new(Server::new(config))))
                        .collect(),
                ))
            })
            .await
    }

    fn client(&self) -> Result<&reqwest::Client, String> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        let client = crate::deepseek_api::api_client()?;
        Ok(self.http.get_or_init(|| client))
    }

    async fn server(&self, app: &tauri::AppHandle, id: &str) -> Result<Arc<Server>, String> {
        self.load(app)
            .await?
            .read()
            .expect("MCP registry lock")
            .get(id)
            .cloned()
            .ok_or_else(|| "找不到这个 MCP 服务器。".into())
    }

    pub(super) async fn list(&self, app: &tauri::AppHandle) -> Result<Vec<McpServerView>, String> {
        Ok(self
            .load(app)
            .await?
            .read()
            .expect("MCP registry lock")
            .values()
            .map(|server| server.view())
            .collect())
    }

    async fn connect_and_discover(
        &self,
        server: &Server,
        config: &McpServerConfig,
    ) -> Result<Connection, String> {
        let result = async {
            let mut link = Connection::open(config, self.client()?).await?;
            let tools = link.tools().await?;
            server.remember_tools(tools);
            Ok::<_, String>(link)
        }
        .await;
        if let Err(error) = &result {
            server.record_failure(error);
        }
        result
    }

    async fn refresh_slot(&self, server: &Server, force: bool) -> Result<(), String> {
        let mut connection = server.connection.lock().await;
        let config = server.config();
        if !server.active.load(Ordering::Acquire) || (!config.enabled && !force) {
            return Err("此 MCP 服务器已停用或更换。".into());
        }
        if !force {
            let catalog = server.catalog.read().expect("MCP catalog lock");
            if catalog.discovered || catalog.last_error.is_some() {
                return Ok(());
            }
        }
        if let Some(link) = connection.take() {
            link.close().await;
        }
        let link = self.connect_and_discover(server, &config).await?;
        if config.enabled {
            *connection = Some(link);
        } else {
            link.close().await;
            server.catalog.write().expect("MCP catalog lock").connected = false;
        }
        Ok(())
    }

    pub(super) async fn refresh(
        &self,
        app: &tauri::AppHandle,
        id: &str,
    ) -> Result<McpServerView, String> {
        let server = self.server(app, id).await?;
        self.refresh_slot(&server, true).await?;
        Ok(server.view())
    }

    pub(crate) async fn prepare(&self, app: &tauri::AppHandle) -> Result<(), String> {
        let servers: Vec<_> = self
            .load(app)
            .await?
            .read()
            .expect("MCP registry lock")
            .values()
            .filter(|server| {
                let catalog = server.catalog.read().expect("MCP catalog lock");
                server.config().enabled && !catalog.discovered && catalog.last_error.is_none()
            })
            .cloned()
            .collect();
        futures_util::stream::iter(servers)
            .map(|server| async move {
                let _ = self.refresh_slot(&server, false).await;
            })
            .buffer_unordered(4)
            .for_each(|()| async {})
            .await;
        Ok(())
    }

    pub(crate) fn snapshot_for_turn(&self) -> McpTurnSnapshot {
        let Some(servers) = self.servers.get() else {
            return McpTurnSnapshot::default();
        };
        snapshot(
            servers
                .read()
                .expect("MCP registry lock")
                .values()
                .map(|server| (server.config(), server.catalog())),
        )
    }

    async fn replace(
        &self,
        app: &tauri::AppHandle,
        id: &str,
        config: Option<McpServerConfig>,
        secrets: Pairs,
        keep_link: bool,
    ) -> Result<Option<Arc<Server>>, String> {
        let servers = self.load(app).await?;
        let old = servers.read().expect("MCP registry lock").get(id).cloned();
        let mut guard = match &old {
            Some(old) => Some(old.connection.lock().await),
            None => None,
        };
        let mut configs: Vec<_> = servers
            .read()
            .expect("MCP registry lock")
            .values()
            .map(|server| server.config())
            .filter(|config| config.id != id)
            .collect();
        configs.extend(config.clone());
        configs.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        let app = app.clone();
        let before = old.as_ref().map(|server| server.config());
        let after = config.clone();
        tauri::async_runtime::spawn_blocking(move || {
            config::persist(&app, &configs, before.as_ref(), after.as_ref(), secrets)
        })
        .await
        .map_err(|_| "无法保存 MCP 配置。")??;
        if keep_link {
            if let (Some(old), Some(config)) = (&old, config) {
                *old.config.write().expect("MCP config lock") = config;
            }
            return Ok(old.clone());
        }
        if let Some(old) = &old {
            old.active.store(false, Ordering::Release);
        }
        let replacement = config.map(|config| Arc::new(Server::new(config)));
        {
            let mut map = servers.write().expect("MCP registry lock");
            if let Some(server) = &replacement {
                map.insert(id.into(), server.clone());
            } else {
                map.remove(id);
            }
        }
        if let Some(link) = guard.as_mut().and_then(|guard| guard.take()) {
            link.close().await;
        }
        Ok(replacement)
    }

    pub(super) async fn save(
        &self,
        app: &tauri::AppHandle,
        config: McpServerConfig,
        secrets: Pairs,
    ) -> Result<McpServerView, String> {
        let config = config::normalized(config)?;
        let server = {
            let _change = self.settings.lock().await;
            let id = config.id.clone();
            self.replace(app, &id, Some(config), secrets, false)
                .await?
                .ok_or("无法保存 MCP 服务器。")?
        };
        if server.config().enabled {
            let _ = self.refresh_slot(&server, true).await;
        }
        Ok(server.view())
    }

    pub(super) async fn delete(&self, app: &tauri::AppHandle, id: &str) -> Result<(), String> {
        let _change = self.settings.lock().await;
        self.server(app, id).await?;
        self.replace(app, id, None, Pairs::new(), false).await?;
        Ok(())
    }

    pub(super) async fn set_policy(
        &self,
        app: &tauri::AppHandle,
        id: &str,
        tool: String,
        policy: Option<McpToolPolicy>,
    ) -> Result<McpServerView, String> {
        let _change = self.settings.lock().await;
        let server = self.server(app, id).await?;
        let mut config = server.config();
        if !server.catalog().iter().any(|known| known.name == tool)
            && !config.tool_overrides.contains_key(&tool)
        {
            return Err("找不到这个 MCP 工具。".into());
        }
        if let Some(policy) = policy {
            config.tool_overrides.insert(tool, policy);
        } else {
            config.tool_overrides.remove(&tool);
        }
        self.replace(app, id, Some(config), Pairs::new(), true)
            .await?;
        Ok(server.view())
    }

    pub(super) async fn call(
        &self,
        app: &tauri::AppHandle,
        server_id: &str,
        tool_name: &str,
        expected_revision: &str,
        arguments: &Value,
        automatic: bool,
    ) -> Result<McpExecutionResult, String> {
        let server = self.server(app, server_id).await?;
        let mut connection = server.connection.lock().await;
        let config = server.config();
        if !server.active.load(Ordering::Acquire) || !config.enabled {
            return Err("此 MCP 服务器已停用或更换。".into());
        }
        if connection.as_ref().is_some_and(Connection::idle) {
            if let Some(link) = connection.take() {
                link.close().await;
            }
        }
        if connection.is_none() {
            *connection = Some(self.connect_and_discover(&server, &config).await?);
        }
        let catalog = server.catalog();
        let tool = catalog
            .iter()
            .find(|tool| tool.name == tool_name)
            .ok_or("该 MCP 工具已不可用。")?;
        let policy = effective_policy(&config, tool);
        if revision(&config, tool) != expected_revision
            || policy == McpToolPolicy::Disabled
            || (automatic && policy != McpToolPolicy::AutoReadonly)
        {
            return Err("MCP 工具配置或策略已变化，请重新发起请求。".into());
        }
        let mut link = connection.take().expect("MCP connected");
        let result = link.call(tool_name, arguments).await;
        match &result {
            Ok(_) => *connection = Some(link),
            Err(error) => server.record_failure(error),
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn server(id: &str) -> McpServerConfig {
        serde_json::from_value(json!({"id":id,"name":id,"enabled":true,
            "transport":{"type":"stdio","command":"fixture"}}))
        .unwrap()
    }

    fn tool(name: &str, readonly: Option<bool>, destructive: Option<bool>) -> McpToolDescriptor {
        serde_json::from_value(json!({"name":name,"inputSchema":{"type":"object"},
            "annotations":{"readOnlyHint":readonly,"destructiveHint":destructive}}))
        .unwrap()
    }

    #[test]
    fn policy_requires_explicit_readonly_trust_and_honors_all_overrides() {
        use McpToolPolicy::*;
        let mut server = server("fixture");
        let read = tool("read", Some(true), None);
        assert_eq!(effective_policy(&server, &read), Confirm);
        server.trust_policy = McpTrustPolicy::TrustReadonlyAnnotations;
        assert_eq!(effective_policy(&server, &read), AutoReadonly);
        for (readonly, destructive) in [
            (None, None),
            (Some(false), Some(false)),
            (Some(true), Some(true)),
        ] {
            assert_eq!(
                effective_policy(&server, &tool("read", readonly, destructive)),
                Confirm
            );
        }
        for policy in [Disabled, Confirm, AutoReadonly] {
            server.tool_overrides.insert("read".into(), policy);
            assert_eq!(effective_policy(&server, &read), policy);
        }
    }

    #[test]
    fn exposed_names_are_bounded_collision_free_and_sorted_by_original_route() {
        let long = "a".repeat(70);
        let first = expose_name("a", &long);
        assert_eq!(first.len(), 64);
        assert_ne!(first, expose_name("a", &format!("{long}!")));
        assert_eq!(expose_name("a", "A.b?"), "mcp__a__A_b_");
        let catalogs = vec![
            (server("b"), vec![tool("a", None, None)]),
            (
                server("a"),
                vec![tool("z?", None, None), tool("z!", None, None)],
            ),
        ];
        let view = snapshot(catalogs.clone().into_iter());
        assert_eq!(
            view.tool_definitions,
            snapshot(catalogs.into_iter().rev()).tool_definitions
        );
        let names: Vec<_> = view
            .tool_definitions
            .iter()
            .map(|item| item["function"]["name"].as_str().unwrap())
            .collect();
        assert_eq!(names.iter().copied().collect::<HashSet<_>>().len(), 3);
        let routes: Vec<_> = names
            .iter()
            .map(|name| {
                let binding = &view.routes[*name];
                (binding.server_id.as_str(), binding.tool_name.as_str())
            })
            .collect();
        assert_eq!(routes, [("a", "z!"), ("a", "z?"), ("b", "a")]);
    }
}
