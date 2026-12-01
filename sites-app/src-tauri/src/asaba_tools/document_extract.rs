use calamine::{DataRef, Reader as _};
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use zip::result::ZipError;
use zip::ZipArchive;

#[cfg(windows)]
mod windows_document;

pub(super) const MAX_RICH_DOC_BYTES: u64 = 50 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_XML_ENTRY_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
const CACHE_SCHEMA_VERSION: u32 = 1;
#[cfg(windows)]
const MAX_OCR_ITEMS: usize = 20;
// Leave room for Base64's 4:3 expansion and the data URL prefix.
const MAX_VISION_IMAGE_BYTES: usize = (3 * 1024 * 1024 - 32) / 4 * 3;
pub(super) const LEGACY_DOC_ERROR: &str =
    "暂不支持老式 .doc 二进制格式，请优先读取同名 PDF，或在 Word/WPS 中另存为 .docx 后重试。";
const INVALID_XML: &str = "文档 XML 损坏或编码不受支持。";
const XML_TOO_LARGE: &str = "文档中的单项 XML 超过 8 MiB。";
const IMAGE_TOO_LARGE: &str = "图片编码后超过 3 MiB，请缩小原图或选用其他图片。";
static CACHE_WRITE: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy)]
pub(super) enum RichFormat {
    Docx,
    Pdf,
    Pptx,
    Xlsx,
}

impl RichFormat {
    pub(super) fn from_extension(extension: &str) -> Option<Self> {
        match extension.to_ascii_lowercase().as_str() {
            "docx" => Some(Self::Docx),
            "pdf" => Some(Self::Pdf),
            "pptx" => Some(Self::Pptx),
            "xlsx" => Some(Self::Xlsx),
            _ => None,
        }
    }

    pub(super) fn from_path(path: &Path) -> Option<Self> {
        Self::from_extension(path.extension()?.to_str()?)
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExtractedDocument {
    #[serde(skip)]
    pub(super) text: String,
    pub(super) truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) image_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) text_chars: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) page_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ocr_pages: Option<usize>,
}

impl ExtractedDocument {
    fn push(&mut self, text: &str) {
        if self.truncated {
            return;
        }
        let available = MAX_EXTRACTED_TEXT_BYTES - self.text.len();
        if text.len() > available {
            self.text
                .push_str(&text[..text.floor_char_boundary(available)]);
            self.truncated = true;
        } else {
            self.text.push_str(text);
        }
    }
}

#[derive(Deserialize, Serialize)]
struct CacheHeader {
    modified: SystemTime,
    document: ExtractedDocument,
}

pub(super) fn extract_cached(
    path: &Path,
    cache_dir: Option<&Path>,
) -> Result<ExtractedDocument, String> {
    extract_for_search(path, cache_dir, &mut 1)?.ok_or_else(|| "无法提取文档。".into())
}

pub(super) fn extract_for_search(
    path: &Path,
    cache_dir: Option<&Path>,
    remaining: &mut usize,
) -> Result<Option<ExtractedDocument>, String> {
    let format = RichFormat::from_path(path).ok_or("不支持的富文档格式。")?;
    let (file, metadata) = open_document(path)?;
    let cached = cache_dir.and_then(|dir| {
        let modified = metadata.modified().ok()?;
        let seconds = modified.duration_since(UNIX_EPOCH).ok()?.as_secs();
        let canonical = path.canonicalize().ok()?;
        let mut hash = Sha256::new();
        hash.update(canonical.as_os_str().as_encoded_bytes());
        hash.update(format!(
            "\0{}\0{seconds}\0{CACHE_SCHEMA_VERSION}",
            metadata.len()
        ));
        Some((dir.join(format!("{:x}.txt", hash.finalize())), modified))
    });
    if let Some((entry, modified)) = &cached {
        if let Some(document) = read_cache(entry, *modified) {
            return Ok(Some(document));
        }
    }
    if *remaining == 0 {
        return Ok(None);
    }
    *remaining -= 1;
    let document = extract_from_file(file, format)?;
    if let Some((entry, modified)) = cached {
        // A file edited during extraction should be parsed again on its next read.
        if fs::metadata(path)
            .is_ok_and(|now| now.len() == metadata.len() && now.modified().ok() == Some(modified))
        {
            let _ = write_cache(&entry, modified, &document);
        }
    }
    Ok(Some(document))
}

