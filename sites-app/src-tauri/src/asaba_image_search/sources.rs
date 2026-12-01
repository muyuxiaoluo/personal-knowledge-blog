use super::{
    public_http::{client_builder, get_public, public_address, read_body},
    ImageSearchProvider, VisualItem,
};
use dom_query::Document;
use reqwest::{header, Client};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::Semaphore;
use url::Url;

static PAGE_FETCHES: Semaphore = Semaphore::const_new(4);
const PAGE_LIMIT: usize = 128 * 1024;
const SEARCH_LIMIT: usize = 2 * 1024 * 1024;

fn value<'a>(item: &'a Value, field: &str) -> &'a str {
    item.get(field).and_then(Value::as_str).unwrap_or_default()
}

fn relevant_to_query(query: &str, text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    let query = query.to_ascii_lowercase();
    let words = query.split(|character: char| !character.is_ascii_alphanumeric());
    let models = words.clone().filter(|term| {
        term.len() >= 4
            && term.bytes().any(|byte| byte.is_ascii_alphabetic())
            && term.bytes().any(|byte| byte.is_ascii_digit())
    });
    if models.clone().next().is_some() {
        return models.clone().all(|model| text.contains(model));
    }
    let mut keywords: Vec<_> = words
        .filter(|term| {
            term.len() >= 3
                && !matches!(
                    *term,
                    "the"
                        | "for"
                        | "with"
                        | "and"
                        | "real"
                        | "photo"
                        | "photos"
                        | "picture"
                        | "pictures"
                        | "image"
                        | "images"
                        | "reference"
                        | "view"
                )
        })
        .map(str::to_owned)
        .collect();
    let is_han = |character| matches!(character, '\u{3400}'..='\u{9fff}');
    for phrase in query.split(|character| !is_han(character)) {
        let characters: Vec<_> = phrase.chars().collect();
        keywords.extend(
            characters
                .windows(2)
                .map(|pair| pair.iter().collect::<String>())
                .filter(|term| {
                    !matches!(
                        term.as_str(),
                        "实拍" | "照片" | "图片" | "图像" | "参考" | "外观" | "真实"
                    )
                }),
        );
    }
    keywords.is_empty() || keywords.iter().any(|keyword| text.contains(keyword))
}

pub(super) fn bing_items(html: &str, query: &str) -> Vec<VisualItem> {
    Document::from(html)
        .select("a.iusc[m]")
        .nodes()
        .iter()
        .filter_map(|tile| {
            let metadata: Value = serde_json::from_str(&tile.attr("m")?).ok()?;
            let evidence = ["t", "desc", "purl", "murl"]
                .map(|field| value(&metadata, field))
                .join(" ");
            if !relevant_to_query(query, &evidence) {
                return None;
            }
            VisualItem::new(
                query,
                value(&metadata, "t"),
                value(&metadata, "murl"),
                value(&metadata, "turl"),
                value(&metadata, "purl"),
            )
        })
        .collect()
}

pub(super) async fn bing(query: &str) -> Vec<VisualItem> {
    let mut url = Url::parse("https://www.bing.com/images/search").expect("fixed Bing endpoint");
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("adlt", "strict");
    let result = tokio::time::timeout(Duration::from_secs(8), async {
        let (_, response) = get_public(url, false, "text/html", &mut 0).await?;
        read_body(response, SEARCH_LIMIT, true).await
    })
    .await;
    result
        .ok()
        .and_then(Result::ok)
        .map(|html| bing_items(&String::from_utf8_lossy(&html), query))
        .unwrap_or_default()
}

