use chrono::{DateTime, Utc};
use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};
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

pub(super) const MAX_PROFILE_BYTES: u64 = 32 * 1024;
const MAX_MEMORY_BYTES: u64 = 16 * 1024;
const MAX_MEMORY_CONTEXT_BYTES: usize = 4096;
pub(super) const MAX_SESSIONS_BYTES: u64 = 8 * 1024 * 1024;
const DEFAULT_PROFILE: &str = "# 个人档案\n\n## 背景\n\n## 目标\n\n## 偏好\n";
pub(super) const DEFAULT_MEMORY: &str =
    "# 浅羽手账\n\n## 近期状态\n\n## 正在盯的事与 Flag\n\n## 摸清的习惯与偏好\n\n## 浅羽随手记\n";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemorySnapshot {
    pub(crate) markdown: String,
    pub(crate) updated_at: Option<String>,
    pub(crate) revision: String,
}

fn path(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(crate::asaba::data_dir(app)?.join(name))
}

pub(super) fn read_limited(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, String> {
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

pub(super) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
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

fn read_memory(path: &Path) -> Result<MemorySnapshot, String> {
    let Some(bytes) = read_limited(path, MAX_MEMORY_BYTES)? else {
        return Ok(MemorySnapshot {
            markdown: DEFAULT_MEMORY.into(),
            updated_at: None,
            revision: "empty".into(),
        });
    };
    let revision = hex::encode(&Sha256::digest(&bytes)[..8]);
    let markdown = String::from_utf8(bytes).map_err(|_| "浅羽手账需要使用 UTF-8 编码。")?;
    let modified = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|error| format!("无法读取浅羽手账更新时间：{error}"))?;
    Ok(MemorySnapshot {
        markdown,
        updated_at: Some(DateTime::<Utc>::from(modified).to_rfc3339()),
        revision,
    })
}

pub(crate) async fn memory_snapshot(app: &tauri::AppHandle) -> Result<MemorySnapshot, String> {
    let path = path(app, "memory.md")?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let writes = app.state::<ProfileWrites>();
        let _guard = writes.0.lock().map_err(|_| "浅羽手账暂不可读。")?;
        read_memory(&path)
    })
    .await
    .map_err(|_| "无法读取浅羽手账。")?
}

fn memory_excerpt(markdown: &str) -> &str {
    if !markdown.lines().any(|line| {
        line.split_whitespace()
            .next()
            .is_some_and(|word| word.len() > 6 || !word.bytes().all(|byte| byte == b'#'))
    }) {
        return "";
    }
    if markdown.len() <= MAX_MEMORY_CONTEXT_BYTES {
        return markdown;
    }
    let prefix = &markdown[..markdown.floor_char_boundary(MAX_MEMORY_CONTEXT_BYTES)];
    match prefix.rsplit_once('\n') {
        Some((complete_lines, _)) => complete_lines.trim_end(),
        None => prefix,
    }
}

pub(crate) async fn memory_for_context(app: &tauri::AppHandle) -> String {
    match memory_snapshot(app).await {
        Ok(snapshot) => memory_excerpt(&snapshot.markdown).to_owned(),
        Err(_) => String::new(),
    }
}

fn write_memory(path: &Path, markdown: &str, expected_revision: Option<&str>) -> Result<bool, String> {
    if markdown.len() as u64 > MAX_MEMORY_BYTES {
        return Err("浅羽手账不能超过 16 KiB。".into());
    }
    if let Some(expected) = expected_revision {
        if read_memory(path)?.revision != expected {
            return Ok(false);
        }
    }
    write_atomic(path, markdown.as_bytes())?;
    Ok(true)
}

pub(crate) async fn write_memory_if_unchanged(
    app: &tauri::AppHandle,
    expected_revision: &str,
    markdown: String,
) -> Result<bool, String> {
    let path = path(app, "memory.md")?;
    let app = app.clone();
    let expected_revision = expected_revision.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let writes = app.state::<ProfileWrites>();
        let _guard = writes.0.lock().map_err(|_| "浅羽手账暂不可写。")?;
        write_memory(&path, &markdown, Some(&expected_revision))
    })
    .await
    .map_err(|_| "无法保存浅羽手账。")?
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

