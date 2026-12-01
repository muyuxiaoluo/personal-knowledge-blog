use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, WebviewWindow};

static SETTINGS: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ImageSearchProvider {
    #[default]
    Auto,
    Bocha,
    Serper,
    Tavily,
}

impl ImageSearchProvider {
    fn credential(self, app: &AppHandle) -> Result<keyring::Entry, String> {
        let account = match self {
            Self::Auto => return Err("自动模式无需 API Key。".into()),
            Self::Bocha => "asaba_image_search_bocha",
            Self::Serper => "asaba_image_search_serper",
            Self::Tavily => "asaba_image_search_tavily",
        };
        crate::integrations::credential_entry(&format!("{account}:{}", app.config().identifier))
    }
}

#[derive(Deserialize, Serialize, Default)]
struct Settings {
    #[serde(default)]
    provider: ImageSearchProvider,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImageSearchStatus {
    provider: ImageSearchProvider,
    has_key: bool,
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::asaba::data_dir(app)?.join("image-search.json"))
}

pub(super) fn provider_and_key(app: &AppHandle) -> Option<(ImageSearchProvider, String)> {
    let _guard = SETTINGS.lock().ok()?;
    let settings: Settings = crate::asaba::read_json(&path(app).ok()?).ok()?;
    let key = settings
        .provider
        .credential(app)
        .ok()?
        .get_password()
        .ok()?;
    (!key.is_empty()).then_some((settings.provider, key))
}

#[tauri::command]
pub(crate) async fn asaba_image_search_status(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<ImageSearchStatus, String> {
    if window.label() != "main" {
        return Err("请在主台配置参考图检索。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SETTINGS.lock().map_err(|_| "参考图设置暂不可用。")?;
        let settings: Settings = crate::asaba::read_json(&path(&app)?)?;
        Ok(ImageSearchStatus {
            provider: settings.provider,
            has_key: settings
                .provider
                .credential(&app)
                .ok()
                .and_then(|entry| entry.get_password().ok())
                .is_some_and(|key| !key.is_empty()),
        })
    })
    .await
    .map_err(|_| "无法读取参考图设置。")?
}

#[tauri::command]
pub(crate) async fn asaba_image_search_configure(
    app: AppHandle,
    window: WebviewWindow,
    provider: ImageSearchProvider,
    api_key: Option<String>,
    clear: bool,
) -> Result<ImageSearchStatus, String> {
    if window.label() != "main" {
        return Err("请在主台配置参考图检索。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SETTINGS.lock().map_err(|_| "参考图设置暂不可用。")?;
        let path = path(&app)?;
        let mut selected = provider;
        let mut has_key = false;
        if clear {
            match provider.credential(&app)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => return Err("无法从系统凭据管理器清除 API Key。".into()),
            }
            selected = ImageSearchProvider::Auto;
        } else if provider != ImageSearchProvider::Auto {
            let entry = provider.credential(&app)?;
            if let Some(key) = api_key
                .as_deref()
                .map(str::trim)
                .filter(|key| !key.is_empty())
            {
                if key.len() > 1024 || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
                    return Err("API Key 格式无效。".into());
                }
                entry.set_password(key).map_err(|_| "无法保存系统凭据。")?;
                has_key = true;
            } else {
                has_key = entry.get_password().ok().is_some_and(|key| !key.is_empty());
            }
        }
        crate::asaba::write_json(&path, &Settings { provider: selected })?;
        Ok(ImageSearchStatus {
            provider: selected,
            has_key,
        })
    })
    .await
    .map_err(|_| "无法更新参考图设置。")?
}
