use crate::asaba_profile::{read_limited, write_atomic};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};
use tauri::Manager;
use url::Url;

const MAX_CONFIG_BYTES: u64 = 256 * 1024;
const SERVICE: &str = "life-strategy-library-mcp";
pub(super) type Pairs = BTreeMap<String, String>;

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum McpTrustPolicy {
    #[default]
    Strict,
    TrustReadonlyAnnotations,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum McpToolPolicy {
    AutoReadonly,
    Confirm,
    Disabled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum McpTransport {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        cwd: Option<String>,
        #[serde(default)]
        env: Pairs,
        #[serde(default)]
        secret_env_keys: Vec<String>,
    },
    StreamableHttp {
        url: String,
        #[serde(default)]
        headers: Pairs,
        #[serde(default)]
        secret_header_keys: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct McpServerConfig {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) enabled: bool,
    pub(super) transport: McpTransport,
    #[serde(default)]
    pub(super) trust_policy: McpTrustPolicy,
    #[serde(default)]
    pub(super) tool_overrides: BTreeMap<String, McpToolPolicy>,
}

fn clearly_secret(key: &str) -> bool {
    let words = key.to_ascii_lowercase().replace('-', "_");
    words == "authorization"
        || words == "cookie"
        || words == "sessdata"
        || ["token", "password", "secret", "api_key", "sessdata"]
            .iter()
            .any(|suffix| {
                words == *suffix
                    || words
                        .strip_suffix(suffix)
                        .is_some_and(|prefix| prefix.ends_with('_'))
            })
}

pub(super) fn validate_url(raw: &str) -> Result<Url, String> {
    let invalid = "MCP 地址须使用 HTTPS，或本机 localhost / 127.0.0.1 的 HTTP 地址。";
    let url = Url::parse(raw).map_err(|_| invalid)?;
    let authority = raw
        .split_once("://")
        .map(|(_, tail)| tail.split(['/', '?', '#']).next().unwrap_or(""));
    let loopback = authority
        .and_then(|part| part.split(':').next())
        .is_some_and(|host| host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if raw.chars().any(|ch| ch.is_whitespace() || ch == '\\')
        || authority.is_none_or(|part| part.is_empty() || part.contains('@'))
        || url.fragment().is_some()
        || url.query_pairs().any(|(key, _)| clearly_secret(&key))
        || !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
    {
        return Err(invalid.into());
    }
    Ok(url)
}

impl McpTransport {
    pub(super) fn secret_keys(&self) -> &[String] {
        match self {
            Self::Stdio {
                secret_env_keys, ..
            } => secret_env_keys,
            Self::StreamableHttp {
                secret_header_keys, ..
            } => secret_header_keys,
        }
    }

    pub(super) fn secret_key(&self, key: &str) -> String {
        if matches!(self, Self::StreamableHttp { .. }) || cfg!(windows) {
            key.to_ascii_lowercase()
        } else {
            key.to_owned()
        }
    }

    fn validate(&mut self) -> Result<(), String> {
        let (pairs, secret_keys, http) = match self {
            Self::Stdio {
                command,
                args,
                cwd,
                env,
                secret_env_keys,
            } => {
                *command = command.trim().to_owned();
                if command.is_empty()
                    || command.contains('\0')
                    || args.iter().any(|arg| arg.contains('\0'))
                    || cwd.as_deref().is_some_and(|dir| {
                        !std::path::Path::new(dir).is_absolute() || dir.contains('\0')
                    })
                {
                    return Err("请填写有效的 MCP 命令和绝对工作目录。".into());
                }
                (env, secret_env_keys, false)
            }
            Self::StreamableHttp {
                url,
                headers,
                secret_header_keys,
            } => {
                *url = validate_url(url.trim())?.to_string();
                (headers, secret_header_keys, true)
            }
        };
        let canonical = |key: &str| {
            if http || cfg!(windows) {
                key.to_ascii_lowercase()
            } else {
                key.to_owned()
            }
        };
        let mut seen = BTreeSet::new();
        for key in secret_keys.iter().chain(pairs.keys()) {
            if key.is_empty() || key.len() > 128 || !seen.insert(canonical(key)) {
                return Err("MCP 环境变量或请求头名称为空、过长或重复。".into());
            }
            if http {
                if reqwest::header::HeaderName::from_bytes(key.as_bytes()).is_err()
                    || matches!(
                        canonical(key).as_str(),
                        "accept"
                            | "content-type"
                            | "content-length"
                            | "transfer-encoding"
                            | "host"
                            | "mcp-session-id"
                            | "mcp-protocol-version"
                    )
                {
                    return Err("MCP 请求头名称无效或由协议保留。".into());
                }
            } else if key.contains(['=', '\0']) {
                return Err("MCP 环境变量名称无效。".into());
            }
        }
        for (key, value) in pairs {
            if clearly_secret(key) {
                return Err("请将敏感环境变量或请求头填入系统凭据。".into());
            }
            validate_secret(value, http)?;
        }
        Ok(())
    }
}

impl McpServerConfig {
    fn validate(&mut self) -> Result<(), String> {
        let alnum = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
        if !(1..=32).contains(&self.id.len())
            || !alnum(self.id.as_bytes()[0])
            || !self
                .id
                .bytes()
                .all(|byte| alnum(byte) || matches!(byte, b'_' | b'-'))
        {
            return Err(
                "MCP 编号须为 1 至 32 位小写字母、数字、下划线或短横线，并以字母或数字开头。"
                    .into(),
            );
        }
        self.name = crate::asaba_tools::checked(std::mem::take(&mut self.name), 48)?;
        self.transport.validate()
    }

    pub(super) fn revision(&self) -> String {
        let encoded =
            serde_json::to_vec(&(&self.id, &self.transport)).expect("serializable MCP endpoint");
        hex::encode(Sha256::digest(encoded))
    }
}

fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "无法定位 MCP 配置目录。")?
        .join("asaba")
        .join("mcp-servers.json"))
}

