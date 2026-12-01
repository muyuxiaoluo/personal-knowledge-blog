use reqwest::{Client, Method, RequestBuilder};
use sha2::{Digest, Sha256};
use url::Url;

pub(crate) const DEFAULT_API_BASE_URL: &str = "https://api.deepseek.com";

pub(crate) struct OpenAiProvider {
    base_url: String,
    deepseek: bool,
}

impl OpenAiProvider {
    pub(crate) fn parse(value: Option<&str>) -> Result<Self, String> {
        let raw = value.unwrap_or(DEFAULT_API_BASE_URL).trim();
        let invalid =
            "请输入有效的 API Base URL。请使用 HTTPS，或本机 localhost / 127.0.0.1 的 HTTP 地址。";
        let url = Url::parse(raw).map_err(|_| invalid)?;
        let host = url.host_str().ok_or(invalid)?;
        let authority = raw
            .split_once("://")
            .map(|(_, tail)| tail.split('/').next().unwrap_or(tail));
        if authority.is_none_or(|part| part.is_empty() || part.contains('@'))
            || raw.contains(['\\', '?', '#'])
            || raw.chars().any(char::is_whitespace)
            || !(url.scheme() == "https"
                || (url.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1")))
        {
            return Err(invalid.into());
        }
        let deepseek = url.scheme() == "https"
            && host == "api.deepseek.com"
            && url.port().is_none()
            && matches!(url.path().trim_end_matches('/'), "" | "/v1");
        Ok(Self {
            base_url: url.as_str().trim_end_matches('/').to_owned(),
            deepseek,
        })
    }

    pub(crate) fn is_deepseek(&self) -> bool {
        self.deepseek
    }

    pub(crate) fn base_url(&self) -> &str {
        &self.base_url
    }

    fn credential(&self) -> Result<keyring::Entry, String> {
        let account = if self.deepseek {
            "deepseek_api_key".to_owned()
        } else {
            format!(
                "openai-compatible:{:x}",
                Sha256::digest(self.base_url.as_bytes())
            )
        };
        crate::integrations::credential_entry(&account)
    }

    fn stored_key(&self) -> Result<Option<String>, String> {
        match self.credential()?.get_password() {
            Ok(key) if !key.is_empty() => Ok(Some(key)),
            Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(format!("无法读取服务商凭据：{error}")),
        }
    }

    pub(crate) fn api_key(&self) -> Result<Option<String>, String> {
        if self.deepseek {
            crate::deepseek_api::deepseek_api_key().map(Some)
        } else {
            self.stored_key()
        }
    }

    pub(crate) fn request(
        &self,
        client: &Client,
        method: Method,
        path: &str,
        key: Option<&str>,
    ) -> RequestBuilder {
        let request = client.request(method, format!("{}{}", self.base_url, path));
        match key {
            Some(key) => request.bearer_auth(key),
            None => request,
        }
    }
}

pub(crate) fn valid_model_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-:/".contains(&byte))
}

#[tauri::command]
pub(crate) async fn asaba_provider_key_status(api_base_url: String) -> Result<bool, String> {
    let provider = OpenAiProvider::parse(Some(&api_base_url))?;
    tauri::async_runtime::spawn_blocking(move || provider.stored_key().map(|key| key.is_some()))
        .await
        .map_err(|_| "无法读取服务商凭据。")?
}

#[tauri::command]
pub(crate) async fn asaba_provider_set_key(
    api_base_url: String,
    value: String,
) -> Result<(), String> {
    let provider = OpenAiProvider::parse(Some(&api_base_url))?;
    let value = value.trim().to_owned();
    if value.is_empty() || value.bytes().any(|byte| byte.is_ascii_control()) {
        return Err("请输入有效的 API Key。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        provider
            .credential()?
            .set_password(&value)
            .map_err(|error| format!("无法保存服务商凭据：{error}"))
    })
    .await
    .map_err(|_| "无法保存服务商凭据。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_validates_and_joins_the_base_without_replacing_its_path() {
        let provider = OpenAiProvider::parse(Some(" https://Example.org/custom/v1/// ")).unwrap();
        assert_eq!(provider.base_url, "https://example.org/custom/v1");
        let request = provider
            .request(&Client::new(), Method::POST, "/chat/completions", None)
            .build()
            .unwrap();
        assert_eq!(
            request.url().as_str(),
            "https://example.org/custom/v1/chat/completions"
        );
        assert!(!request.headers().contains_key("authorization"));
        assert!(OpenAiProvider::parse(None).unwrap().is_deepseek());
        assert!(OpenAiProvider::parse(Some("https://api.deepseek.com/v1/"))
            .unwrap()
            .is_deepseek());
        assert!(
            !OpenAiProvider::parse(Some("https://api.deepseek.com.example/v1"))
                .unwrap()
                .is_deepseek()
        );
        for base in ["http://localhost:11434/v1/", "http://127.0.0.1:8080"] {
            assert!(OpenAiProvider::parse(Some(base)).is_ok());
        }
        for invalid in [
            "http://example.org",
            "http://localhost.example",
            "https://key@example.org",
            "https://@example.org",
            "https://example.org/v1?token=key",
            "https://example.org/#x",
            "https:example.org",
            "https:///example.org",
            "file:///tmp/model",
            r"https://example.org\other",
            "",
        ] {
            assert!(OpenAiProvider::parse(Some(invalid)).is_err(), "{invalid}");
        }
    }

    #[test]
    fn keeps_compatible_provider_model_ids() {
        for id in ["deepseek-pro", "deepseek-v4-pro", "vendor/model:free"] {
            assert!(valid_model_id(id));
        }
        assert!(!valid_model_id("model name"));
    }
}
