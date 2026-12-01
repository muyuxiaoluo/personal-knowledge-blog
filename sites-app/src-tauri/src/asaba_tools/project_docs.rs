//! Read-only Markdown access through a project's existing folder binding.
use super::folder_explore::{
    children, folder_name, folder_target, relative, relative_segments, root_key, select_root_key, split_root_key,
    utf8_text, validate_workspace_root,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::Metadata,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, WebviewWindow};

const MAX_MOUNTS: usize = 16;
const MAX_FILES: usize = 120;
const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarkdownFile {
    path: String,
    name: String,
    modified_at: Option<String>,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_name: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct MarkdownFiles {
    files: Vec<MarkdownFile>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MountedDocStatus {
    path: String,
    name: String,
    exists: bool,
    modified_at: Option<String>,
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarkdownDoc {
    path: String,
    name: String,
    modified_at: Option<String>,
    content: String,
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
}

fn modified_at(metadata: &Metadata) -> Option<String> {
    metadata
        .modified()
        .ok()
        .map(|value| DateTime::<Utc>::from(value).to_rfc3339_opts(SecondsFormat::Nanos, true))
}

fn file_name(relative_path: &str) -> &str {
    relative_path.rsplit(['/', '\\']).next().unwrap_or_default()
}

fn list_markdown_files(root: &Path) -> Result<MarkdownFiles, String> {
    let mut pending = vec![(root.to_owned(), 1)];
    let mut budget = 2000;
    let mut truncated = false;
    let mut files = Vec::new();
    while let Some((directory, level)) = pending.pop() {
        for (path, metadata) in children(root, &directory, &mut budget, &mut truncated)? {
            if metadata.is_dir() {
                if level < 4 {
                    pending.push((path, level + 1));
                } else {
                    truncated = true;
                }
            } else if is_markdown(&path) {
                let path = relative(root, &path);
                files.push(MarkdownFile {
                    name: file_name(&path).to_owned(),
                    path,
                    modified_at: modified_at(&metadata),
                    size: metadata.len(),
                    folder_name: None,
                });
            }
        }
        if budget == 0 && !pending.is_empty() {
            truncated = true;
            break;
        }
    }
    files.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    truncated |= files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    Ok(MarkdownFiles { files, truncated })
}

fn markdown_target(root: &Path, path: &str) -> Result<(PathBuf, Metadata), String> {
    let (target, metadata) = folder_target(root, path)?;
    if !metadata.is_file() || !is_markdown(&target) || metadata.len() > MAX_BYTES {
        return Err("仅支持不超过 1 MiB 的普通 Markdown 文件。".into());
    }
    Ok((target, metadata))
}

fn read_markdown_doc(root: &Path, path: &str) -> Result<MarkdownDoc, String> {
    let (target, metadata) = markdown_target(root, path)?;
    let content = utf8_text(&target, MAX_BYTES)?;
    let path = relative(root, &target);
    Ok(MarkdownDoc {
        name: file_name(&path).to_owned(),
        path,
        modified_at: modified_at(&metadata),
        content,
    })
}

pub(super) fn stored_paths(raw: &str) -> Vec<String> {
    let paths: Vec<serde_json::Value> = serde_json::from_str(raw).unwrap_or_default();
    let mut seen = HashSet::new();
    paths
        .iter()
        .filter_map(|value| {
            let path = value.as_str()?.replace('\\', "/");
            let normalized = relative_segments(&path).ok()?.collect::<Vec<_>>().join("/");
            (is_markdown(Path::new(&normalized)) && seen.insert(normalized.clone()))
                .then_some(normalized)
        })
        .take(MAX_MOUNTS)
        .collect()
}

fn resolve_doc_folder<'a>(folders: &'a [String], path: &'a str) -> Result<(&'a str, &'a str), String> {
    if let Some((key, relative_path)) = split_root_key(path) {
        return Ok((&folders[select_root_key(folders, key)?], relative_path));
    }
    let folder = folders.first().ok_or("此项目尚未绑定文件夹。")?;
    Ok((folder, path))
}

pub(super) fn list_bound_markdown(folders: &[String]) -> Result<MarkdownFiles, String> {
    if folders.is_empty() { return Err("此项目尚未绑定文件夹。".into()); }
    let mut result = MarkdownFiles { files: Vec::new(), truncated: false };
    let mut readable = false;
    for folder in folders {
        let listed = validate_workspace_root(folder).and_then(|root| list_markdown_files(&root));
        let mut listed = match listed {
            Ok(listed) => listed,
            Err(error) if folders.len() == 1 => return Err(error),
            Err(_) => { result.truncated = true; continue; }
        };
        readable = true;
        if folders.len() > 1 {
            let key = root_key(folder);
            for file in &mut listed.files {
                file.path = format!("{key}/{}", file.path);
                file.folder_name = Some(folder_name(folder).into());
            }
        }
        result.files.extend(listed.files);
        result.truncated |= listed.truncated;
    }
    if !readable { return Err("项目绑定文件夹当前无法读取。".into()); }
    result.files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at).then_with(|| a.path.cmp(&b.path)));
    result.truncated |= result.files.len() > MAX_FILES;
    result.files.truncate(MAX_FILES);
    Ok(result)
}

