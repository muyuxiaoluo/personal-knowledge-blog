//! Shared folder authorization, path isolation and credential filtering.
use super::{checked, document_extract::{self, RichFormat, LEGACY_DOC_ERROR, MAX_RICH_DOC_BYTES}, MAX_TEXT_FILE_BYTES};
use crate::companion_codex::clip;
use serde::Deserialize;
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::{collections::{HashMap, HashSet}, fs::{self, File, Metadata}, io::{BufRead, BufReader, Read}, path::{Path, PathBuf}};

pub(crate) const NO_FOLDER: &str = "尚未挂载文件夹。请点击输入框左下角「+ → 挂载只读文件夹」，或在项目中绑定本地目录。";
pub(crate) const MAX_FOLDERS: usize = 5;
const READ_FILE_CHARS: usize = 6_000;
const MAX_RICH_SEARCH_MISSES: usize = 15;

fn sensitive_directory(name: &str) -> bool {
    matches!(name.to_ascii_lowercase().as_str(), ".ssh" | ".aws" | ".gnupg" | "appdata" | "windows" | "program files" | "program files (x86)" | "programdata" | "$recycle.bin" | "system volume information")
}

pub(crate) fn excluded_folder_entry(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    sensitive_directory(&n)
        || matches!(n.as_str(), ".git" | "node_modules" | "target" | "build" | "install" | "log" | "dist" | "desktop-dist" | "__pycache__" | ".venv" | "venv" | ".next" | ".cache" | ".pytest_cache" | ".idea" | ".vscode")
        || ((n == ".env" || n.starts_with(".env.")) && n != ".env.example" && n != ".env.sample")
        || [".pem", ".key", ".p12", ".pfx", ".kdbx"].iter().any(|ext| n.ends_with(ext))
        || n.starts_with("id_rsa") || n.starts_with("id_ed25519") || n.contains("secret") || n.contains("credential")
}

pub(crate) fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(network) = value.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{network}");
    }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()
}

pub(crate) fn normalized_folder_key(path: &str) -> String {
    let path = path.replace('\\', "/");
    if cfg!(windows) { path.to_lowercase() } else { path }
}

pub(super) fn root_key(path: &str) -> String {
    let hash = normalized_folder_key(path).bytes().fold(0x811c9dc5u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x01000193)
    });
    format!("@{hash:08x}")
}

