use serde::{de::DeserializeOwned, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct ProfileWrites(Mutex<()>);

const MAX_PROFILE_BYTES: u64 = 32 * 1024;
const MAX_SESSIONS_BYTES: u64 = 8 * 1024 * 1024;
const DEFAULT_PROFILE: &str = "# 个人档案\n\n## 背景\n\n## 目标\n\n## 偏好\n";

fn path(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(crate::asaba::data_dir(app)?.join(name))
}

fn read_limited(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取浅羽本地记录：{error}")),
    };
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法读取浅羽本地记录：{error}"))?;
    if bytes.len() as u64 > limit {
        return Err("浅羽本地记录超出大小上限。".into());
    }
    Ok(Some(bytes))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let pending = path.with_extension(format!("{}.pending", Uuid::new_v4()));
    let result = (|| -> std::io::Result<()> {
        fs::create_dir_all(path.parent().ok_or(std::io::ErrorKind::InvalidInput)?)?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&pending)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&pending, path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&pending);
        return Err(format!("无法保存浅羽本地记录：{error}"));
    }
    Ok(())
}

fn read_profile(path: &Path) -> Result<String, String> {
    match read_limited(path, MAX_PROFILE_BYTES)? {
        Some(bytes) => String::from_utf8(bytes).map_err(|_| "个人档案需要使用 UTF-8 编码。".into()),
        None => Ok(DEFAULT_PROFILE.into()),
    }
}

pub(super) async fn profile(app: &tauri::AppHandle) -> Result<String, String> {
    let path = path(app, "profile.md")?;
    tauri::async_runtime::spawn_blocking(move || read_profile(&path))
        .await
        .map_err(|_| "无法读取个人档案")?
}

fn read_sessions_at<T: Default + DeserializeOwned>(path: &Path) -> Result<T, String> {
    match read_limited(path, MAX_SESSIONS_BYTES)? {
        Some(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| "浅羽会话记录无法解析，原文件已保留。".into()),
        None => Ok(T::default()),
    }
}

pub(super) fn read_sessions<T: Default + DeserializeOwned>(
    app: &tauri::AppHandle,
) -> Result<T, String> {
    read_sessions_at(&path(app, "sessions.json")?)
}

pub(super) fn write_sessions(app: &tauri::AppHandle, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "无法编码浅羽会话。")?;
    if bytes.len() as u64 > MAX_SESSIONS_BYTES {
        return Err("浅羽会话记录已达大小上限。".into());
    }
    write_atomic(&path(app, "sessions.json")?, &bytes)
}

#[tauri::command]
pub(crate) async fn asaba_profile_read(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<String, String> {
    super::asaba_agent::allow_window(window.label())?;
    profile(&app).await
}

#[tauri::command]
pub(crate) async fn asaba_profile_write(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    markdown: String,
) -> Result<(), String> {
    super::asaba_agent::allow_window(window.label())?;
    if markdown.len() as u64 > MAX_PROFILE_BYTES {
        return Err("个人档案不能超过 32 KiB。".into());
    }
    let path = path(&app, "profile.md")?;
    tauri::async_runtime::spawn_blocking(move || {
        let writes = app.state::<ProfileWrites>();
        let _guard = writes.0.lock().map_err(|_| "个人档案暂不可写。")?;
        write_atomic(&path, markdown.as_bytes())
    })
    .await
    .map_err(|_| "无法保存个人档案")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_defaults_and_atomically_replaces_existing_text() {
        let directory = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let path = directory.join("profile.md");
        assert_eq!(read_profile(&path).unwrap(), DEFAULT_PROFILE);
        assert!(!directory.exists());
        write_atomic(&path, "原档案".as_bytes()).unwrap();
        write_atomic(&path, "新档案".as_bytes()).unwrap();
        assert_eq!(read_profile(&path).unwrap(), "新档案");
        fs::remove_file(&path).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn corrupt_sessions_are_reported_and_preserved() {
        let path = std::env::temp_dir().join(format!("{}.json", Uuid::new_v4()));
        write_atomic(&path, b"{invalid").unwrap();
        assert!(read_sessions_at::<Vec<String>>(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{invalid");
        fs::remove_file(path).unwrap();
    }
}
