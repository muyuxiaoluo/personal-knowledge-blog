use std::time::Duration;

pub(crate) const API: &str = "http://127.0.0.1:11434";

async fn when_enabled<T>(
    enabled: bool,
    connect: impl AsyncFnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if !enabled {
        return Err("本地模型尚未启用。".into());
    }
    connect().await
}

pub(crate) async fn connect(enabled: bool, timeout: Duration) -> Result<reqwest::Client, String> {
    when_enabled(enabled, async || {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .map_err(|error| format!("无法连接 Ollama：{error}"))?;
        let version = client
            .get(format!("{API}/api/version"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .ok()
            .and_then(|response| response.error_for_status().ok())
            .ok_or("请先手动启动 Ollama。原始记录已保留。")?
            .json::<serde_json::Value>()
            .await
            .map_err(|_| "本机 Ollama 服务未返回有效版本。原始记录已保留。")?;
        if !version["version"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
        {
            return Err("本机 Ollama 服务未返回有效版本。原始记录已保留。".into());
        }
        Ok(client)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disabled_local_model_does_not_probe_or_bootstrap_ollama() {
        tauri::async_runtime::block_on(async {
            let result = when_enabled(false, async || -> Result<(), String> {
                panic!("a disabled local model must never run the connection path");
            })
            .await;
            assert_eq!(result.unwrap_err(), "本地模型尚未启用。");
            assert_eq!(
                when_enabled(true, async || Ok("running service"))
                    .await
                    .unwrap(),
                "running service"
            );
        });
    }
}