pub(super) fn split_root_key(path: &str) -> Option<(&str, &str)> {
    let (key, relative_path) = path.split_once('/')?;
    let hex = key.strip_prefix('@')?;
    (hex.len() == 8 && hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
        .then_some((key, relative_path))
}

pub(super) fn select_root_key(folders: &[String], key: &str) -> Result<usize, String> {
    let mut matches = folders.iter().enumerate().filter(|(_, folder)| root_key(folder) == key);
    let (index, _) = matches.next().ok_or("对应项目文件夹已移除")?;
    if matches.next().is_some() { return Err("项目文件夹标识冲突，无法安全定位文档。".into()); }
    Ok(index)
}

pub(crate) fn normalize_workspace_folders(paths: &[String]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut folders = Vec::new();
    for path in paths {
        let folder = display_path(&validate_workspace_root(path)?);
        if seen.insert(normalized_folder_key(&folder)) {
            if folders.len() == MAX_FOLDERS { return Err("最多可挂载 5 个文件夹。".into()); }
            folders.push(folder);
        }
    }
    Ok(folders)
}

pub(crate) fn validate_workspace_root(directory: &str) -> Result<PathBuf, String> {
    const INVALID: &str = "无法挂载：请选择真实存在的普通文件夹，避开磁盘根目录、系统目录、用户主目录根和敏感凭据目录。";
    let input = Path::new(directory);
    if !input.is_absolute() || directory.chars().any(char::is_control) || input.components().any(|part| part == std::path::Component::ParentDir) {
        return Err(INVALID.into());
    }
    // Reject junctions and symbolic links in every supplied ancestor, including the root.
    for ancestor in input.ancestors().filter(|p| p.file_name().is_some()) {
        let metadata = fs::symlink_metadata(ancestor).map_err(|_| INVALID)?;
        if is_unsafe_folder_entry(ancestor, &metadata) { return Err(INVALID.into()); }
    }
    let root = input.canonicalize().map_err(|_| INVALID)?;
    if !root.is_dir() || root.parent().is_none() || root.components().any(|p| sensitive_directory(&p.as_os_str().to_string_lossy())) {
        return Err(INVALID.into());
    }
    for variable in ["USERPROFILE", "HOME"] {
        if let Some(home) = std::env::var_os(variable).and_then(|p| fs::canonicalize(p).ok()) {
            if root == home { return Err(INVALID.into()); }
        }
    }
    for variable in ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"] {
        if let Some(system) = std::env::var_os(variable).and_then(|p| fs::canonicalize(p).ok()) {
            if root.starts_with(system) { return Err(INVALID.into()); }
        }
    }
    #[cfg(unix)]
    if ["/etc", "/proc", "/sys", "/dev", "/usr", "/bin", "/sbin", "/var", "/boot", "/root"].iter().any(|p| root.starts_with(p)) {
        return Err(INVALID.into());
    }
    Ok(root)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ExploreInput {
    project_id: Option<String>,
    folder: Option<String>,
    sub_path: Option<String>,
    max_depth: Option<usize>,
    query: Option<String>,
    file_ext: Option<String>,
    path: Option<String>,
    start_line: Option<usize>,
    max_lines: Option<usize>,
}

pub(super) fn authorized_folders<'a>(bindings: &'a HashMap<String, Vec<String>>, workspace: &'a [String], project: Option<&str>) -> Result<&'a [String], String> {
    match project {
        Some(id) => bindings.get(id).filter(|folders| !folders.is_empty()).map(Vec::as_slice)
            .ok_or_else(|| "此项目尚未绑定文件夹。请在「项目与行动」中绑定本地文件夹。".into()),
        None if workspace.is_empty() => Err(NO_FOLDER.into()),
        None => Ok(workspace),
    }
}

pub(super) fn folder_name(path: &str) -> &str {
    Path::new(path).file_name().and_then(|name| name.to_str()).unwrap_or(path)
}

fn select_folder(folders: &[String], selection: &str, by_name_only: bool) -> Result<usize, String> {
    if !by_name_only {
        if let Ok(number) = selection.parse::<usize>() {
            if (1..=folders.len()).contains(&number) { return Ok(number - 1); }
        }
        let key = normalized_folder_key(selection);
        if let Some(index) = folders.iter().position(|folder| normalized_folder_key(folder) == key) { return Ok(index); }
    }
    let key = normalized_folder_key(selection);
    let mut matching = folders.iter().enumerate().filter(|(_, folder)| normalized_folder_key(folder_name(folder)) == key);
    if let Some((index, _)) = matching.next() {
        if matching.next().is_none() { return Ok(index); }
    }
    Err("文件夹名称不存在或不唯一，请用 folder 指明目录编号或完整路径。".into())
}

pub(super) fn resolve_authorized_file(
    bindings: &HashMap<String, Vec<String>>,
    workspace: &[String],
    project_id: Option<&str>,
    folder: Option<&str>,
    path: &str,
) -> Result<(PathBuf, String), String> {
    let folders = authorized_folders(bindings, workspace, project_id)?;
    let normalized = path.replace('\\', "/");
    let (index, path) = if let Some((key, path)) = project_id.and_then(|_| split_root_key(&normalized)) {
        let index = select_root_key(folders, key)?;
        if let Some(folder) = folder {
            if select_folder(folders, folder, false)? != index { return Err("folder 与文档所属目录不一致。".into()); }
        }
        (index, path)
    } else if let Some(folder) = folder {
        (select_folder(folders, folder, false)?, normalized.as_str())
    } else if folders.len() == 1 {
        (0, normalized.as_str())
    } else {
        let (folder, path) = normalized.split_once('/').ok_or("已挂载多个目录，请提供 folder 或使用「目录名/相对路径」。")?;
        let folder = folder.strip_prefix('[').and_then(|name| name.strip_suffix(']')).unwrap_or(folder);
        (select_folder(folders, folder, true)?, path)
    };
    if path.is_empty() { return Err("请输入文件相对路径。".into()); }
    let root = validate_workspace_root(&folders[index])?;
    let (target, metadata) = folder_target(&root, path)?;
    if !metadata.is_file() { return Err("请选择普通文件。".into()); }
    let path = relative(&root, &target);
    Ok((target, path))
}

pub(super) fn execute(name: &str, bindings: &HashMap<String, Vec<String>>, workspace: &[String], value: Value, cache_dir: Option<&Path>) -> Result<Value, String> {
    let args: ExploreInput = super::decode(value)?;
    if name == "read_folder_file" {
        let (target, path) = resolve_authorized_file(bindings, workspace, args.project_id.as_deref(), args.folder.as_deref(), args.path.as_deref().unwrap_or_default())?;
        return read_file(&target, &path, &args, cache_dir);
    }
    let folders = authorized_folders(bindings, workspace, args.project_id.as_deref())?;
    let mut rich_remaining = MAX_RICH_SEARCH_MISSES;
    let selected = if let Some(folder) = &args.folder {
        select_folder(folders, folder, false)?
    } else if folders.len() == 1 {
        0
    } else {
        match name {
            "list_folder_tree" => {
                let top = ExploreInput { max_depth: Some(1), ..Default::default() };
                let result: Vec<_> = folders.iter().enumerate().map(|(index, folder)| {
                    let tree = validate_workspace_root(folder).and_then(|root| list_tree(&root, &top))
                        .unwrap_or_else(|error| json!({"error":error}));
                    json!({"number":index+1,"name":folder_name(folder),"path":folder,"tree":tree})
                }).collect();
                return Ok(json!({"folders":result,"hint":"用 folder 指明目录编号、唯一名称或完整路径后深入查看。"}));
            }
            "search_folder_content" => {
                let subpath = args.sub_path.as_deref().unwrap_or_default().replace('\\', "/");
                let _ = relative_segments(&subpath)?;
                let mut matches = Vec::new();
                let mut count = 0;
                let mut scanned = 0;
                let mut truncated = false;
                let mut unavailable = Vec::new();
                for (index, folder) in folders.iter().enumerate() {
                    let Ok(root) = validate_workspace_root(folder) else { unavailable.push(index + 1); continue; };
                    if !subpath.is_empty() && !folder_target(&root, &subpath).is_ok_and(|(_, metadata)| metadata.is_dir()) {
                        unavailable.push(index + 1);
                        continue;
                    }
                    let prefix = format!("[{}]/", folder_name(folder));
                    let result = search_with_prefix(&root, &args, &prefix, cache_dir, &mut rich_remaining)?;
                    count += result["matchCount"].as_u64().unwrap_or_default();
                    scanned += result["scannedFiles"].as_u64().unwrap_or_default();
                    truncated |= result["truncated"] == true;
                    if let Some(text) = result["matches"].as_str().filter(|text| !text.is_empty()) { matches.push(text.to_owned()); }
                }
                if unavailable.len() == folders.len() { return Err("在已挂载文件夹中找不到可检索的目录。".into()); }
                return Ok(json!({"matchCount":count,"scannedFiles":scanned,"truncated":truncated,"matches":matches.join("\n"),"unavailableFolders":unavailable}));
            }
            _ => return Err("未知目录工具。".into()),
        }
    };
    let root = validate_workspace_root(&folders[selected])?;
    match name {
        "list_folder_tree" => list_tree(&root, &args),
        "search_folder_content" => search_with_prefix(&root, &args, "", cache_dir, &mut rich_remaining),
        _ => Err("未知目录工具。".into()),
    }
}

pub(crate) fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

// Limit entries examined, including excluded entries, before sorting or recursing.
pub(super) fn children(root: &Path, directory: &Path, budget: &mut usize, truncated: &mut bool) -> Result<Vec<(PathBuf, Metadata)>, String> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(directory).map_err(|_| "无法列出文件夹。")? {
        if *budget == 0 { *truncated = true; break; }
        *budget -= 1;
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if excluded_folder_entry(&name) { continue; }
        if let Ok((path, metadata)) = folder_target(root, &relative(root, &entry.path())) {
            if metadata.is_file() || metadata.is_dir() { entries.push((path, metadata)); }
        }
    }
    entries.sort_by(|a, b| b.1.is_dir().cmp(&a.1.is_dir()).then_with(|| a.0.file_name().cmp(&b.0.file_name())));
    Ok(entries)
}

