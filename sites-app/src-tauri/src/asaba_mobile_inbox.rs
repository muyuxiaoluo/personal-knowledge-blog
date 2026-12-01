mod snapshot;

use crate::{
    asaba_agent::allow_window,
    asaba_profile::{read_limited, write_atomic},
    deepseek_api::api_client,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Method, Response};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::PathBuf, time::Duration};
use tauri::{Manager, WebviewWindow};
use tokio::sync::Mutex;
use url::Url;
use uuid::Uuid;

const SERVICE: &str = "life-strategy-library-mobile-bridge";
const MAX_JSON_BYTES: usize = 3 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_AGENT_IMAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_BUNDLE_BYTES: usize = 1024 * 1024;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    enabled: bool,
    server_url: String,
    username: String,
    last_pulled_at: Option<String>,
    last_snapshot_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BridgeStatus {
    #[serde(flatten)]
    config: Config,
    has_credentials: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Refresh {
    refresh_token: String,
    refresh_expires_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Login {
    access_token: String,
    expires_at: String,
    username: String,
    #[serde(flatten)]
    refresh: Refresh,
}

#[derive(Default)]
struct Runtime {
    login: Option<(String, Login)>,
    items: Vec<InboxItem>,
}

#[derive(Default)]
pub(crate) struct MobileBridgeState(Mutex<Runtime>);

fn server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let error = "手机协同地址须使用 HTTPS，或本机 localhost / 127.0.0.1 的 HTTP 地址。";
    let url = Url::parse(raw).map_err(|_| error)?;
    let authority = raw
        .split_once("://")
        .map(|(_, tail)| tail.split(['/', '?', '#']).next().unwrap_or(""));
    let loopback = authority
        .and_then(|part| part.split(':').next())
        .is_some_and(|host| host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if authority.is_none_or(|value| value.is_empty() || value.contains('@'))
        || raw.chars().any(|ch| ch.is_whitespace() || ch == '\\')
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
    {
        return Err(error.into());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("asaba"))
        .map_err(|_| "无法定位手机协同配置目录。".into())
}

async fn load_config(app: &tauri::AppHandle) -> Result<Config, String> {
    let path = directory(app)?.join("mobile-bridge.json");
    tauri::async_runtime::spawn_blocking(move || match read_limited(&path, 64 * 1024)? {
        None => Ok(Config::default()),
        Some(bytes) => {
            let mut config: Config =
                serde_json::from_slice(&bytes).map_err(|_| "手机协同配置无法解析。")?;
            if !config.server_url.is_empty() {
                config.server_url = server_url(&config.server_url)?;
            }
            Ok(config)
        }
    })
    .await
    .map_err(|_| "无法读取手机协同配置。")?
}

async fn write_cache(path: PathBuf, bytes: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_atomic(&path, &bytes))
        .await
        .map_err(|_| "无法保存手机协同数据。")?
}

async fn save_config(app: &tauri::AppHandle, config: &Config) -> Result<(), String> {
    let bytes = serde_json::to_vec(config).map_err(|_| "无法编码手机协同配置。")?;
    write_cache(directory(app)?.join("mobile-bridge.json"), bytes).await
}

fn account(config: &Config) -> String {
    hex::encode(Sha256::digest(format!(
        "{}\0{}",
        config.server_url, config.username
    )))
}

fn credential(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, account).map_err(|_| "无法访问手机协同系统凭据。".into())
}

async fn read_refresh(account: String) -> Result<Option<Refresh>, String> {
    tauri::async_runtime::spawn_blocking(move || match credential(&account)?.get_password() {
        Ok(value) => serde_json::from_str(&value)
            .map(Some)
            .map_err(|_| "手机协同凭据无效，请重新登录。".into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("无法读取手机协同系统凭据。".into()),
    })
    .await
    .map_err(|_| "无法读取手机协同系统凭据。")?
}

async fn save_refresh(account: String, refresh: Refresh) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = serde_json::to_string(&refresh).map_err(|_| "无法编码手机协同凭据。")?;
        credential(&account)?
            .set_password(&value)
            .map_err(|_| "无法保存手机协同系统凭据。".into())
    })
    .await
    .map_err(|_| "无法保存手机协同系统凭据。")?
}