pub(super) fn bound_doc_status(folders: &[String], paths: Vec<String>) -> Vec<MountedDocStatus> {
    paths.into_iter().take(MAX_MOUNTS).map(|path| {
        let resolved = resolve_doc_folder(folders, &path);
        let metadata = resolved.as_ref().ok().and_then(|(folder, relative_path)| {
            let root = validate_workspace_root(folder).ok()?;
            markdown_target(&root, relative_path).ok().map(|(_, metadata)| metadata)
        });
        MountedDocStatus {
            name: file_name(&path).to_owned(),
            folder_name: (folders.len() > 1 || split_root_key(&path).is_some())
                .then(|| resolved.ok().map(|(folder, _)| folder_name(folder).to_owned())).flatten(),
            path,
            exists: metadata.is_some(),
            modified_at: metadata.as_ref().and_then(modified_at),
            size: metadata.as_ref().map(Metadata::len),
        }
    }).collect()
}

pub(super) fn read_bound_markdown(folders: &[String], path: &str) -> Result<MarkdownDoc, String> {
    let (folder, relative_path) = resolve_doc_folder(folders, path)?;
    let mut doc = read_markdown_doc(&validate_workspace_root(folder)?, relative_path)?;
    if split_root_key(path).is_some() { doc.path = format!("{}/{}", root_key(folder), doc.path); }
    Ok(doc)
}

async fn with_project_folders<T: Send + 'static>(
    app: AppHandle,
    window: WebviewWindow,
    project_id: String,
    operation: impl FnOnce(&[String]) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if window.label() != "main" {
        return Err("请在主台打开项目目录文档。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bindings = crate::companion_worker::bound_repositories(&app)?;
        let folders = bindings.get(&project_id).map(Vec::as_slice).unwrap_or_default();
        operation(folders)
    })
    .await
    .map_err(|_| "读取项目目录文档失败。")?
}

#[tauri::command]
pub(crate) async fn asaba_project_list_markdown_files(
    app: AppHandle,
    window: WebviewWindow,
    project_id: String,
) -> Result<MarkdownFiles, String> {
    with_project_folders(app, window, project_id, list_bound_markdown).await
}

#[tauri::command]
pub(crate) async fn asaba_project_mounted_docs_status(
    app: AppHandle,
    window: WebviewWindow,
    project_id: String,
    paths: Vec<String>,
) -> Result<Vec<MountedDocStatus>, String> {
    with_project_folders(app, window, project_id, move |folders| {
        Ok(bound_doc_status(folders, paths))
    })
    .await
}