fn file_size(bytes: u64) -> String {
    const KIB: u64 = 1024;
    const MIB: u64 = KIB * KIB;
    if bytes < KIB {
        format!("{bytes}B")
    } else if bytes < MIB {
        format!("{:.1}KB", bytes as f64 / KIB as f64)
    } else {
        format!("{:.1}MB", bytes as f64 / MIB as f64)
    }
}

fn list_tree(root: &Path, args: &ExploreInput) -> Result<Value, String> {
    let depth = args.max_depth.unwrap_or(2);
    if !(1..=4).contains(&depth) { return Err("maxDepth 应为 1 到 4。".into()); }
    let (target, metadata) = folder_target(root, args.sub_path.as_deref().unwrap_or(""))?;
    if !metadata.is_dir() { return Err("请选择目录。".into()); }
    fn visit(root: &Path, dir: &Path, depth: usize, budget: &mut usize, entries: &mut Vec<String>, truncated: &mut bool) -> Result<(), String> {
        for (path, metadata) in children(root, dir, budget, truncated)? {
            if entries.len() == 100 { *truncated = true; break; }
            let name = relative(root, &path);
            let date = metadata.modified().ok()
                .map(chrono::DateTime::<chrono::Utc>::from)
                .map_or_else(|| "日期未知".into(), |time| time.date_naive().to_string());
            entries.push(if metadata.is_dir() {
                format!("D {name} ({date})")
            } else {
                format!("F {name} ({}, {date})", file_size(metadata.len()))
            });
            if metadata.is_dir() {
                if depth > 1 {
                    visit(root, &path, depth - 1, budget, entries, truncated)?;
                } else if fs::read_dir(&path).map(|mut d| d.next().is_some()).unwrap_or(false) {
                    *truncated = true;
                }
            }
        }
        Ok(())
    }
    let mut entries = Vec::new();
    let mut truncated = false;
    visit(root, &target, depth, &mut 1500, &mut entries, &mut truncated)?;
    let mut result = json!({"path":relative(root, &target),"count":entries.len(),"truncated":truncated,"entries":entries.join("\n")});
    if target == root {
        for name in ["README.md", "readme.md"] {
            if let Ok((path, metadata)) = folder_target(root, name) {
                if metadata.is_file() {
                    if let Ok(preview) = folder_document(&path, 1000) { result["readme"] = preview; break; }
                }
            }
        }
    }
    Ok(result)
}

pub(super) fn utf8_text(path: &Path, limit: u64) -> Result<String, String> {
    let file = File::open(path).map_err(|_| "无法打开文件。")?;
    let metadata = file.metadata().map_err(|_| "无法读取文件。")?;
    if !metadata.is_file() || metadata.len() > limit { return Err("仅支持大小上限内的普通文件。".into()); }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| "无法读取文件。")?;
    if bytes.len() as u64 > limit || bytes.contains(&0) { return Err("文件过大或为二进制文件。".into()); }
    String::from_utf8(bytes).map_err(|_| "仅支持 UTF-8 文本。".into())
}