fn read_cache(path: &Path, modified: SystemTime) -> Option<ExtractedDocument> {
    let mut reader = BufReader::new(File::open(path).ok()?);
    let mut header = String::new();
    reader.by_ref().take(4096).read_line(&mut header).ok()?;
    let CacheHeader {
        modified: cached,
        mut document,
    } = serde_json::from_str(&header).ok()?;
    if cached != modified {
        return None;
    }
    reader
        .take(MAX_EXTRACTED_TEXT_BYTES as u64 + 1)
        .read_to_string(&mut document.text)
        .ok()?;
    (document.text.len() <= MAX_EXTRACTED_TEXT_BYTES).then_some(document)
}

fn write_cache(path: &Path, modified: SystemTime, document: &ExtractedDocument) -> io::Result<()> {
    use std::io::Write;
    #[derive(Serialize)]
    struct Header<'a> {
        modified: SystemTime,
        document: &'a ExtractedDocument,
    }

    let _guard = CACHE_WRITE
        .lock()
        .map_err(|_| io::Error::other("文档缓存锁不可用。"))?;
    let dir = path.parent().expect("cache entry has a directory");
    fs::create_dir_all(dir)?;
    let temp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = File::create_new(&temp)?;
        serde_json::to_writer(&mut file, &Header { modified, document })?;
        file.write_all(b"\n")?;
        file.write_all(document.text.as_bytes())?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result?;

    let mut total = 0;
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let name = entry.file_name();
        let Some(key) = name.to_str().and_then(|name| name.strip_suffix(".txt")) else {
            continue;
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        if let Ok(info) = entry.metadata() {
            if info.is_file() {
                total += info.len();
                entries.push((
                    info.modified().unwrap_or(UNIX_EPOCH),
                    entry.path(),
                    info.len(),
                ));
            }
        }
    }
    entries.sort_unstable();
    for (_, old, size) in entries {
        if total <= MAX_CACHE_BYTES {
            break;
        }
        if fs::remove_file(old).is_ok() {
            total -= size;
        }
    }
    Ok(())
}

fn open_document(path: &Path) -> Result<(File, fs::Metadata), String> {
    let file = File::open(path).map_err(|_| "无法打开文档。")?;
    let metadata = file.metadata().map_err(|_| "无法读取文档大小。")?;
    if !metadata.is_file() || metadata.len() > MAX_RICH_DOC_BYTES {
        return Err("仅支持不超过 50 MiB 的普通富文档。".into());
    }
    Ok((file, metadata))
}

pub(super) fn extract_from_file(
    file: File,
    format: RichFormat,
) -> Result<ExtractedDocument, String> {
    let metadata = file.metadata().map_err(|_| "无法读取文档大小。")?;
    if !metadata.is_file() || metadata.len() > MAX_RICH_DOC_BYTES {
        return Err("仅支持不超过 50 MiB 的普通富文档。".into());
    }
    match format {
        RichFormat::Docx => extract_docx(file),
        RichFormat::Pdf => extract_pdf(file),
        RichFormat::Pptx => extract_pptx(file),
        RichFormat::Xlsx => extract_xlsx(file),
    }
}

fn zip_document(file: File) -> Result<ZipArchive<File>, String> {
    ZipArchive::new(file).map_err(|_| "Office 文档压缩包格式有误。".into())
}

