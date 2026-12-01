pub(crate) mod proxy;
mod public_http;
pub(crate) mod settings;
mod sources;

use crate::companion_codex::clip;
use public_http::public_address;
use serde::{Deserialize, Serialize};
use settings::ImageSearchProvider;
use std::collections::HashSet;
use tauri::AppHandle;

pub(super) const MAX_IMAGES: usize = 4;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VisualItem {
    title: String,
    pub(super) image_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thumbnail_url: Option<String>,
    pub(super) source_url: String,
    domain: String,
}

pub(super) fn image_url(raw: &str) -> Option<String> {
    let url = public_address(raw)?;
    let path = url.path().to_ascii_lowercase();
    (!path.ends_with(".svg") && !path.ends_with(".svgz")).then(|| url.into())
}

impl VisualItem {
    fn new(query: &str, title: &str, image: &str, thumbnail: &str, source: &str) -> Option<Self> {
        let source = public_address(source)?;
        let host = source.domain()?;
        Some(Self {
            domain: host.trim_start_matches("www.").trim_end_matches('.').into(),
            source_url: source.into(),
            image_url: image_url(image)?,
            thumbnail_url: image_url(thumbnail),
            title: clip(
                if title.trim().is_empty() {
                    query
                } else {
                    title.trim()
                },
                100,
            ),
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SearchImages {
    query: String,
    caption: Option<String>,
    count: Option<usize>,
}

impl SearchImages {
    pub(super) fn validated(self) -> Result<(String, Option<String>, usize), String> {
        let query = crate::asaba_tools::checked(self.query, 128)?;
        let caption = self
            .caption
            .map(|value| crate::asaba_tools::checked(value, 120))
            .transpose()?;
        let count = self.count.unwrap_or(MAX_IMAGES);
        if !(1..=MAX_IMAGES).contains(&count) {
            return Err("参考图数量须为 1 到 4 张。".into());
        }
        Ok((query, caption, count))
    }
}

fn unique(mut items: Vec<VisualItem>, count: usize) -> Vec<VisualItem> {
    let mut seen = HashSet::new();
    items.retain(|item| seen.insert(item.image_url.clone()));
    items.truncate(count);
    items
}

pub(super) async fn search(
    app: &AppHandle,
    client: &reqwest::Client,
    query: &str,
    count: usize,
    searched: &[(String, String)],
) -> Vec<VisualItem> {
    let app = app.clone();
    let enhanced = tauri::async_runtime::spawn_blocking(move || settings::provider_and_key(&app))
        .await
        .ok()
        .flatten();
    if let Some((provider, key)) = enhanced {
        let items = sources::enhanced(provider, &key, query, count).await;
        if !items.is_empty() {
            return unique(items, count);
        }
    }
    let mut items = unique(sources::bing(query).await, count);
    if items.len() == count {
        return items;
    }
    items.extend(sources::page_images(searched, query).await);
    let mut items = unique(items, count);
    if items.len() == count {
        return items;
    }
    let pages: Vec<_> = sources::search_pages(client, query)
        .await
        .into_iter()
        .filter(|(url, _)| !searched.iter().any(|(previous, _)| previous == url))
        .collect();
    items.extend(sources::page_images(&pages, query).await);
    unique(items, count)
}

pub(super) use sources::extract_og_image;