fn search_with_prefix(
    root: &Path,
    args: &ExploreInput,
    prefix: &str,
    cache_dir: Option<&Path>,
    rich_remaining: &mut usize,
) -> Result<Value, String> {
    let query = checked(args.query.clone().ok_or("请输入检索关键词。")?, 120)?.to_lowercase();
    let ext = args.file_ext.as_deref().map(|e| e.trim_start_matches('.').to_lowercase());
    if ext.as_ref().is_some_and(|e| e.is_empty() || e.len() > 24 || !e.chars().all(|c| c.is_alphanumeric())) { return Err("文件扩展名无效。".into()); }
    let (target, metadata) = folder_target(root, args.sub_path.as_deref().unwrap_or(""))?;
    if !metadata.is_dir() { return Err("请选择检索目录。".into()); }
    let mut stack = vec![(target, 0)];
    let mut budget = 20_000;
    let mut truncated = false;
    let mut scanned = 0;
    let mut match_count = 0;
    let mut matches = String::new();
    'scan: while let Some((dir, depth)) = stack.pop() {
        for (path, metadata) in children(root, &dir, &mut budget, &mut truncated)? {
            if metadata.is_dir() {
                if depth < 64 { stack.push((path, depth + 1)); } else { truncated = true; }
                continue;
            }
            let extension = path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase();
            if extension == "doc" || ext.as_ref().is_some_and(|filter| *filter != extension) { continue; }
            let rich = RichFormat::from_extension(&extension).is_some();
            let limit = if rich { MAX_RICH_DOC_BYTES } else { 512 * 1024 };
            if metadata.len() > limit { continue; }
            if scanned == 1200 { truncated = true; break 'scan; }
            let text = if rich {
                match document_extract::extract_for_search(&path, cache_dir, rich_remaining) {
                    Ok(Some(document)) => {
                        truncated |= document.truncated;
                        document.text
                    }
                    Ok(None) => { truncated = true; continue; }
                    Err(_) => continue,
                }
            } else {
                let Ok(text) = utf8_text(&path, limit) else { continue };
                text
            };
            scanned += 1;
            let mut header_written = false;
            for (index, line) in text.lines().enumerate() {
                if line.to_lowercase().contains(&query) {
                    if match_count == 25 { truncated = true; break 'scan; }
                    if !matches.is_empty() { matches.push('\n'); }
                    if !header_written {
                        writeln!(matches, "== {prefix}{} ==", relative(root, &path)).unwrap();
                        header_written = true;
                    }
                    let excerpt: String = line.trim().chars().take(180).collect();
                    write!(matches, "L{}: {excerpt}", index + 1).unwrap();
                    match_count += 1;
                }
            }
        }
        if budget == 0 { truncated |= !stack.is_empty(); break; }
    }
    Ok(json!({"matchCount":match_count,"scannedFiles":scanned,"truncated":truncated,"matches":matches}))
}

fn read_file(target: &Path, path: &str, args: &ExploreInput, cache_dir: Option<&Path>) -> Result<Value, String> {
    let start = args.start_line.unwrap_or(1);
    let count = args.max_lines.unwrap_or(100);
    if start == 0 || !(1..=260).contains(&count) { return Err("startLine 从 1 开始，maxLines 应为 1 到 260。".into()); }
    if target.extension().is_some_and(|e| e.eq_ignore_ascii_case("doc")) {
        return Err(LEGACY_DOC_ERROR.into());
    }
    if RichFormat::from_path(target).is_some() {
        let document = document_extract::extract_cached(target, cache_dir)?;
        let mut result = paginate(path, document.text.lines().map(Ok), start, count)?;
        let Value::Object(fields) = serde_json::to_value(&document).map_err(|_| "无法读取文档元信息。")? else {
            unreachable!("document metadata serializes as an object");
        };
        result.as_object_mut().expect("pagination returns an object").extend(fields);
        return Ok(result);
    }
    let file = File::open(target).map_err(|_| "无法打开文件。")?;
    let metadata = file.metadata().map_err(|_| "无法读取文件。")?;
    if !metadata.is_file() || metadata.len() > MAX_TEXT_FILE_BYTES { return Err("仅支持不超过 2 MiB 的普通文本。".into()); }
    let lines = BufReader::new(file.take(MAX_TEXT_FILE_BYTES + 1)).lines()
        .map(|line| line.map_err(|_| "仅支持 UTF-8 文本。"));
    paginate(path, lines, start, count)
}

fn paginate<T: AsRef<str>>(path: &str, lines: impl Iterator<Item = Result<T, &'static str>>, start: usize, count: usize) -> Result<Value, String> {
    let mut content = String::new();
    let mut total = 0;
    let mut end = 0;
    let mut chars = 0;
    let mut clipped = false;
    // Stream through lines to count them; retain only the requested interval.
    for line in lines {
        let line = line?;
        let line = line.as_ref();
        if line.contains('\0') { return Err("无法读取二进制文件。".into()); }
        total += 1;
        if total < start || total - start >= count || clipped { continue; }
        let separator = usize::from(end != 0);
        let available = READ_FILE_CHARS.saturating_sub(chars + separator);
        if available == 0 { clipped = true; continue; }
        if separator != 0 { content.push('\n'); chars += 1; }
        let offset = line.char_indices().nth(available).map(|(offset, _)| offset);
        let part = &line[..offset.unwrap_or(line.len())];
        chars += part.chars().count();
        clipped = offset.is_some();
        content.push_str(part);
        end = total;
    }
    Ok(json!({"path":path,"startLine":start,"endLine":end,"totalLines":total,"hasMore":clipped || total>end.max(start.saturating_sub(1)),"content":content}))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    #[test]
    fn multiple_folders_route_reads_search_and_stable_markdown() {
        use super::super::project_docs::{bound_doc_status, list_bound_markdown, read_bound_markdown};
        let fixture = Fixture::new();
        let alpha = fixture.0.join("alpha");
        let beta = fixture.0.join("beta");
        for (folder, label) in [(&alpha, "alpha"), (&beta, "beta")] {
            fs::create_dir(folder).unwrap();
            fs::write(folder.join("plan.md"), format!("shared {label}")).unwrap();
        }
        let folders = normalize_workspace_folders(&[display_path(&alpha), display_path(&beta), display_path(&alpha)]).unwrap();
        assert_eq!(folders.len(), 2);
        let call = |name, args| execute(name, &HashMap::new(), &folders, args, None);
        assert_eq!(call("list_folder_tree", json!({})).unwrap()["folders"][1]["number"], 2);
        let matches = call("search_folder_content", json!({"query":"shared"})).unwrap();
        assert!(matches["matches"].as_str().unwrap().contains("[alpha]/plan.md"));
        assert!(matches["matches"].as_str().unwrap().contains("[beta]/plan.md"));
        assert!(call("read_folder_file", json!({"path":"plan.md"})).is_err());
        assert!(call("read_folder_file", json!({"path":"alpha/../beta/plan.md"})).is_err());
        assert_eq!(call("read_folder_file", json!({"path":"[beta]/plan.md"})).unwrap()["content"], "shared beta");
        assert_eq!(call("read_folder_file", json!({"folder":"1","path":"plan.md"})).unwrap()["content"], "shared alpha");
        let docs = serde_json::to_value(list_bound_markdown(&folders).unwrap()).unwrap();
        let beta = docs["files"].as_array().unwrap().iter().find(|doc| doc["folderName"] == "beta").unwrap();
        let key = beta["path"].as_str().unwrap();
        assert!(key.starts_with('@') && key.ends_with("/plan.md"));
        assert_eq!(serde_json::to_value(read_bound_markdown(&folders[1..], key).unwrap()).unwrap()["content"], "shared beta");
        assert_eq!(read_bound_markdown(&folders[..1], key).err().unwrap(), "对应项目文件夹已移除");
        assert_eq!(serde_json::to_value(bound_doc_status(&folders[..1], vec![key.into(), "plan.md".into()])).unwrap()[0]["exists"], false);
        assert_eq!(serde_json::to_value(read_bound_markdown(&folders, "plan.md").unwrap()).unwrap()["content"], "shared alpha");
    }

    pub(crate) struct Fixture(pub(crate) PathBuf);
    impl Fixture {
        pub(crate) fn new() -> Self {
            let path = std::env::current_dir().unwrap().join("target").join(format!("wave8-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        pub(crate) fn write(&self, path: &str, text: impl AsRef<[u8]>) {
            let file = self.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        fn tool(&self, name: &str, args: Value) -> Result<Value, String> {
            self.tool_with_cache(name, args, None)
        }
        fn tool_with_cache(&self, name: &str, args: Value, cache: Option<&Path>) -> Result<Value, String> {
            execute(name, &HashMap::new(), &[display_path(&self.0)], args, cache)
        }
        pub(crate) fn link_dir(&self, name: &str, target: &Path) -> PathBuf {
            let link = self.0.join(name);
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, &link).unwrap();
            #[cfg(windows)]
            if std::os::windows::fs::symlink_dir(target, &link).is_err() {
                // Junctions do not require Developer Mode or elevation on Windows.
                use std::os::windows::process::CommandExt;
                let command = format!(r#"mklink /J "{}" "{}""#, display_path(&link), display_path(target));
                let output = std::process::Command::new("cmd.exe").arg("/C").raw_arg(command).output().unwrap();
                assert!(output.status.success(), "mklink failed with {}", output.status);
            }
            link
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); } }

    #[test]
    fn rejects_unsafe_and_non_directory_roots() {
        let f = Fixture::new();
        f.write("file.txt", "text");
        for path in [f.0.join("missing"), f.0.join("file.txt")] {
            assert!(validate_workspace_root(&display_path(&path)).is_err());
        }
        assert!(validate_workspace_root("relative").is_err());
        let drive = f.0.ancestors().last().unwrap();
        assert!(validate_workspace_root(&display_path(drive)).is_err());
        for name in [".ssh", ".aws", ".gnupg", "AppData", "Windows", "Program Files"] {
            let path = f.0.join(name); fs::create_dir(&path).unwrap();
            assert!(validate_workspace_root(&display_path(&path)).is_err(), "{name}");
        }
        for env in ["USERPROFILE", "HOME", "WINDIR", "ProgramFiles"] {
            if let Ok(path) = std::env::var(env) { assert!(validate_workspace_root(&path).is_err(), "{env}"); }
        }
        assert!(validate_workspace_root(&display_path(&f.0)).is_ok());
        assert!(execute("list_folder_tree", &HashMap::new(), &[], json!({}), None).unwrap_err().contains("尚未挂载"));
    }

    #[test]
    fn filters_noise_and_credentials_in_all_three_tools() {
        let f = Fixture::new();
        let hidden = ["build/private.txt", "node_modules/private.txt", ".git/config", "install/a", "log/a", ".cache/a", ".ssh/a", ".env", ".env.local", "tls.key", "tls.pem", "a.pfx", "a.p12", "a.kdbx", "id_rsa", "id_rsa.pub", "id_ed25519.pub", "my-secret.txt", "credentials.json"];
        for path in hidden { f.write(path, "needle private"); }
        f.write(".env.example", "needle sample"); f.write(".env.sample", "needle sample"); f.write("safe.md", "needle public");
        let tree = f.tool("list_folder_tree", json!({})).unwrap();
        assert_eq!(tree["count"], 3);
        let entries = tree["entries"].as_str().unwrap();
        assert_eq!(entries.lines().count(), 3);
        for name in [".env.example", ".env.sample", "safe.md"] {
            assert!(entries.contains(&format!("F {name} (")));
        }
        let search = f.tool("search_folder_content", json!({"query":"needle"})).unwrap();
        assert_eq!(search["matchCount"], 3);
        assert!(!search["matches"].as_str().unwrap().contains("private"));
        for path in hidden {
            assert!(f.tool("read_folder_file", json!({"path":path})).is_err(), "{path}");
            assert!(f.tool("search_folder_content", json!({"query":"needle","subPath":path})).is_err(), "{path}");
            assert!(f.tool("list_folder_tree", json!({"subPath":path})).is_err(), "{path}");
        }
        let bindings = HashMap::from([("p".into(), vec![display_path(&f.0)])]);
        assert_eq!(execute("list_folder_tree", &bindings, &[], json!({"projectId":"p"}), None).unwrap(), tree);
    }

    #[test]
    fn rejects_traversal_and_link_escape() {
        let f = Fixture::new(); let outside = Fixture::new();
        outside.write("outside.txt", "private");
        f.write("safe.txt", "safe");
        for path in ["../outside.txt", "x/../safe.txt", r"x\..\safe.txt", "C:/file", "/file", "safe.txt:stream", "x/.. /file"] {
            assert!(f.tool("read_folder_file", json!({"path":path})).is_err(), "{path}");
        }
        let link = f.link_dir("escape", &outside.0);
        for (name, args) in [("read_folder_file",json!({"path":"escape/outside.txt"})),("search_folder_content",json!({"query":"private","subPath":"escape"})),("list_folder_tree",json!({"subPath":"escape"}))] {
            assert!(f.tool(name, args).is_err());
        }
        assert!(!f.tool("list_folder_tree", json!({})).unwrap().to_string().contains("escape"));
        assert_eq!(f.tool("search_folder_content", json!({"query":"private"})).unwrap()["matches"], "");
        assert!(validate_workspace_root(&display_path(&link)).is_err());
        fs::remove_dir(&link).or_else(|_| fs::remove_file(&link)).unwrap();
    }

    #[test]
    fn tree_depth_sort_preview_and_limits() {
        let f = Fixture::new();
        f.write("z.txt", "z".repeat(512)); f.write("b/inside.txt", "b"); f.write("a/deep/more/end.txt", "end"); f.write("README.md", "界".repeat(1600));
        let one = f.tool("list_folder_tree", json!({"maxDepth":1})).unwrap();
        assert_eq!(one["count"], 4);
        let rows: Vec<_> = one["entries"].as_str().unwrap().lines().collect();
        for (row, (prefix, name)) in rows.iter().zip([("D a (", "a"), ("D b (", "b"), ("F README.md (4.7KB, ", "README.md"), ("F z.txt (512B, ", "z.txt")]) {
            let modified = fs::metadata(f.0.join(name)).unwrap().modified().unwrap();
            let date = chrono::DateTime::<chrono::Utc>::from(modified).date_naive();
            assert_eq!(*row, format!("{prefix}{date})"));
        }
        assert_eq!(file_size(4301), "4.2KB");
        assert_eq!(file_size(1_153_434), "1.1MB");
        assert_eq!(one["readme"]["text"].as_str().unwrap().chars().count(), 1000);
        assert_eq!(one["readme"]["truncated"], true);
        assert_eq!(one["truncated"], true);
        assert!(f.tool("list_folder_tree", json!({"maxDepth":4})).unwrap().to_string().contains("a/deep/more/end.txt"));
        let default = f.tool("list_folder_tree", json!({})).unwrap().to_string();
        assert!(default.contains("b/inside.txt") && default.contains("a/deep"));
        assert!(!default.contains("a/deep/more"));
        assert!(f.tool("list_folder_tree", json!({"maxDepth":5})).is_err());
        for i in 0..155 { f.write(&format!("many/{i:03}.txt"), ""); }
        let many = f.tool("list_folder_tree", json!({"subPath":"many"})).unwrap();
        assert_eq!(many["path"], "many");
        assert_eq!(many["count"], 100);
        assert_eq!(many["entries"].as_str().unwrap().lines().count(), 100);
        assert_eq!(many["truncated"], true);
        assert!(many.get("readme").is_none());
        for i in 0..1501 { f.write(&format!("scan/{i:04}.key"), ""); }
        assert_eq!(f.tool("list_folder_tree", json!({"subPath":"scan"})).unwrap()["truncated"], true);
    }

    #[test]
    fn search_case_extension_binary_size_and_result_limits() {
        let f = Fixture::new();
        f.write("a.md", "  HELLO 浅羽 \n\n\thello again\t"); f.write("b.TXT", "hello");
        f.write("binary.md", b"hello\0binary"); f.write("invalid.md", [255, 254]); f.write("large.md", "hello".repeat(110000));
        let value = f.tool("search_folder_content", json!({"query":"Hello"})).unwrap();
        assert_eq!(value, json!({"scannedFiles":2,"matchCount":3,"matches":"== a.md ==\nL1: HELLO 浅羽\nL3: hello again\n== b.TXT ==\nL1: hello","truncated":false}));
        assert_eq!(f.tool("search_folder_content", json!({"query":"hello","fileExt":".tXt"})).unwrap()["matchCount"], 1);
        f.write("many.md", (0..40).map(|_| format!("hello {}\n", "界".repeat(300))).collect::<String>());
        let value = f.tool("search_folder_content", json!({"query":"hello","fileExt":"md"})).unwrap();
        assert_eq!(value["matchCount"], 25); assert_eq!(value["truncated"], true);
        let hits = value["matches"].as_str().unwrap();
        assert_eq!(hits.lines().filter(|line| *line == "== many.md ==").count(), 1);
        assert!(hits.lines().filter_map(|line| line.split_once(": ")).all(|(_, excerpt)| excerpt.chars().count() <= 180));
        assert_eq!(hits.lines().find_map(|line| line.strip_prefix("L23: ")).unwrap().chars().count(), 180);
        assert!(f.tool("search_folder_content", json!({"query":""})).is_err());
        assert!(f.tool("search_folder_content", json!({"query":"界".repeat(121)})).is_err());
        let many = Fixture::new();
        for i in 0..1201 { many.write(&format!("{i:04}.txt"), "nothing"); }
        let value = many.tool("search_folder_content", json!({"query":"absent"})).unwrap();
        assert_eq!(value["scannedFiles"], 1200); assert_eq!(value["truncated"], true);
        assert_eq!(value["matchCount"], 0); assert_eq!(value["matches"], "");
    }

    #[test]
    fn read_line_ranges_unicode_limit_and_docx() {
        let f = Fixture::new();
        f.write("text.txt", "one\r\ntwo\r\n三\r\nfour\r\n");
        let value = f.tool("read_folder_file", json!({"path":"text.txt","startLine":2,"maxLines":2})).unwrap();
        assert_eq!(value, json!({"path":"text.txt","startLine":2,"endLine":3,"totalLines":4,"hasMore":true,"content":"two\n三"}));
        let last = f.tool("read_folder_file", json!({"path":"text.txt","startLine":4})).unwrap();
        assert_eq!(last["hasMore"], false); assert_eq!(last["content"], "four");
        assert_eq!(f.tool("read_folder_file", json!({"path":"text.txt","startLine":99})).unwrap()["hasMore"], false);
        for args in [json!({"path":"text.txt","startLine":0}), json!({"path":"text.txt","maxLines":261})] { assert!(f.tool("read_folder_file", args).is_err()); }
        f.write("long.txt", "界".repeat(9000));
        let long = f.tool("read_folder_file", json!({"path":"long.txt"})).unwrap();
        assert_eq!(long["content"].as_str().unwrap().chars().count(), 6000); assert_eq!(long["hasMore"], true);
        f.write("lines.txt", "字\n".repeat(160));
        let lines = f.tool("read_folder_file", json!({"path":"lines.txt"})).unwrap();
        assert_eq!(lines["endLine"], 100); assert_eq!(lines["hasMore"], true);
        f.write("large.txt", "x\n".repeat(600000));
        assert_eq!(f.tool("read_folder_file", json!({"path":"large.txt","startLine":599999,"maxLines":2})).unwrap()["totalLines"], 600000);
        f.write("too-large.txt", vec![b'x'; 2*1024*1024+1]);
        assert!(f.tool("read_folder_file", json!({"path":"too-large.txt"})).is_err());
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all("<w:document xmlns:w=\"w\"><w:body><w:p><w:r><w:t>浅羽 DOCX</w:t></w:r></w:p></w:body></w:document>".as_bytes()).unwrap();
        f.write("note.docx", zip.finish().unwrap().into_inner());
        assert!(f.tool("read_folder_file", json!({"path":"note.docx"})).unwrap()["content"].as_str().unwrap().contains("浅羽 DOCX"));
    }

    fn large_docx(f: &Fixture) -> &str {
        use std::io::{self, Write as _};
        let name = "z-report.docx";
        let path = f.0.join(name);
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("word/document.xml", options).unwrap();
        write!(zip, r#"<w:document><w:body><w:p><w:r><w:t>{}</w:t></w:r></w:p><w:p><a:blip r:embed="rId1"/></w:p><w:p><w:r><w:t>实验曲线 &amp; 结果</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙</w:t><w:tab/><w:t>丙</w:t><w:br/><w:t>丁</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>"#, "报告".repeat(60)).unwrap();
        zip.start_file("word/_rels/document.xml.rels", options).unwrap();
        write!(zip, r#"<Relationships><Relationship Id="rId1" Target="media/image1.png"/></Relationships>"#).unwrap();
        zip.start_file("word/media/image1.png", options).unwrap();
        io::copy(&mut io::repeat(0).take(3 * 1024 * 1024), &mut zip).unwrap();
        zip.finish().unwrap();
        assert!(fs::metadata(path).unwrap().len() > 2_621_440);
        name
    }

    #[test]
    fn document_extract_large_docx_is_paginated_with_image_anchor() {
        let f = Fixture::new();
        let path = large_docx(&f);
        let page = f.tool("read_folder_file", json!({"path":path,"startLine":2,"maxLines":2})).unwrap();
        assert_eq!(page["content"], "[嵌入图片 #1 | image1.png]\n实验曲线 & 结果");
        assert_eq!(page["imageCount"], 1);
        assert_eq!(page["totalLines"], 5);
        assert_eq!(page["endLine"], 3);
        assert_eq!(page["hasMore"], true);
        let last = f.tool("read_folder_file", json!({"path":path,"startLine":4})).unwrap();
        assert_eq!(last["content"], "甲\t乙\t丙\n丁");
    }

    #[test]
    fn document_extract_search_keeps_line_numbers_and_reuses_cache_after_miss_limit() {
        let f = Fixture::new();
        let cache = Fixture::new();
        let path = large_docx(&f);
        let search = || f.tool_with_cache("search_folder_content", json!({"query":"实验曲线"}), Some(&cache.0)).unwrap();
        let expected = format!("== {path} ==\nL3: 实验曲线 & 结果");
        assert_eq!(search()["matches"], expected);
        assert_eq!(fs::read_dir(&cache.0).unwrap().count(), 1);

        for index in 0..=MAX_RICH_SEARCH_MISSES {
            f.write(&format!("a-{index:02}.docx"), b"invalid");
        }
        let cached = search();
        assert_eq!(cached["truncated"], true);
        assert_eq!(cached["matches"], expected);
    }

    #[test]
    fn document_extract_vision_rejects_unauthorized_paths_and_invalid_targets() {
        use crate::asaba_tools::document_vision;
        let f = Fixture::new();
        let path = large_docx(&f);
        let workspace = vec![display_path(&f.0)];
        let bindings = HashMap::new();
        let prepare = |args| document_vision::prepare(&bindings, &workspace, args).err().unwrap();
        assert_eq!(
            prepare(json!({"path":"../other.docx","question":"坐标轴是什么","imageIndex":1})),
            OUTSIDE
        );
        assert_eq!(
            prepare(json!({"path":path,"projectId":"unmounted","question":"坐标轴是什么","imageIndex":1})),
            "此项目尚未绑定文件夹。请在「项目与行动」中绑定本地文件夹。"
        );
        assert!(prepare(json!({"path":path,"question":"坐标轴是什么"})).contains("imageIndex"));
        assert!(prepare(json!({"path":path,"question":"坐标轴是什么","imageIndex":2})).contains("超出范围"));
        assert!(prepare(json!({"path":path,"question":"坐标轴是什么","imageIndex":1,"page":1})).contains("imageIndex"));
        f.write("old.doc", b"legacy");
        assert_eq!(f.tool("read_folder_file", json!({"path":"old.doc"})).unwrap_err(), LEGACY_DOC_ERROR);
    }
}

#[cfg(windows)]
pub(super) fn is_cloud_reparse_tag(tag: u32) -> bool {
    use windows_sys::Win32::System::SystemServices::{
        IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_MASK, IO_REPARSE_TAG_ONEDRIVE,
    };
    tag == IO_REPARSE_TAG_ONEDRIVE || tag & !IO_REPARSE_TAG_CLOUD_MASK == IO_REPARSE_TAG_CLOUD
}

#[cfg(windows)]
fn is_unsafe_folder_entry(path: &Path, metadata: &Metadata) -> bool {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::{
            FindClose, FindFirstFileW, FILE_ATTRIBUTE_REPARSE_POINT, WIN32_FIND_DATAW,
        },
    };

    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return false;
    }
    // Inspect the entry itself. Only known cloud placeholders are safe to follow.
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut data = WIN32_FIND_DATAW::default();
    // The path is NUL-terminated and the output points to a writable Win32 structure.
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if handle == INVALID_HANDLE_VALUE {
        return true;
    }
    // FindFirstFileW returned a live search handle.
    unsafe { FindClose(handle) };
    data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0
        || !is_cloud_reparse_tag(data.dwReserved0)
}

#[cfg(not(windows))]
fn is_unsafe_folder_entry(_path: &Path, metadata: &Metadata) -> bool {
    metadata.file_type().is_symlink()
}

const OUTSIDE: &str = "仅能访问项目绑定目录内的普通文件和文件夹。";

pub(super) fn relative_segments(relative: &str) -> Result<impl Iterator<Item = &str>, String> {
    if relative.starts_with('/') || relative.contains(':') || relative.chars().any(char::is_control) {
        return Err(OUTSIDE.into());
    }
    let segments = relative.split('/').filter(|part| !matches!(*part, "" | "."));
    if segments.clone().any(|part| part == ".." || excluded_folder_entry(part) || part.ends_with(['.', ' '])) {
        return Err(OUTSIDE.into());
    }
    Ok(segments)
}

pub(crate) fn folder_target(root: &Path, sub_path: &str) -> Result<(PathBuf, Metadata), String> {
    let relative = sub_path.replace('\\', "/");
    let segments = relative_segments(&relative)?;
    let mut target = root.to_owned();
    let mut metadata = fs::metadata(root).map_err(|_| "无法读取项目绑定目录。")?;
    for segment in segments {
        target.push(segment);
        metadata = fs::symlink_metadata(&target).map_err(|_| "无法定位目录内的目标。")?;
        if is_unsafe_folder_entry(&target, &metadata) {
            return Err(OUTSIDE.into());
        }
    }
    let target = target
        .canonicalize()
        .map_err(|_| "无法定位目录内的目标。")?;
    let canonical_relative = target.strip_prefix(root).map_err(|_| OUTSIDE)?;
    if canonical_relative
        .components()
        .any(|part| excluded_folder_entry(&part.as_os_str().to_string_lossy()))
    {
        return Err(OUTSIDE.into());
    }
    Ok((target, metadata))
}

fn folder_document(path: &Path, character_limit: usize) -> Result<Value, String> {
    let content = utf8_text(path, 1024 * 1024)?;
    Ok(
        json!({"text":clip(&content,character_limit),"truncated":content.chars().count()>character_limit}),
    )
}
