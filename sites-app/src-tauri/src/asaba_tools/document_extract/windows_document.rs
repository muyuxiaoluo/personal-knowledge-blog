use super::{
    format_pdf, read_limited, DocxImage, ExtractedDocument, IMAGE_TOO_LARGE, MAX_OCR_ITEMS,
    MAX_RICH_DOC_BYTES, MAX_VISION_IMAGE_BYTES,
};
use std::fs::File;
use windows::{
    core::Result as WinResult,
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, BitmapTransform,
        ColorManagementMode, ExifOrientationMode,
    },
    Media::Ocr::OcrEngine,
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};
use zip::ZipArchive;

struct Apartment;

impl Apartment {
    fn enter() -> WinResult<Self> {
        // These operations run on a blocking worker. A successful RoInitialize
        // call, including S_FALSE, must be balanced on the same thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn stream_from_bytes(bytes: &[u8]) -> WinResult<InMemoryRandomAccessStream> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.get()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    Ok(stream)
}

fn load_pdf(bytes: &[u8]) -> WinResult<PdfDocument> {
    PdfDocument::LoadFromStreamAsync(&stream_from_bytes(bytes)?)?.get()
}

fn pdf_page_stream(pdf: &PdfDocument, number: usize) -> WinResult<InMemoryRandomAccessStream> {
    let page = pdf.GetPage((number - 1) as u32)?;
    let size = page.Size()?;
    let ratio = (size.Height / size.Width).clamp(1.0 / 2600.0, 2600.0);
    let width = 1440u32.min((2600.0 / ratio).round() as u32).max(1);
    let height = (width as f32 * ratio).round().clamp(1.0, 2600.0) as u32;
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth(width)?;
    options.SetDestinationHeight(height)?;
    options.SetBitmapEncoderId(BitmapEncoder::PngEncoderId()?)?;
    let stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)?
        .get()?;
    stream.Seek(0)?;
    Ok(stream)
}

fn recognize(engine: &OcrEngine, stream: &InMemoryRandomAccessStream) -> WinResult<String> {
    let decoder = BitmapDecoder::CreateAsync(stream)?.get()?;
    let width = decoder.PixelWidth()?;
    let height = decoder.PixelHeight()?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 40_000_000 {
        return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
            0x80070057u32 as i32,
        )));
    }
    let max_dimension = OcrEngine::MaxImageDimension()?.min(2600);
    let transform = BitmapTransform::new()?;
    let longest = width.max(height);
    if longest > max_dimension {
        let scale = |dimension| {
            (u64::from(dimension) * u64::from(max_dimension) / u64::from(longest)).max(1) as u32
        };
        transform.SetScaledWidth(scale(width))?;
        transform.SetScaledHeight(scale(height))?;
    }
    let bitmap = decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?
        .get()?;
    let result = engine.RecognizeAsync(&bitmap)?.get()?;
    let mut lines = Vec::new();
    for line in result.Lines()? {
        lines.push(line.Text()?.to_string_lossy());
    }
    Ok(lines.join("\n"))
}

pub(super) fn ocr_docx(
    mut document: ExtractedDocument,
    archive: &mut ZipArchive<File>,
    images: &[DocxImage<'_>],
) -> ExtractedDocument {
    let original = std::mem::take(&mut document.text);
    let truncated = std::mem::take(&mut document.truncated);
    let mut offset = 0;
    if let Ok(_apartment) = Apartment::enter() {
        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            for (index, image) in images.iter().take(MAX_OCR_ITEMS).enumerate() {
                let text = archive.by_name(image.entry).ok().and_then(|entry| {
                    let bytes =
                        read_limited(entry, MAX_RICH_DOC_BYTES as usize, "嵌入图片过大。").ok()?;
                    recognize(&engine, &stream_from_bytes(&bytes).ok()?).ok()
                });
                if let Some(text) = text
                    .as_deref()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                {
                    document.push(&original[offset..image.anchor_end]);
                    document.push(&format!("\n[图片 #{} OCR]\n{text}", index + 1));
                    offset = image.anchor_end;
                }
            }
        }
    }
    document.push(&original[offset..]);
    if images.len() > MAX_OCR_ITEMS {
        document.push("\n其余嵌入图片可用 inspect_document_image 按编号查看。\n");
    }
    document.truncated |= truncated;
    document
}

pub(super) fn extract_pdf(
    bytes: &[u8],
    count: usize,
    read_page: impl FnMut(usize) -> ExtractedDocument,
) -> Result<ExtractedDocument, String> {
    let open = || -> WinResult<_> {
        let apartment = Apartment::enter()?;
        let pdf = load_pdf(bytes)?;
        Ok((pdf, apartment))
    };
    let mut rendering = None;
    let mut engine = None;
    let count = if count == 0 {
        let (pdf, _) = rendering
            .get_or_insert_with(open)
            .as_ref()
            .map_err(|_| "无法打开 PDF 或提取正文。")?;
        pdf.PageCount().map_err(|_| "无法读取 PDF 页数。")? as usize
    } else {
        count
    };
    Ok(format_pdf(count, read_page, |number| {
        if number > MAX_OCR_ITEMS {
            return None;
        }
        let (pdf, _) = rendering.get_or_insert_with(open).as_ref().ok()?;
        let engine = engine
            .get_or_insert_with(OcrEngine::TryCreateFromUserProfileLanguages)
            .as_ref()
            .ok()?;
        let stream = pdf_page_stream(pdf, number).ok()?;
        Some(recognize(engine, &stream).map_err(|_| ()))
    }))
}

pub(super) fn render_pdf(bytes: &[u8], number: usize) -> Result<Vec<u8>, String> {
    let _apartment = Apartment::enter().map_err(|_| "无法初始化 Windows 文档渲染。")?;
    let pdf = load_pdf(bytes).map_err(|_| "无法打开 PDF。")?;
    let total = pdf.PageCount().map_err(|_| "无法读取 PDF 页数。")?;
    if number > total as usize {
        return Err(format!("PDF 页码 {number} 超出范围，共 {total} 页。"));
    }
    let stream = pdf_page_stream(&pdf, number).map_err(|_| "无法渲染指定 PDF 页。")?;
    let size = stream.Size().map_err(|_| "无法读取 PDF 页图片。")?;
    if size > MAX_VISION_IMAGE_BYTES as u64 {
        return Err(IMAGE_TOO_LARGE.into());
    }
    let read = || -> WinResult<Vec<u8>> {
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        let loaded = reader.LoadAsync(size as u32)?.get()?;
        let mut bytes = vec![0; loaded as usize];
        reader.ReadBytes(&mut bytes)?;
        Ok(bytes)
    };
    read().map_err(|_| "无法读取 PDF 页图片。".into())
}