fn read_xml(
    entry: impl Read,
    size: u64,
    mut event: impl FnMut(Event<'_>) -> Result<(), String>,
) -> Result<(), String> {
    if size > MAX_XML_ENTRY_BYTES {
        return Err(XML_TOO_LARGE.into());
    }
    let mut reader = Reader::from_reader(BufReader::new(entry.take(MAX_XML_ENTRY_BYTES + 1)));
    let mut buffer = Vec::new();
    loop {
        let next = reader.read_event_into(&mut buffer);
        if reader.buffer_position() > MAX_XML_ENTRY_BYTES {
            return Err(XML_TOO_LARGE.into());
        }
        match next.map_err(|_| INVALID_XML)? {
            Event::Eof => return Ok(()),
            Event::DocType(_) => return Err("文档 XML 含有不受支持的文档定义。".into()),
            next => event(next)?,
        }
        buffer.clear();
    }
}

fn append_xml_text(document: &mut ExtractedDocument, text_chars: &mut usize, text: &str) {
    *text_chars += text.chars().filter(|c| !c.is_whitespace()).count();
    document.push(text);
}

fn reference_text(reference: &quick_xml::events::BytesRef<'_>) -> Result<String, String> {
    if let Some(character) = reference.resolve_char_ref().map_err(|_| INVALID_XML)? {
        return Ok(character.to_string());
    }
    let name = reference.decode().map_err(|_| INVALID_XML)?;
    quick_xml::escape::resolve_predefined_entity(&name)
        .map(str::to_owned)
        .ok_or_else(|| INVALID_XML.into())
}

fn attribute(tag: &BytesStart<'_>, name: &[u8]) -> Result<Option<String>, String> {
    tag.try_get_attribute(name)
        .map_err(|_| INVALID_XML)?
        .map(|value| {
            value
                .decode_and_unescape_value(tag.decoder())
                .map(|value| value.into_owned())
                .map_err(|_| INVALID_XML.into())
        })
        .transpose()
}

fn docx_relationships(archive: &mut ZipArchive<File>) -> Result<HashMap<String, String>, String> {
    let entry = match archive.by_name("word/_rels/document.xml.rels") {
        Ok(entry) => entry,
        Err(ZipError::FileNotFound) => return Ok(HashMap::new()),
        Err(_) => return Err("无法读取 DOCX 图片关系。".into()),
    };
    let mut images = HashMap::new();
    let size = entry.size();
    read_xml(entry, size, |event| {
        let tag = match event {
            Event::Start(tag) | Event::Empty(tag)
                if tag.local_name().as_ref() == b"Relationship" =>
            {
                tag
            }
            _ => return Ok(()),
        };
        if attribute(&tag, b"TargetMode")?.is_some_and(|mode| mode.eq_ignore_ascii_case("external"))
        {
            return Ok(());
        }
        if let (Some(id), Some(target)) = (attribute(&tag, b"Id")?, attribute(&tag, b"Target")?) {
            let relative = target.strip_prefix("/word/").unwrap_or(&target);
            if relative.starts_with("media/")
                && !relative.contains(['\\', ':', '?', '#'])
                && !relative.chars().any(char::is_control)
                && relative
                    .split('/')
                    .all(|part| !matches!(part, "" | "." | ".."))
            {
                images.insert(id, format!("word/{relative}"));
            }
        }
        Ok(())
    })?;
    Ok(images)
}

struct DocxImage<'a> {
    entry: &'a str,
    anchor_end: usize,
}

fn docx_body<'a>(
    archive: &mut ZipArchive<File>,
    relationships: &'a HashMap<String, String>,
) -> Result<(ExtractedDocument, Vec<DocxImage<'a>>), String> {
    let entry = archive
        .by_name("word/document.xml")
        .map_err(|_| "DOCX 缺少正文。")?;
    let size = entry.size();
    let mut document = ExtractedDocument::default();
    let mut images = Vec::new();
    let mut in_text = false;
    let mut text_chars = 0;
    let mut previous_anchor = false;
    read_xml(entry, size, |event| {
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let reference = match tag.name().as_ref() {
                    b"w:t" => {
                        in_text = matches!(event, Event::Start(_));
                        None
                    }
                    b"w:tab" => {
                        document.push("\t");
                        previous_anchor = false;
                        None
                    }
                    b"w:br" => {
                        document.push("\n");
                        previous_anchor = false;
                        None
                    }
                    b"a:blip" => attribute(tag, b"r:embed")?,
                    b"v:imagedata" => attribute(tag, b"r:id")?,
                    _ => None,
                };
                if let Some(entry) = reference.as_ref().and_then(|id| relationships.get(id)) {
                    if !document.text.is_empty() && !document.text.ends_with('\n') {
                        document.push("\n");
                    }
                    let name = entry.rsplit('/').next().unwrap_or(entry);
                    document.push(&format!("[嵌入图片 #{} | {name}]", images.len() + 1));
                    images.push(DocxImage {
                        entry,
                        anchor_end: document.text.len(),
                    });
                    document.push("\n");
                    previous_anchor = true;
                }
            }
            Event::End(tag) => match tag.name().as_ref() {
                b"w:t" => in_text = false,
                b"w:p" => {
                    if !previous_anchor {
                        document.push("\n");
                    }
                    previous_anchor = false;
                }
                b"w:tc" if !document.truncated => {
                    let ends_in_anchor = images
                        .last()
                        .is_some_and(|image| image.anchor_end + 1 == document.text.len());
                    if document.text.ends_with('\n') && !ends_in_anchor {
                        document.text.pop();
                    }
                    document.push("\t");
                }
                b"w:tr" if !document.truncated => {
                    if document.text.ends_with('\t') {
                        document.text.pop();
                    }
                    document.push("\n");
                }
                _ => {}
            },
            Event::Text(text) if in_text => {
                append_xml_text(
                    &mut document,
                    &mut text_chars,
                    &text.xml_content().map_err(|_| INVALID_XML)?,
                );
                previous_anchor = false;
            }
            Event::CData(text) if in_text => {
                append_xml_text(
                    &mut document,
                    &mut text_chars,
                    &text.decode().map_err(|_| INVALID_XML)?,
                );
                previous_anchor = false;
            }
            Event::GeneralRef(reference) if in_text => {
                append_xml_text(&mut document, &mut text_chars, &reference_text(&reference)?);
                previous_anchor = false;
            }
            _ => {}
        }
        Ok(())
    })?;
    document.image_count = Some(images.len());
    document.text_chars = Some(text_chars);
    Ok((document, images))
}