async fn remove_refresh(account: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Ok(entry) = credential(&account) {
            let _ = entry.delete_credential();
        }
    })
    .await;
}

fn valid_until(timestamp: &str, margin: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(timestamp)
        .is_ok_and(|time| time > chrono::Utc::now() + chrono::TimeDelta::seconds(margin))
}

async fn bounded(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err("手机协同响应超过大小上限。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "手机协同连接中断。")? {
        if chunk.len() > limit - bytes.len() {
            return Err("手机协同响应超过大小上限。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn send(
    config: &Config,
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Result<Response, String> {
    let mut request = api_client()?
        .request(method, format!("{}{path}", config.server_url))
        .timeout(Duration::from_secs(25));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    request
        .send()
        .await
        .map_err(|_| "无法连接手机协同服务器。".into())
}

async fn parse<T: DeserializeOwned>(response: Response) -> Result<T, String> {
    let status = response.status();
    let body = bounded(response, MAX_JSON_BYTES).await?;
    if !status.is_success() {
        let message: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        return Err(message["error"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(|value| crate::companion_codex::clip(value, 180))
            .unwrap_or_else(|| format!("手机协同请求失败（HTTP {}）。", status.as_u16())));
    }
    serde_json::from_slice(&body).map_err(|_| "手机协同响应格式无效。".into())
}

async fn access(config: &Config, runtime: &mut Runtime) -> Result<String, String> {
    if !config.enabled || config.server_url.is_empty() || config.username.is_empty() {
        return Err("请先在手机轻协同中启用并登录。".into());
    }
    let id = account(config);
    if let Some((current, login)) = &runtime.login {
        if current == &id && valid_until(&login.expires_at, 30) {
            return Ok(login.access_token.clone());
        }
    }
    let refresh = read_refresh(id.clone())
        .await?
        .filter(|value| valid_until(&value.refresh_expires_at, 0))
        .ok_or("手机协同登录已过期，请重新输入密码。")?;
    let response = send(
        config,
        Method::POST,
        "/v3/auth/refresh",
        None,
        Some(json!({"refreshToken": refresh.refresh_token})),
    )
    .await?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        runtime.login = None;
        remove_refresh(id).await;
        return Err("手机协同登录已过期，请重新输入密码。".into());
    }
    let login: Login = parse(response).await?;
    if login.username != config.username {
        return Err("手机协同账户与配置不匹配。".into());
    }
    save_refresh(id.clone(), login.refresh.clone()).await?;
    let token = login.access_token.clone();
    runtime.login = Some((id, login));
    Ok(token)
}

async fn authenticated(
    config: &Config,
    runtime: &mut Runtime,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<Response, String> {
    let token = access(config, runtime).await?;
    let response = send(config, method.clone(), path, Some(&token), body.clone()).await?;
    if response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Ok(response);
    }
    runtime.login = None;
    let token = access(config, runtime).await?;
    send(config, method, path, Some(&token), body).await
}

async fn status(config: Config) -> Result<BridgeStatus, String> {
    let has_credentials = !config.server_url.is_empty()
        && !config.username.is_empty()
        && read_refresh(account(&config))
            .await?
            .is_some_and(|value| valid_until(&value.refresh_expires_at, 0));
    Ok(BridgeStatus {
        config,
        has_credentials,
    })
}

#[tauri::command]
pub(crate) async fn asaba_mobile_bridge_status(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<BridgeStatus, String> {
    allow_window(window.label())?;
    let state = app.state::<MobileBridgeState>();
    let _runtime = state.0.lock().await;
    status(load_config(&app).await?).await
}

#[tauri::command]
pub(crate) async fn asaba_mobile_bridge_configure(
    app: tauri::AppHandle,
    window: WebviewWindow,
    enabled: bool,
    server_url: String,
    username: String,
    password: Option<String>,
) -> Result<BridgeStatus, String> {
    allow_window(window.label())?;
    let state = app.state::<MobileBridgeState>();
    let mut runtime = state.0.lock().await;
    let before = load_config(&app).await?;
    let url = self::server_url(&server_url)?;
    let username = username.trim().to_owned();
    if username.is_empty() || username.len() > 100 || username.chars().any(char::is_control) {
        return Err("请填写有效的同步账户名。".into());
    }
    let same = before.server_url == url && before.username == username;
    let config = Config {
        enabled,
        server_url: url,
        username,
        ..if same { before } else { Config::default() }
    };
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        let response = send(&config, Method::POST, "/v1/auth/login", None,
            Some(json!({"username":config.username,"password":password,"deviceId":"asaba-desktop-mobile-bridge"}))).await?;
        if !response.status().is_success() {
            return Err(format!(
                "手机协同登录失败（HTTP {}）。",
                response.status().as_u16()
            ));
        }
        let login: Login = parse(response).await?;
        if login.username != config.username {
            return Err("手机协同账户与配置不匹配。".into());
        }
        let id = account(&config);
        save_refresh(id.clone(), login.refresh.clone()).await?;
        runtime.login = Some((id, login));
    } else if !same {
        runtime.login = None;
    }
    if !same || !enabled {
        runtime.items.clear();
    }
    save_config(&app, &config).await?;
    status(config).await
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct InboxItem {
    id: String,
    kind: String,
    text: String,
    blob_sha256: Option<String>,
    image_mime_type: Option<String>,
    source: String,
    created_at: String,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct InboxView {
    items: Vec<InboxItem>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PullMode {
    List,
    Image {
        id: String,
    },
    Bundle {
        ids: Vec<String>,
        compact_images: HashMap<String, String>,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PullResult {
    List(InboxView),
    Image {
        data_url: String,
        path: String,
        bytes: usize,
    },
    Bundle {
        paths: Vec<String>,
    },
}

fn image_type(item: &InboxItem) -> Result<(&str, &str, &str), String> {
    let hash = item
        .blob_sha256
        .as_deref()
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("图片哈希无效。")?;
    match item.image_mime_type.as_deref() {
        Some("image/jpeg") => Ok((hash, "image/jpeg", "jpg")),
        Some("image/png") => Ok((hash, "image/png", "png")),
        Some("image/webp") => Ok((hash, "image/webp", "webp")),
        _ => Err("图片类型不受支持。".into()),
    }
}

fn image_valid(bytes: &[u8], mime: &str) -> bool {
    match mime {
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

async fn cached_image(
    app: &tauri::AppHandle,
    config: &Config,
    runtime: &mut Runtime,
    item: &InboxItem,
) -> Result<(PathBuf, String, Vec<u8>), String> {
    let (hash, mime, ext) = image_type(item)?;
    let path = directory(app)?
        .join("mobile-inbox-blobs")
        .join(format!("{hash}.{ext}"));
    let valid = |bytes: &[u8]| {
        bytes.len() <= MAX_IMAGE_BYTES
            && image_valid(bytes, mime)
            && hex::encode(Sha256::digest(bytes)).eq_ignore_ascii_case(hash)
    };
    if tokio::fs::metadata(&path)
        .await
        .is_ok_and(|metadata| metadata.len() <= MAX_IMAGE_BYTES as u64)
    {
        if let Ok(bytes) = tokio::fs::read(&path).await {
            if valid(&bytes) {
                return Ok((path, mime.into(), bytes));
            }
        }
    }
    let response = authenticated(
        config,
        runtime,
        Method::GET,
        &format!("/v3/blobs/{hash}"),
        None,
    )
    .await?;
    if !response.status().is_success() {
        return Err(format!(
            "收件图片读取失败（HTTP {}）。",
            response.status().as_u16()
        ));
    }
    let bytes = bounded(response, MAX_IMAGE_BYTES).await?;
    if !valid(&bytes) {
        return Err("收件图片格式或哈希校验失败。".into());
    }
    write_cache(path.clone(), bytes.clone()).await?;
    Ok((path, mime.into(), bytes))
}

async fn bundle(
    app: &tauri::AppHandle,
    config: &Config,
    runtime: &mut Runtime,
    ids: Vec<String>,
    compact: HashMap<String, String>,
) -> Result<PullResult, String> {
    let items: Vec<_> = ids
        .iter()
        .map(|id| {
            runtime
                .items
                .iter()
                .find(|item| &item.id == id)
                .cloned()
                .ok_or("收件条目已变化，请重新拉取。".to_owned())
        })
        .collect::<Result<_, _>>()?;
    if items.is_empty()
        || items.len() > 50
        || items
            .iter()
            .filter(|item| item.blob_sha256.is_some())
            .count()
            > 4
    {
        return Err("每次整理可包含最多 50 条记录和 4 张图片。".into());
    }
    let mut notes = String::new();
    let mut paths = Vec::new();
    for (index, item) in items.iter().enumerate() {
        use std::fmt::Write;
        let mut image = None;
        if let Some(hash) = &item.blob_sha256 {
            let (mut path, _, original) = cached_image(app, config, runtime, item).await?;
            if original.len() > MAX_AGENT_IMAGE_BYTES {
                let encoded = compact
                    .get(&item.id)
                    .ok_or("收件图片过大，请先生成对话预览图。")?;
                if encoded.len() > MAX_AGENT_IMAGE_BYTES.div_ceil(3) * 4 {
                    return Err("对话图片超过 4 MiB。".into());
                }
                let bytes = STANDARD.decode(encoded).map_err(|_| "对话图片编码无效。")?;
                if bytes.len() > MAX_AGENT_IMAGE_BYTES || !image_valid(&bytes, "image/jpeg") {
                    return Err("对话图片须为不超过 4 MiB 的 JPEG。".into());
                }
                path = path.with_file_name(format!("{hash}-agent.jpg"));
                write_cache(path.clone(), bytes).await?;
            }
            image = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            let path = path.to_string_lossy().into_owned();
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        let _ = writeln!(
            notes,
            "## {}. {}\n编号：{}\n来源：{}\n时间：{}\n图片：{}\n\n{}\n",
            index + 1,
            item.kind,
            item.id,
            item.source,
            item.created_at,
            image.as_deref().unwrap_or("无"),
            item.text
        );
    }
    if notes.len() > MAX_BUNDLE_BYTES {
        return Err("收件文字清单超过 1 MiB，请分批整理。".into());
    }
    let manifest = directory(app)?
        .join("mobile-inbox-blobs")
        .join(format!("inbox-{}.txt", Uuid::new_v4()));
    write_cache(manifest.clone(), notes.into_bytes()).await?;
    paths.insert(0, manifest.to_string_lossy().into_owned());
    Ok(PullResult::Bundle { paths })
}

#[tauri::command]
pub(crate) async fn asaba_mobile_inbox_pull(
    app: tauri::AppHandle,
    window: WebviewWindow,
    mode: Option<PullMode>,
) -> Result<PullResult, String> {
    allow_window(window.label())?;
    let state = app.state::<MobileBridgeState>();
    let mut runtime = state.0.lock().await;
    let mut config = load_config(&app).await?;
    if !config.enabled {
        return Err("手机轻协同尚未启用。".into());
    }
    match mode.unwrap_or(PullMode::List) {
        PullMode::List => {
            let response = authenticated(
                &config,
                &mut runtime,
                Method::GET,
                "/v4/inbox/items?status=pending&limit=50",
                None,
            )
            .await?;
            let result: InboxView = parse(response).await?;
            runtime.items.clone_from(&result.items);
            config.last_pulled_at = Some(chrono::Utc::now().to_rfc3339());
            save_config(&app, &config).await?;
            Ok(PullResult::List(result))
        }
        PullMode::Image { id } => {
            let item = runtime
                .items
                .iter()
                .find(|item| item.id == id)
                .cloned()
                .ok_or("收件条目已变化，请重新拉取。")?;
            let (path, mime, bytes) = cached_image(&app, &config, &mut runtime, &item).await?;
            Ok(PullResult::Image {
                bytes: bytes.len(),
                path: path.to_string_lossy().into_owned(),
                data_url: format!("data:{mime};base64,{}", STANDARD.encode(&bytes)),
            })
        }
        PullMode::Bundle {
            ids,
            compact_images,
        } => bundle(&app, &config, &mut runtime, ids, compact_images).await,
    }
}

fn item_id(value: &str) -> Result<Uuid, String> {
    Uuid::parse_str(value).map_err(|_| "收件条目或口令编号无效。".into())
}

#[tauri::command]
pub(crate) async fn asaba_mobile_inbox_ack(
    app: tauri::AppHandle,
    window: WebviewWindow,
    id: String,
    status: String,
    desktop_ref: Option<String>,
) -> Result<(), String> {
    allow_window(window.label())?;
    let path = format!("/v4/inbox/items/{}/ack", item_id(&id)?);
    let state = app.state::<MobileBridgeState>();
    let mut runtime = state.0.lock().await;
    let config = load_config(&app).await?;
    let response = authenticated(
        &config,
        &mut runtime,
        Method::POST,
        &path,
        Some(json!({"status":status,"desktopRef":desktop_ref})),
    )
    .await?;
    let _: Value = parse(response).await?;
    runtime.items.retain(|item| item.id != id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn asaba_mobile_snapshot_push(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<BridgeStatus, String> {
    allow_window(window.label())?;
    let state = app.state::<MobileBridgeState>();
    let mut runtime = state.0.lock().await;
    let mut config = load_config(&app).await?;
    if !config.enabled {
        return Err("手机轻协同尚未启用。".into());
    }
    let snapshot = snapshot::build(&app).await?;
    let response = authenticated(
        &config,
        &mut runtime,
        Method::PUT,
        "/v4/mobile/snapshot",
        Some(snapshot),
    )
    .await?;
    let result: Value = parse(response).await?;
    config.last_snapshot_at = result["updatedAt"].as_str().map(str::to_owned);
    save_config(&app, &config).await?;
    status(config).await
}

#[tauri::command]
pub(crate) async fn asaba_mobile_token_manage(
    app: tauri::AppHandle,
    window: WebviewWindow,
    action: String,
    label: Option<String>,
    id: Option<String>,
) -> Result<Value, String> {
    allow_window(window.label())?;
    let (method, path, body) = match action.as_str() {
        "list" => (Method::GET, "/v4/inbox/tokens".into(), None),
        "create" => (
            Method::POST,
            "/v4/inbox/tokens".into(),
            Some(json!({"label":label.ok_or("请填写口令名称。")?})),
        ),
        "revoke" => (
            Method::DELETE,
            format!("/v4/inbox/tokens/{}", item_id(id.as_deref().unwrap_or(""))?),
            None,
        ),
        _ => return Err("不支持的投递口令操作。".into()),
    };
    let state = app.state::<MobileBridgeState>();
    let mut runtime = state.0.lock().await;
    let config = load_config(&app).await?;
    parse(authenticated(&config, &mut runtime, method, &path, body).await?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_accepts_only_tls_and_named_loopback_http() {
        assert_eq!(
            server_url("https://example.test/").unwrap(),
            "https://example.test"
        );
        assert!(server_url("http://localhost:8787").is_ok());
        assert!(server_url("http://127.0.0.1:8787").is_ok());
        for bad in [
            "http://127.1",
            "http://example.test",
            "https://user@example.test",
            "https://example.test/?token=s",
            "file:///tmp",
        ] {
            assert!(server_url(bad).is_err(), "{bad}");
        }
    }
}
