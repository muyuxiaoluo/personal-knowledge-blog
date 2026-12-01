use super::public_http::{get_public, public_address, read_body};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tauri::WebviewWindow;
use tokio::sync::Semaphore;

const IMAGE_LIMIT: usize = 2 * 1024 * 1024;
const CACHE_LIMIT: usize = 24 * 1024 * 1024;
const CACHE_COUNT: usize = 64;
const ACCEPT: &str = "image/webp,image/png,image/jpeg,image/gif";
static CACHE: LazyLock<Mutex<ImageCache>> = LazyLock::new(Mutex::default);
static DOWNLOADS: Semaphore = Semaphore::const_new(4);

struct Bitmap {
    mime: &'static str,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct ImageCache {
    images: VecDeque<(String, Arc<Bitmap>)>,
    bytes: usize,
}

impl ImageCache {
    fn get(&mut self, url: &str) -> Option<Arc<Bitmap>> {
        let index = self.images.iter().position(|(key, _)| key == url)?;
        let entry = self.images.remove(index)?;
        let image = Arc::clone(&entry.1);
        self.images.push_back(entry);
        Some(image)
    }

    fn insert(&mut self, url: String, image: Arc<Bitmap>) {
        if self.get(&url).is_some() {
            return;
        }
        let size = image.bytes.len();
        while self.images.len() >= CACHE_COUNT || self.bytes + size > CACHE_LIMIT {
            let Some((_, oldest)) = self.images.pop_front() else {
                return;
            };
            self.bytes -= oldest.bytes.len();
        }
        self.images.push_back((url, image));
        self.bytes += size;
    }
}

fn bitmap_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

async fn image(url: url::Url) -> Result<Arc<Bitmap>, String> {
    let _permit = DOWNLOADS
        .acquire()
        .await
        .map_err(|_| "参考图下载不可用。")?;
    let id = url.as_str().to_owned();
    if let Some(cached) = CACHE.lock().ok().and_then(|mut cache| cache.get(&id)) {
        return Ok(cached);
    }
    let mut redirects = 0;
    let (final_url, mut response) = get_public(url, true, ACCEPT, &mut redirects).await?;
    if matches!(response.status().as_u16(), 401 | 403) {
        response = get_public(final_url, false, ACCEPT, &mut redirects)
            .await?
            .1;
    }
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|mime| {
            mime.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .eq_ignore_ascii_case("image/svg+xml")
        })
    {
        return Err("参考图只支持 JPG、PNG、WebP 和 GIF。".into());
    }
    let bytes = read_body(response, IMAGE_LIMIT, false).await?;
    let mime = bitmap_mime(&bytes).ok_or("参考图只支持 JPG、PNG、WebP 和 GIF。")?;
    let bitmap = Arc::new(Bitmap { mime, bytes });
    if let Ok(mut cache) = CACHE.lock() {
        cache.insert(id, Arc::clone(&bitmap));
    }
    Ok(bitmap)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProxiedImage {
    mime: &'static str,
    data_base64: String,
}

#[tauri::command]
pub(crate) async fn asaba_fetch_image_proxy(
    window: WebviewWindow,
    url: String,
) -> Result<ProxiedImage, String> {
    crate::asaba_agent::allow_window(window.label())?;
    let url = public_address(&url).ok_or("只支持公开的 HTTP 或 HTTPS 图片。")?;
    let bitmap = tokio::time::timeout(Duration::from_secs(6), image(url))
        .await
        .map_err(|_| "参考图下载超时。")??;
    Ok(ProxiedImage {
        mime: bitmap.mime,
        data_base64: STANDARD.encode(&bitmap.bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_only_supported_bitmap_signatures() {
        for (bytes, mime) in [
            (b"\xff\xd8\xff".as_slice(), "image/jpeg"),
            (b"\x89PNG\r\n\x1a\n", "image/png"),
            (b"RIFF\x04\x00\x00\x00WEBP", "image/webp"),
            (b"GIF87a", "image/gif"),
            (b"GIF89a", "image/gif"),
        ] {
            assert_eq!(bitmap_mime(bytes), Some(mime));
        }
        for bytes in [
            b"<svg/>".as_slice(),
            b"<!DOCTYPE html>",
            b"GIF8",
            b"RIFF----WAVE",
        ] {
            assert_eq!(bitmap_mime(bytes), None);
        }
    }

    #[test]
    fn cache_keeps_recent_entries_and_applies_both_budgets() {
        let mut cache = ImageCache::default();
        let small = Arc::new(Bitmap {
            mime: "image/png",
            bytes: vec![0; 24],
        });
        for i in 0..CACHE_COUNT {
            cache.insert(i.to_string(), small.clone());
        }
        assert!(cache.get("0").is_some());
        cache.insert("new".into(), small);
        assert!(cache.get("1").is_none());
        assert!(cache.get("0").is_some());
        let big = Arc::new(Bitmap {
            mime: "image/png",
            bytes: vec![0; IMAGE_LIMIT],
        });
        for i in 0..15 {
            cache.insert(format!("big{i}"), big.clone());
        }
        assert_eq!(cache.bytes, CACHE_LIMIT);
        assert_eq!(cache.images.len(), CACHE_LIMIT / IMAGE_LIMIT);
        assert!(cache.get("big0").is_none());
    }
}