fn extract_docx(file: File) -> Result<ExtractedDocument, String> {
    let mut archive = zip_document(file)?;
    let relationships = docx_relationships(&mut archive)?;
    let (document, _images) = docx_body(&mut archive, &relationships)?;
    #[cfg(windows)]
    let document = if document.text_chars.unwrap_or_default() < 100 && !_images.is_empty() {
        windows_document::ocr_docx(document, &mut archive, &_images)
    } else {
        document
    };
    Ok(document)
}

fn extract_pptx(file: File) -> Result<ExtractedDocument, String> {
    let mut archive = zip_document(file)?;
    let mut slides: Vec<_> = archive
        .file_names()
        .filter_map(|name| {
            let number = name
                .strip_prefix("ppt/slides/slide")?
                .strip_suffix(".xml")?
                .parse::<usize>()
                .ok()?;
            Some((number, name.to_owned()))
        })
        .collect();
    slides.sort_unstable();
    if slides.is_empty() {
        return Err("PPTX 缺少幻灯片。".into());
    }
    let mut document = ExtractedDocument {
        page_count: Some(slides.len()),
        ..Default::default()
    };
    for (number, name) in slides {
        let entry = archive
            .by_name(&name)
            .map_err(|_| "无法读取 PPTX 幻灯片。")?;
        let size = entry.size();
        let mut in_text = false;
        document.push(&format!("--- 幻灯片 {number} ---\n"));
        read_xml(entry, size, |event| {
            match event {
                Event::Start(tag) if tag.name().as_ref() == b"a:t" => in_text = true,
                Event::End(tag) if tag.name().as_ref() == b"a:t" => in_text = false,
                Event::End(tag) if tag.name().as_ref() == b"a:p" => document.push("\n"),
                Event::Text(text) if in_text => {
                    document.push(&text.xml_content().map_err(|_| INVALID_XML)?)
                }
                Event::CData(text) if in_text => {
                    document.push(&text.decode().map_err(|_| INVALID_XML)?)
                }
                Event::GeneralRef(reference) if in_text => {
                    document.push(&reference_text(&reference)?)
                }
                _ => {}
            }
            Ok(())
        })?;
        if !document.text.ends_with('\n') {
            document.push("\n");
        }
        if document.truncated {
            break;
        }
    }
    Ok(document)
}