pub(super) fn write_sessions(app: &tauri::AppHandle, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_SESSIONS_BYTES {
        return Err("浅羽会话记录已达大小上限。".into());
    }
    write_atomic(&path(app, "sessions.json")?, bytes)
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
    write_profile(&app, markdown).await
}

pub(super) fn validate_profile_size(markdown: &str) -> Result<(), String> {
    if markdown.len() as u64 > MAX_PROFILE_BYTES {
        return Err("个人档案不能超过 32 KiB。".into());
    }
    Ok(())
}

pub(crate) async fn write_profile(app: &tauri::AppHandle, markdown: String) -> Result<(), String> {
    validate_profile_size(&markdown)?;
    let path = path(app, "profile.md")?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let writes = app.state::<ProfileWrites>();
        let _guard = writes.0.lock().map_err(|_| "个人档案暂不可写。")?;
        write_atomic(&path, markdown.as_bytes())
    })
    .await
    .map_err(|_| "无法保存个人档案")?
}

#[tauri::command]
pub(crate) async fn asaba_memory_read(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<MemorySnapshot, String> {
    super::asaba_agent::allow_window(window.label())?;
    memory_snapshot(&app).await
}

#[tauri::command]
pub(crate) async fn asaba_memory_write(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    markdown: String,
) -> Result<MemorySnapshot, String> {
    super::asaba_agent::allow_window(window.label())?;
    let path = path(&app, "memory.md")?;
    tauri::async_runtime::spawn_blocking(move || {
        let writes = app.state::<ProfileWrites>();
        let _guard = writes.0.lock().map_err(|_| "浅羽手账暂不可写。")?;
        write_memory(&path, &markdown, None)?;
        read_memory(&path)
    })
    .await
    .map_err(|_| "无法保存浅羽手账。")?
}

#[tauri::command]
pub(crate) async fn asaba_memory_clear(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<MemorySnapshot, String> {
    asaba_memory_write(app, window, DEFAULT_MEMORY.into()).await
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
    fn memory_defaults_and_guards_atomic_replacement() {
        let directory = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let path = directory.join("memory.md");
        let initial = read_memory(&path).unwrap();
        assert_eq!(initial.markdown, DEFAULT_MEMORY);
        assert_eq!(initial.updated_at, None);
        assert_eq!(initial.revision, "empty");
        assert!(!path.exists());

        let markdown = "a".repeat(MAX_MEMORY_BYTES as usize);
        assert!(write_memory(&path, &markdown, Some(&initial.revision)).unwrap());
        let saved = read_memory(&path).unwrap();
        assert_eq!(saved.markdown, markdown);
        assert!(saved
            .updated_at
            .as_deref()
            .is_some_and(|value| DateTime::parse_from_rfc3339(value).is_ok()));
        assert_eq!(
            saved.revision,
            hex::encode(&Sha256::digest(markdown.as_bytes())[..8])
        );
        assert_eq!(
            write_memory(&path, &(markdown + "字"), None).unwrap_err(),
            "浅羽手账不能超过 16 KiB。"
        );
        assert!(!write_memory(&path, "旧草稿", Some(&initial.revision)).unwrap());
        assert_eq!(read_memory(&path).unwrap().markdown, saved.markdown);

        assert!(write_memory(&path, DEFAULT_MEMORY, Some(&saved.revision)).unwrap());
        assert_eq!(read_memory(&path).unwrap().markdown, DEFAULT_MEMORY);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        fs::remove_file(path).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn memory_excerpt_ignores_empty_sections_and_truncates_utf8() {
        assert_eq!(memory_excerpt(DEFAULT_MEMORY), "");
        assert_eq!(memory_excerpt("  # 手账\n\n ## 状态\n  "), "");
        let markdown = format!("# 手账\n近期忙。\n{}", "字".repeat(1500));
        assert_eq!(memory_excerpt(&markdown), "# 手账\n近期忙。");
        let line = "字".repeat(1500);
        assert_eq!(memory_excerpt(&line).len(), 4095);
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
