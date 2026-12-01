use reqwest::{header, Client, Response};
use serde::Deserialize;
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use url::Url;

const MAX_REDIRECTS: usize = 3;
pub(super) const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const INVALID_ADDRESS: &str = "只支持公开的 HTTP 或 HTTPS 来源。";

pub(super) fn public_address(input: &str) -> Option<Url> {
    if input.len() > 2048 || input.chars().any(char::is_control) {
        return None;
    }
    let url = crate::asaba_web_search::parse_public_url(input)?;
    let host = url.domain()?.trim_end_matches('.');
    if url.port().is_some()
        || [".internal", ".test", ".invalid", ".onion", ".home.arpa"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return None;
    }
    Some(url)
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !matches!(
                (a, b, c),
                (0 | 10 | 127, _, _)
                    | (100, 64..=127, _)
                    | (169, 254, _)
                    | (172, 16..=31, _)
                    | (192, 0, 0 | 2)
                    | (192, 88, 99)
                    | (192, 168, _)
                    | (198, 18 | 19, _)
                    | (198, 51, 100)
                    | (203, 0, 113)
                    | (224..=255, _, _)
            )
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            // Global unicast only. Exclude special-purpose, documentation and transition ranges.
            (0x2000..=0x3fff).contains(&a)
                && !(a == 0x2001 && (b < 0x0200 || b == 0x0db8))
                && !matches!(a, 0x2002 | 0x3fff)
        }
    }
}

fn checked_addresses(addresses: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, String> {
    if addresses.is_empty() || addresses.iter().any(|addr| !public_ip(addr.ip())) {
        return Err(INVALID_ADDRESS.into());
    }
    Ok(addresses)
}

fn synthetic_ip(address: &SocketAddr) -> bool {
    matches!(address.ip(), IpAddr::V4(ip) if matches!(ip.octets(), [198, 18 | 19, _, _]))
}

#[derive(Deserialize)]
struct DnsResponse {
    #[serde(rename = "Status")]
    status: u16,
    #[serde(rename = "Answer", default)]
    answers: Vec<DnsAnswer>,
}

#[derive(Deserialize)]
struct DnsAnswer {
    #[serde(rename = "type")]
    record_type: u16,
    data: String,
}

async fn public_dns(client: &Client, host: &str, port: u16, record_type: u16) -> Vec<SocketAddr> {
    let answer = async {
        let response = client
            .get("https://1.1.1.1/dns-query")
            .header(header::ACCEPT, "application/dns-json")
            .query(&[
                ("name", host),
                ("type", if record_type == 1 { "A" } else { "AAAA" }),
            ])
            .send()
            .await
            .ok()?;
        let bytes = read_body(response, 16 * 1024, false).await.ok()?;
        serde_json::from_slice::<DnsResponse>(&bytes).ok()
    }
    .await;
    answer
        .into_iter()
        .filter(|result| result.status == 0)
        .flat_map(|result| result.answers)
        .filter_map(|answer| {
            if answer.record_type != record_type {
                return None;
            }
            answer
                .data
                .parse::<IpAddr>()
                .ok()
                .map(|ip| SocketAddr::new(ip, port))
        })
        .collect()
}

async fn resolve_public(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let addresses: Vec<_> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "无法解析公开来源。")?
        .collect();
    if !addresses.iter().any(synthetic_ip) {
        return checked_addresses(addresses);
    }
    // A local fake-IP DNS result is never used for a connection. Resolve the public name
    // independently via a fixed TLS endpoint, then reapply the same address policy.
    let genuine: Vec<_> = addresses
        .into_iter()
        .filter(|addr| !synthetic_ip(addr))
        .collect();
    if !genuine.is_empty() {
        return checked_addresses(genuine);
    }
    let client = client_builder()
        .timeout(Duration::from_millis(2200))
        .build()
        .map_err(|_| "无法验证公开来源。")?;
    let (mut ipv4, ipv6) = futures_util::future::join(
        public_dns(&client, host, port, 1),
        public_dns(&client, host, port, 28),
    )
    .await;
    ipv4.extend(ipv6);
    checked_addresses(ipv4)
}