fn extract_xlsx(file: File) -> Result<ExtractedDocument, String> {
    let mut archive = zip_document(file)?;
    // Calamine owns its ZIP reader. Validate the XML entry bounds before handing it the file.
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| "无法读取 XLSX 压缩包。")?;
        if entry.name().ends_with(".xml") || entry.name().ends_with(".rels") {
            if entry.size() > MAX_XML_ENTRY_BYTES
                || io::copy(&mut entry.take(MAX_XML_ENTRY_BYTES + 1), &mut io::sink())
                    .map_err(|_| "无法读取 XLSX 工作簿。")?
                    > MAX_XML_ENTRY_BYTES
            {
                return Err(XML_TOO_LARGE.into());
            }
        }
    }
    let mut file = archive.into_inner();
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "无法打开 XLSX 工作簿。")?;
    let mut workbook: calamine::Xlsx<_> =
        calamine::open_workbook_from_rs(file).map_err(|_| "无法打开 XLSX 工作簿。")?;
    let mut document = ExtractedDocument::default();
    for sheet in workbook.sheet_names() {
        document.push(&format!("--- 工作表: {sheet} ---\n"));
        let mut cells = workbook
            .worksheet_cells_reader(&sheet)
            .map_err(|_| "无法读取 XLSX 工作表。")?;
        let mut row = 0;
        let mut next_col = 0;
        while let Some(cell) = cells.next_cell().map_err(|_| "无法读取 XLSX 单元格。")? {
            let (cell_row, col) = cell.get_position();
            while row < cell_row && !document.truncated {
                document.push("\n");
                row += 1;
                next_col = 0;
            }
            if col > 16_383 {
                return Err("XLSX 单元格列号无效。".into());
            }
            let tabs = col.saturating_sub(next_col) + u32::from(next_col != 0);
            document.push(&"\t".repeat(tabs as usize));
            match cell.get_value() {
                DataRef::SharedString(value) => document.push(value),
                DataRef::String(value) => document.push(value),
                value => document.push(&calamine::Data::from(value.clone()).to_string()),
            }
            next_col = col + 1;
            if document.truncated {
                break;
            }
        }
        if next_col != 0 {
            document.push("\n");
        }
        if document.truncated {
            break;
        }
    }
    Ok(document)
}

fn pdf_bytes(file: File) -> Result<Vec<u8>, String> {
    read_limited(file, MAX_RICH_DOC_BYTES as usize, "PDF 超过 50 MiB。")
}

fn extract_pdf(file: File) -> Result<ExtractedDocument, String> {
    let bytes = pdf_bytes(file)?;
    let pdf = std::panic::catch_unwind(|| {
        let mut pdf = pdf_extract::Document::load_mem(&bytes).ok()?;
        if pdf.is_encrypted() {
            pdf.decrypt("").ok()?;
        }
        Some(pdf)
    })
    .ok()
    .flatten();
    let count = pdf.as_ref().map_or(0, |pdf| pdf.page_iter().count());
    let read_page = |number| pdf_page_text(pdf.as_ref(), number);
    #[cfg(windows)]
    return windows_document::extract_pdf(&bytes, count, read_page);
    #[cfg(not(windows))]
    if count == 0 {
        Err("无法提取 PDF 正文。".into())
    } else {
        Ok(format_pdf(count, read_page, |_| None))
    }
}

struct PageText<'a>(&'a mut ExtractedDocument);

impl pdf_extract::ConvertToFmt for PageText<'_> {
    type Writer = Self;

    fn convert(self) -> Self {
        self
    }
}

impl std::fmt::Write for PageText<'_> {
    fn write_str(&mut self, text: &str) -> std::fmt::Result {
        self.0.push(text);
        if self.0.truncated {
            Err(std::fmt::Error)
        } else {
            Ok(())
        }
    }
}

fn pdf_page_text(pdf: Option<&pdf_extract::Document>, page: usize) -> ExtractedDocument {
    // The PDF is read-only and the page output is local to this attempt.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut output = ExtractedDocument::default();
        if let Some(pdf) = pdf {
            let mut writer = pdf_extract::PlainTextOutput::new(PageText(&mut output));
            let result = pdf_extract::output_doc_page(pdf, &mut writer, page as u32);
            if result.is_err() && !output.truncated {
                output.text.clear();
            }
        }
        output
    }))
    .unwrap_or_default()
}

