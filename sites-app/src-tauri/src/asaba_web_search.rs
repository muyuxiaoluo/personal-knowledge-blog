use crate::deepseek_api::{ensure_success, map_transport_error};
use reqwest::Client;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;

const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
struct Hit {
    url: String,
    title: String,
    snippet: Option<String>,
    summary: Option<String>,
    date: Option<String>,
}

#[derive(Deserialize)]
struct Search {
    results: Vec<Hit>,
}

#[derive(Deserialize)]
struct Page {
    content: String,
}

pub(super) fn public_url(value: &str) -> Option<String> {
    parse_public_url(value).map(Into::into)
}

pub(super) fn parse_public_url(value: &str) -> Option<Url> {
    let mut url = Url::parse(value).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    match url.host()? {
        url::Host::Domain(host) => {
            let host = host.trim_end_matches('.');
            if !host.contains('.') || host.ends_with(".local") || host.ends_with(".localhost") {
                return None;
            }
        }
        _ => return None,
    }
    url.set_fragment(None);
    Some(url)
}

async fn request<T: DeserializeOwned>(
    client: &Client,
    key: &str,
    endpoint: &str,
    input: Value,
) -> Result<Option<T>, String> {
    let mut response = client
        .post(format!("https://api.deepseek.com/v1/tools/{endpoint}"))
        .bearer_auth(key)
        .json(&input)
        .send()
        .await
        .map_err(map_transport_error)?;
    let status = response.status();
    if endpoint == "fetch" && matches!(status.as_u16(), 403 | 404 | 408 | 504) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(map_transport_error)? {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return if endpoint == "fetch" {
                Ok(None)
            } else {
                Err("检索结果过长。".into())
            };
        }
        bytes.extend_from_slice(&chunk);
    }
    ensure_success(status, "联网调研", &String::from_utf8_lossy(&bytes))?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "DeepSeek 返回的网页数据无法解析。".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    pub(super) url: String,
    domain: String,
    pub(super) title: String,
    excerpt: String,
    body: Option<String>,
    date: Option<String>,
}

fn sources(results: Vec<Hit>, count: usize) -> Vec<Source> {
    let mut seen = HashSet::new();
    results
        .into_iter()
        .filter_map(|hit| {
            let url = parse_public_url(&hit.url)?;
            let host = url.domain()?;
            let domain = host.strip_prefix("www.").unwrap_or(host).to_owned();
            let url: String = url.into();
            if hit.title.trim().is_empty() || !seen.insert(url.clone()) {
                return None;
            }
            let clip = crate::companion_codex::clip;
            Some(Source {
                url,
                domain,
                title: clip(hit.title.trim(), 160),
                excerpt: clip(
                    hit.summary.or(hit.snippet).as_deref().unwrap_or("").trim(),
                    450,
                ),
                body: None,
                date: hit.date,
            })
        })
        .take(count)
        .collect()
}

pub(super) async fn search(
    client: &Client,
    key: &str,
    query: &str,
    count: usize,
) -> Result<Vec<Source>, String> {
    let mut results = search_links(client, key, query, count).await?;
    for source in results.iter_mut().take(3) {
        let page: Result<Option<Page>, String> =
            request(client, key, "fetch", json!({"url":source.url})).await;
        source.body = page
            .ok()
            .flatten()
            .filter(|page| !page.content.trim().is_empty())
            .map(|page| crate::companion_codex::clip(page.content.trim(), 950));
    }
    Ok(results)
}

pub(super) async fn search_links(
    client: &Client, key: &str, query: &str, count: usize,
) -> Result<Vec<Source>, String> {
    let search: Search = request(client, key, "search", json!({"query":query,"count":count}))
        .await?
        .ok_or("未返回搜索数据。")?;
    Ok(sources(search.results, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_deduplicated_public_results_and_retains_search_excerpt() {
        let search: Search = serde_json::from_value(json!({"results": [
            {"url":"https://WWW.Example.org/a#first","title":"来源一","snippet":"摘要"},
            {"url":"https://www.example.org/a#second","title":"重复"},
            {"url":"https://project.local./no","title":"内网地址"},
            {"url":"http://127.0.0.1/","title":"地址"},
            {"url":"https://www.example.org/b","title":"同域另一页"},
            {"url":"https://forum.example.org/c","title":"社区"}
        ]}))
        .unwrap();
        let result = sources(search.results, 8);
        assert_eq!(result.len(), 3);
        assert_eq!(result[0].url, "https://www.example.org/a");
        assert_eq!(result[0].excerpt, "摘要");
        assert!(result[0].body.is_none());
        let payload = serde_json::to_value(result).unwrap();
        assert_eq!(payload[0]["domain"], "example.org");
        assert_eq!(payload[1]["domain"], "example.org");
        assert_eq!(payload[2]["domain"], "forum.example.org");
    }
}