pub(super) fn enhanced_items(
    provider: ImageSearchProvider,
    result: &Value,
    query: &str,
) -> Vec<VisualItem> {
    fn tavily_item(query: &str, item: &Value, page: &str) -> Option<VisualItem> {
        let image = item.as_str().unwrap_or_else(|| value(item, "url"));
        let source = if page.is_empty() {
            value(item, "source_url")
        } else {
            page
        };
        VisualItem::new(
            query,
            value(item, "description"),
            image,
            "",
            if source.is_empty() { image } else { source },
        )
    }
    let entries = match provider {
        ImageSearchProvider::Bocha => result
            .pointer("/data/images/value")
            .or_else(|| result.pointer("/images/value")),
        ImageSearchProvider::Serper => result.get("images"),
        ImageSearchProvider::Tavily => {
            let page_images = result["results"]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|page| {
                    page["images"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(move |item| tavily_item(query, item, value(page, "url")))
                });
            let images = result["images"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|item| tavily_item(query, item, ""));
            return page_images.chain(images).collect();
        }
        ImageSearchProvider::Auto => None,
    };
    entries
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| match provider {
            ImageSearchProvider::Bocha => VisualItem::new(
                query,
                value(item, "name"),
                value(item, "contentUrl"),
                value(item, "thumbnailUrl"),
                value(item, "hostPageUrl"),
            ),
            ImageSearchProvider::Serper => VisualItem::new(
                query,
                value(item, "title"),
                value(item, "imageUrl"),
                value(item, "thumbnailUrl"),
                value(item, "link"),
            ),
            ImageSearchProvider::Auto | ImageSearchProvider::Tavily => None,
        })
        .collect()
}

pub(super) async fn enhanced(
    provider: ImageSearchProvider,
    key: &str,
    query: &str,
    count: usize,
) -> Vec<VisualItem> {
    let Ok(client) = client_builder().timeout(Duration::from_secs(6)).build() else {
        return Vec::new();
    };
    let request = match provider {
        ImageSearchProvider::Bocha => client.post("https://api.bochaai.com/v1/web-search")
            .bearer_auth(key).json(&json!({"query":query,"count":count,"summary":false})),
        ImageSearchProvider::Serper => client.post("https://google.serper.dev/images")
            .header("X-API-KEY", key).json(&json!({"q":query,"num":count})),
        ImageSearchProvider::Tavily => client.post("https://api.tavily.com/search")
            .bearer_auth(key).json(&json!({"query":query,"max_results":count,"include_images":true,"include_image_descriptions":true,"safe_search":true})),
        ImageSearchProvider::Auto => return Vec::new(),
    };
    let result = async {
        let response = request.send().await.ok()?;
        let bytes = read_body(response, SEARCH_LIMIT, false).await.ok()?;
        serde_json::from_slice::<Value>(&bytes).ok()
    }
    .await;
    result
        .map(|result| enhanced_items(provider, &result, query))
        .unwrap_or_default()
}

fn extract_og_from_html(html: &str, page: &Url) -> Option<String> {
    let html = Document::from(html);
    for key in [
        "og:image:secure_url",
        "og:image",
        "twitter:image",
        "twitter:image:src",
    ] {
        if let Some(url) = html
            .select("head meta[content]")
            .nodes()
            .iter()
            .find_map(|node| {
                let property = node.attr("property").or_else(|| node.attr("name"))?;
                if !property.eq_ignore_ascii_case(key) {
                    return None;
                }
                let url = page.join(node.attr("content")?.trim()).ok()?;
                super::image_url(url.as_str())
            })
        {
            return Some(url);
        }
    }
    None
}

pub(crate) async fn extract_og_image(page: &str) -> Option<String> {
    let page = public_address(page)?;
    let result = tokio::time::timeout(Duration::from_millis(2500), async {
        let _permit = PAGE_FETCHES.acquire().await.ok()?;
        let (page, response) = get_public(page, false, "text/html,application/xhtml+xml", &mut 0)
            .await
            .ok()?;
        if response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|mime| {
                !mime.starts_with("text/html") && !mime.starts_with("application/xhtml+xml")
            })
        {
            return None;
        }
        let bytes = read_body(response, PAGE_LIMIT, true).await.ok()?;
        extract_og_from_html(&String::from_utf8_lossy(&bytes), &page)
    })
    .await;
    result.ok().flatten()
}