pub(super) fn load(app: &tauri::AppHandle) -> Result<Vec<McpServerConfig>, String> {
    let Some(bytes) = read_limited(&path(app)?, MAX_CONFIG_BYTES)? else {
        return Ok(Vec::new());
    };
    let mut configs: Vec<McpServerConfig> =
        serde_json::from_slice(&bytes).map_err(|_| "MCP 配置无法解析。")?;
    let mut ids = BTreeSet::new();
    for config in &mut configs {
        config.validate()?;
        if !ids.insert(config.id.clone()) {
            return Err("MCP 配置包含重复编号。".into());
        }
    }
    Ok(configs)
}

fn entry(server_id: &str, key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &format!("{server_id}:{key}"))
        .map_err(|_| "无法访问 MCP 系统凭据。".into())
}

fn read_password(entry: &keyring::Entry) -> Result<Option<String>, String> {
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("无法读取 MCP 系统凭据。".into()),
    }
}

fn set_password(entry: &keyring::Entry, value: Option<&str>) -> Result<(), String> {
    match value {
        Some(value) => entry.set_password(value),
        None => match entry.delete_credential() {
            Err(keyring::Error::NoEntry) => Ok(()),
            result => result,
        },
    }
    .map_err(|_| "无法更新 MCP 系统凭据。".into())
}

fn validate_secret(value: &str, http: bool) -> Result<(), String> {
    if value.contains('\0') || (http && reqwest::header::HeaderValue::from_str(value).is_err()) {
        return Err("MCP 请求头或环境变量的值无效。".into());
    }
    Ok(())
}

pub(super) fn credentials(server: &McpServerConfig) -> Result<Pairs, String> {
    server
        .transport
        .secret_keys()
        .iter()
        .map(|key| {
            let value = read_password(&entry(&server.id, &server.transport.secret_key(key))?)?
                .ok_or_else(|| format!("尚未配置 MCP 凭据「{key}」。"))?;
            Ok((key.clone(), value))
        })
        .collect()
}

pub(super) fn persist(
    app: &tauri::AppHandle,
    configs: &[McpServerConfig],
    before: Option<&McpServerConfig>,
    after: Option<&McpServerConfig>,
    secrets: Pairs,
) -> Result<(), String> {
    let path = path(app)?;
    let bytes = serde_json::to_vec_pretty(configs).map_err(|_| "无法编码 MCP 配置。")?;
    if bytes.len() as u64 > MAX_CONFIG_BYTES {
        return Err("MCP 配置超过 256 KiB。".into());
    }
    let mut changes = BTreeMap::<String, Option<String>>::new();
    if let Some(before) = before {
        for key in before.transport.secret_keys() {
            changes.insert(before.transport.secret_key(key), None);
        }
    }
    if let Some(after) = after {
        let keys: BTreeSet<_> = after
            .transport
            .secret_keys()
            .iter()
            .map(|key| after.transport.secret_key(key))
            .collect();
        changes.retain(|key, _| !keys.contains(key));
        for (key, value) in secrets {
            let key = after.transport.secret_key(&key);
            if !keys.contains(&key) || changes.contains_key(&key) || value.is_empty() {
                return Err("MCP 凭据键必须在敏感键列表中，且值不能为空。".into());
            }
            validate_secret(
                &value,
                matches!(after.transport, McpTransport::StreamableHttp { .. }),
            )?;
            changes.insert(key, Some(value));
        }
    }
    let mut updates = Vec::new();
    if let Some(server) = after.or(before) {
        for (key, value) in changes {
            let credential = entry(&server.id, &key)?;
            let previous = read_password(&credential)?;
            updates.push((credential, previous, value));
        }
    }
    for (index, (credential, _, value)) in updates.iter().enumerate() {
        if let Err(error) = set_password(credential, value.as_deref()) {
            for (entry, previous, _) in updates[..index].iter().rev() {
                let _ = set_password(entry, previous.as_deref());
            }
            return Err(error);
        }
    }
    if let Err(error) = write_atomic(&path, &bytes) {
        for (entry, previous, _) in updates.iter().rev() {
            let _ = set_password(entry, previous.as_deref());
        }
        return Err(error);
    }
    Ok(())
}

pub(super) fn normalized(mut server: McpServerConfig) -> Result<McpServerConfig, String> {
    server.validate()?;
    Ok(server)
}