#[tauri::command]
pub(crate) async fn asaba_project_read_markdown_doc(
    app: AppHandle,
    window: WebviewWindow,
    project_id: String,
    relative_path: String,
) -> Result<MarkdownDoc, String> {
    with_project_folders(app, window, project_id, move |folders| {
        read_bound_markdown(folders, &relative_path)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asaba_tools::folder_explore::tests::Fixture;
    use std::{
        fs::{self, File, FileTimes},
        time::{Duration, UNIX_EPOCH},
    };

    #[test]
    fn lists_only_markdown_within_the_depth_and_sorts_by_modified_time_then_path() {
        let root = Fixture::new();
        for (path, seconds) in [
            ("docs/进度.MARKDOWN", 400),
            ("a.md", 300),
            ("b.md", 300),
            ("one/two/three/four.md", 200),
            ("one/two/three/four/not-listed.md", 500),
            (".git/hidden.md", 600),
            ("node_modules/hidden.md", 600),
            ("secret.md", 600),
            (".env.production.md", 600),
            ("notes.txt", 600),
        ] {
            root.write(path, "内容");
            File::options()
                .write(true)
                .open(root.0.join(path))
                .unwrap()
                .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(seconds)))
                .unwrap();
        }
        let result = list_markdown_files(&root.0).unwrap();
        assert_eq!(
            result
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            [
                "docs/进度.MARKDOWN",
                "a.md",
                "b.md",
                "one/two/three/four.md"
            ]
        );
        assert_eq!(result.files[0].name, "进度.MARKDOWN");
        assert_eq!(result.files[0].size, 6);
        assert_eq!(
            result.files[0].modified_at.as_deref(),
            Some("1970-01-01T00:06:40.000000000Z")
        );
        assert!(result.truncated);
    }

    #[test]
    fn scan_and_response_respect_their_limits() {
        let root = Fixture::new();
        for index in 0..2004 {
            root.write(&format!("{index:04}.md"), "");
        }
        let result = list_markdown_files(&root.0).unwrap();
        assert_eq!(result.files.len(), MAX_FILES);
        assert!(result.truncated);
        let status = bound_doc_status(&[super::super::folder_explore::display_path(&root.0)], (0..20).map(|i| format!("{i:04}.md")).collect());
        assert_eq!(status.len(), MAX_MOUNTS);
        assert!(status.iter().all(|file| file.exists));
    }

    #[test]
    fn status_and_reader_reject_missing_or_unsafe_targets_without_disclosing_metadata() {
        let root = Fixture::new();
        let outside = Fixture::new();
        outside.write("private.md", "private");
        let link = root.link_dir("escape", &outside.0);
        root.write("docs/安全.md", "# 原版");
        root.write("memo.txt", "外文");
        root.write("docs/credentials.md", "敏感");
        root.write("too-large.md", vec![b'a'; MAX_BYTES as usize + 1]);
        let rejected = [
            "docs/../memo.md",
            r"docs\..\memo.md",
            "escape/private.md",
            "memo.txt",
            "docs/credentials.md",
            "too-large.md",
            "missing.md",
            "/private.md",
        ];
        let status = bound_doc_status(&[super::super::folder_explore::display_path(&root.0)], rejected.iter().map(|p| p.to_string()).collect());
        for (requested, file) in rejected.into_iter().zip(status) {
            assert_eq!(file.path, requested);
            assert!(
                !file.exists && file.modified_at.is_none() && file.size.is_none(),
                "{requested}"
            );
            assert!(
                read_markdown_doc(&root.0, requested).is_err(),
                "{requested}"
            );
        }
        assert!(!list_markdown_files(&root.0)
            .unwrap()
            .files
            .iter()
            .any(|file| file.path.starts_with("escape/")));
        fs::remove_dir(&link)
            .or_else(|_| fs::remove_file(&link))
            .unwrap();

        root.write("binary.md", [b'a', 0]);
        root.write("invalid.md", [0xff]);
        for path in ["binary.md", "invalid.md"] {
            assert!(read_markdown_doc(&root.0, path).is_err());
        }
        let first = read_markdown_doc(&root.0, r"docs\安全.md").unwrap();
        assert_eq!(
            (first.path.as_str(), first.content.as_str()),
            ("docs/安全.md", "# 原版")
        );
        root.write("docs/安全.md", "# 新版");
        assert_eq!(
            read_markdown_doc(&root.0, "docs/安全.md").unwrap().content,
            "# 新版"
        );
    }
}