fn format_pdf(
    total: usize,
    mut read_page: impl FnMut(usize) -> ExtractedDocument,
    mut ocr: impl FnMut(usize) -> Option<Result<String, ()>>,
) -> ExtractedDocument {
    let mut document = ExtractedDocument {
        page_count: Some(total),
        ocr_pages: Some(0),
        ..Default::default()
    };
    let mut ocr_pages = 0;
    for page in 1..=total {
        document.push(&format!("--- 第 {page} 页 / 共 {total} 页 ---\n"));
        if document.truncated {
            break;
        }
        let output = read_page(page);
        let needs_ocr = pdf_needs_ocr(&output.text);
        let recognized = if needs_ocr {
            ocr(page).and_then(|result| {
                ocr_pages += 1;
                result.ok()
            })
        } else {
            None
        };
        let recognized = recognized
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty());
        if needs_ocr && recognized.is_none() {
            document.push(&format!(
                "本页疑似扫描件，可使用 inspect_document_image(page={page}) 查看\n"
            ));
        }
        let content = recognized.unwrap_or_else(|| output.text.trim());
        if !content.is_empty() {
            document.push(content);
            document.push("\n");
        }
        document.truncated |= output.truncated && recognized.is_none();
        if document.truncated {
            break;
        }
    }
    document.ocr_pages = Some(ocr_pages);
    document
}

fn pdf_needs_ocr(text: &str) -> bool {
    let mut effective = 0;
    let mut replacements = 0;
    let mut total = 0;
    for c in text.chars().filter(|c| !c.is_whitespace()) {
        total += 1;
        effective += usize::from(c.is_alphanumeric());
        replacements += usize::from(c == '\u{fffd}');
    }
    effective < 20 || replacements * 100 > total * 15
}

fn read_limited(reader: impl Read, limit: usize, too_large: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取文档内容。")?;
    if bytes.len() > limit {
        return Err(too_large.into());
    }
    Ok(bytes)
}

pub(super) struct ExtractedImage {
    pub(super) bytes: Vec<u8>,
    pub(super) mime: &'static str,
    pub(super) target: String,
}

pub(super) fn extract_document_image(
    path: &Path,
    image_index: Option<usize>,
    page: Option<usize>,
) -> Result<ExtractedImage, String> {
    match RichFormat::from_path(path) {
        Some(RichFormat::Docx) => {
            let index = image_index
                .filter(|&index| index > 0 && page.is_none())
                .ok_or("查看 DOCX 时请提供从 1 开始的 imageIndex。")?;
            let mut archive = zip_document(open_document(path)?.0)?;
            let relationships = docx_relationships(&mut archive)?;
            let (_, images) = docx_body(&mut archive, &relationships)?;
            let entry = images
                .get(index - 1)
                .ok_or_else(|| {
                    format!(
                        "图片编号 #{index} 超出范围，共 {} 张嵌入图片。",
                        images.len()
                    )
                })?
                .entry;
            let mime =
                match Path::new(entry)
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(str::to_ascii_lowercase)
                    .as_deref()
                {
                    Some("png") => "image/png",
                    Some("jpg" | "jpeg") => "image/jpeg",
                    Some("webp") => "image/webp",
                    _ => return Err(
                        "该嵌入图片格式不受支持。请使用 PNG、JPG 或 WebP，EMF 和 WMF 需先转换。"
                            .into(),
                    ),
                };
            let image = archive
                .by_name(entry)
                .map_err(|_| "找不到 DOCX 中的嵌入图片。")?;
            let bytes = read_limited(image, MAX_VISION_IMAGE_BYTES, IMAGE_TOO_LARGE)?;
            if !crate::attachments::image_has_mime(&bytes, mime) {
                return Err("嵌入图片损坏、尺寸过大或格式与文件名不符。".into());
            }
            Ok(ExtractedImage {
                bytes,
                mime,
                target: format!("image#{index}"),
            })
        }
        Some(RichFormat::Pdf) => {
            let page = page
                .filter(|&page| page > 0 && image_index.is_none())
                .ok_or("查看 PDF 时请提供从 1 开始的 page。")?;
            #[cfg(windows)]
            {
                let bytes =
                    windows_document::render_pdf(&pdf_bytes(open_document(path)?.0)?, page)?;
                Ok(ExtractedImage {
                    bytes,
                    mime: "image/png",
                    target: format!("page#{page}"),
                })
            }
            #[cfg(not(windows))]
            Err(format!("PDF 第 {page} 页的渲染仅在 Windows 上可用。"))
        }
        _ if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("doc")) =>
        {
            Err(LEGACY_DOC_ERROR.into())
        }
        _ => Err("查看文档图片支持 DOCX 或 PDF。".into()),
    }
}