pub(super) async fn page_images(pages: &[(String, String)], query: &str) -> Vec<VisualItem> {
    futures_util::future::join_all(
        pages
            .iter()
            .filter(|(url, title)| relevant_to_query(query, &format!("{title} {url}")))
            .take(6)
            .map(|(url, title)| async move {
                let image = extract_og_image(url).await?;
                VisualItem::new(query, title, &image, "", url)
            }),
    )
    .await
    .into_iter()
    .flatten()
    .collect()
}

pub(super) async fn search_pages(client: &Client, query: &str) -> Vec<(String, String)> {
    let key = tauri::async_runtime::spawn_blocking(crate::deepseek_api::deepseek_api_key)
        .await
        .ok()
        .and_then(Result::ok);
    let Some(key) = key else {
        return Vec::new();
    };
    tokio::time::timeout(
        Duration::from_secs(6),
        crate::asaba_web_search::search_links(client, &key, query, 6),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_default()
    .into_iter()
    .map(|source| (source.url, source.title))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_preferred_metadata_with_html_entities_and_relative_urls() {
        let page = Url::parse("https://news.example/article/123").unwrap();
        let html = r#"<head><meta name="twitter:image" content="/twitter.webp">
            <!-- <meta property="og:image" content="/fake.png"> -->
            <meta content="//127.0.0.1/unsafe.png" property="og:image">
            <META CONTENT='../main.png?w=480&amp;h=300' PROPERTY='og:image'></head>"#;
        assert_eq!(
            extract_og_from_html(html, &page).as_deref(),
            Some("https://news.example/main.png?w=480&h=300")
        );
        assert!(extract_og_from_html(
            r#"<meta property="og:image" content="data:image/png;base64,a">"#,
            &page
        )
        .is_none());
        assert!(
            extract_og_from_html(r#"<meta name="twitter:image" content="logo.svg">"#, &page)
                .is_none()
        );
    }

    #[test]
    fn reads_bing_tiles_and_each_optional_providers_supported_shape() {
        let html = r#"<a class='ad' m='{&quot;murl&quot;:&quot;https://img.example/ad.png&quot;}'></a>
            <a class='iusc' m='{&quot;murl&quot;:&quot;https://img.example/real.png&quot;,&quot;purl&quot;:&quot;https://source.example/post&quot;,&quot;turl&quot;:&quot;https://thumb.example/real.jpg&quot;}'></a>"#;
        assert_eq!(bing_items(html, "参考").len(), 1);
        assert!(bing_items(html, "产品 AB123 外观").is_empty());
        assert!(relevant_to_query("产品 AB123", "制造商 ab123 数据"));
        assert!(!relevant_to_query(
            "lightning strike ground photo",
            "縄跳びイラスト https://illust.example/skipping.jpg"
        ));
        assert!(relevant_to_query(
            "lightning strike ground photo",
            "Lightning over a thunderstorm"
        ));
        assert!(relevant_to_query("云地闪电实拍", "夜间云地闪电记录"));
        assert_eq!(bing_items(html, "参考")[0].domain, "source.example");
        for (provider, value) in [
            (
                ImageSearchProvider::Bocha,
                json!({"data":{"images":{"value":[
                    {"contentUrl":"https://img.example/a.png","hostPageUrl":"https://source.example/a"}
                ]}}}),
            ),
            (
                ImageSearchProvider::Serper,
                json!({"images":[{"imageUrl":"https://img.example/a.png","link":"https://source.example/a"}]}),
            ),
            (
                ImageSearchProvider::Tavily,
                json!({"images":[{"url":"https://img.example/a.png","description":"外观"}]}),
            ),
        ] {
            assert_eq!(
                enhanced_items(provider, &value, "参考")[0].image_url,
                "https://img.example/a.png"
            );
        }
        let nested = json!({"results":[{"url":"https://source.example/related","images":[{"url":"https://img.example/a.png"}]}]});
        assert_eq!(
            enhanced_items(ImageSearchProvider::Tavily, &nested, "参考")[0].source_url,
            "https://source.example/related"
        );
    }
}