fn redirect_target(current: &Url, target: &str, redirects: &mut usize) -> Result<Url, String> {
    if *redirects == MAX_REDIRECTS {
        return Err("公开来源重定向次数过多。".into());
    }
    *redirects += 1;
    current
        .join(target)
        .ok()
        .and_then(|target| public_address(target.as_str()))
        .ok_or_else(|| INVALID_ADDRESS.into())
}

pub(super) fn client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .user_agent(USER_AGENT)
}

pub(super) async fn get_public(
    mut url: Url,
    referer: bool,
    accept: &str,
    redirects: &mut usize,
) -> Result<(Url, Response), String> {
    loop {
        let host = url.domain().ok_or(INVALID_ADDRESS)?;
        let port = url.port_or_known_default().ok_or(INVALID_ADDRESS)?;
        let addrs = resolve_public(host, port).await?;
        // Use precisely the checked address set for the connection, while preserving TLS hostname.
        let client = client_builder()
            .resolve_to_addrs(host, &addrs)
            .build()
            .map_err(|_| "无法准备公开来源请求。")?;
        let mut request = client.get(url.clone()).header(header::ACCEPT, accept);
        if referer {
            request = request.header(
                header::REFERER,
                format!("{}/", url.origin().ascii_serialization()),
            );
        }
        let response = request.send().await.map_err(|_| "无法连接公开来源。")?;
        if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Ok((url, response));
        }
        let next = response
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or(INVALID_ADDRESS)?;
        url = redirect_target(&url, next, redirects)?;
    }
}

pub(super) async fn read_body(
    mut response: Response,
    limit: usize,
    prefix_only: bool,
) -> Result<Vec<u8>, String> {
    if !response.status().is_success() {
        return Err("公开来源暂不可用。".into());
    }
    if !prefix_only
        && response
            .content_length()
            .is_some_and(|len| len > limit as u64)
    {
        return Err("公开来源响应超出大小上限。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "公开来源读取中断。")? {
        let left = limit - bytes.len();
        if chunk.len() > left && !prefix_only {
            return Err("公开来源响应超出大小上限。".into());
        }
        bytes.extend_from_slice(&chunk[..left.min(chunk.len())]);
        if prefix_only && bytes.len() == limit {
            break;
        }
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_a_public_domain_and_rejects_private_dns_answers() {
        for target in [
            "http://127.1/",
            "http://10.0.0.1/",
            "http://[::1]/",
            "https://a.local./",
            "file:///disk/image.png",
            "https://user@public.example/image",
            "http://a.example:8080/",
            "data:image/png,abc",
        ] {
            assert!(public_address(target).is_none(), "{target}");
        }
        assert!(public_address("https://public.example/image").is_some());
        let global: SocketAddr = "8.8.8.8:443".parse().unwrap();
        for target in [
            "127.42.1.2:443",
            "10.0.0.1:443",
            "172.31.1.2:443",
            "192.168.1.2:443",
            "169.254.169.254:80",
            "100.64.1.2:443",
            "[::1]:443",
            "[fc00::1]:443",
            "[::ffff:127.0.0.1]:443",
            "[fe80::1]:443",
            "[2002:a00:1::]:443",
        ] {
            assert!(
                checked_addresses(vec![global, target.parse().unwrap()]).is_err(),
                "{target}"
            );
        }
        assert!(checked_addresses(vec![global, "[2606:4700::1111]:443".parse().unwrap()]).is_ok());
        assert!(checked_addresses(vec![]).is_err());
    }

    #[test]
    fn validates_every_redirect_before_the_next_connection_and_limits_the_chain() {
        let start = public_address("https://public.example/page").unwrap();
        assert!(redirect_target(&start, "//127.0.0.1/private", &mut 0).is_err());
        assert!(redirect_target(&start, "file:///private/file", &mut 0).is_err());
        let mut count = 0;
        let next = redirect_target(&start, "/first", &mut count).unwrap();
        let next = redirect_target(&next, "https://other.example/second", &mut count).unwrap();
        let next = redirect_target(&next, "third", &mut count).unwrap();
        assert_eq!(next.as_str(), "https://other.example/third");
        assert!(redirect_target(&next, "/fourth", &mut count).is_err());
    }
}
