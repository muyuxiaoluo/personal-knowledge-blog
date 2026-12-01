use super::{
    config::{self, McpServerConfig, McpTransport, Pairs},
    protocol::{self, McpExecutionResult, McpToolDescriptor, ToolsPage, MAX_WIRE_BYTES},
};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue},
    Client, Response,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    process::Stdio as Pipe,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_STDERR: usize = 8 * 1024;

pub(super) struct Connection {
    kind: Link,
    next_id: u64,
    last_used_at: Instant,
    secrets: Pairs,
}

enum Link {
    Stdio(Stdio),
    Http(Http),
}

impl Connection {
    pub(super) async fn open(server: &McpServerConfig, client: &Client) -> Result<Self, String> {
        let credential_config = server.clone();
        let secrets =
            tauri::async_runtime::spawn_blocking(move || config::credentials(&credential_config))
                .await
                .map_err(|_| "无法准备 MCP 凭据。")??;
        let kind = match &server.transport {
            McpTransport::Stdio {
                command,
                args,
                cwd,
                env,
                ..
            } => Link::Stdio(Stdio::spawn(command, args, cwd.as_deref(), env, &secrets)?),
            McpTransport::StreamableHttp { url, headers, .. } => {
                Link::Http(Http::new(client.clone(), url.clone(), headers, &secrets)?)
            }
        };
        let mut connection = Self {
            kind,
            next_id: 1,
            last_used_at: Instant::now(),
            secrets,
        };
        let hello = connection
            .exchange(protocol::initialize(1), Some(1))
            .await?;
        let Some(version) = hello["protocolVersion"]
            .as_str()
            .filter(|version| protocol::supports_version(version))
        else {
            return Err("MCP 服务端未协商到受支持的协议版本。".into());
        };
        if let Link::Http(http) = &mut connection.kind {
            http.protocol_version = Some(version.to_owned());
        }
        connection.exchange(protocol::initialized(), None).await?;
        Ok(connection)
    }

    pub(super) fn idle(&self) -> bool {
        self.last_used_at.elapsed() >= IDLE_TIMEOUT
    }

    async fn exchange(&mut self, message: Value, id: Option<u64>) -> Result<Value, String> {
        let result = timeout(REQUEST_TIMEOUT, async {
            match &mut self.kind {
                Link::Stdio(link) => link.exchange(&message, id).await,
                Link::Http(link) => link.exchange(&message, id).await,
            }
        })
        .await;
        self.last_used_at = Instant::now();
        match result {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(error)) => Err(protocol::truncate(&self.redact(&error), MAX_STDERR)),
            Err(_) => Err("MCP 请求超过 30 秒未完成。".into()),
        }
    }

    fn redact(&self, text: &str) -> String {
        let mut redacted = text.to_owned();
        for value in self.secrets.values().filter(|value| !value.is_empty()) {
            redacted = redacted.replace(value, "[凭据已隐藏]");
        }
        redacted
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        self.exchange(
            protocol::request(self.next_id, method, params),
            Some(self.next_id),
        )
        .await
    }

    pub(super) async fn tools(&mut self) -> Result<Vec<McpToolDescriptor>, String> {
        let mut tools = Vec::new();
        let mut names = BTreeSet::new();
        let mut cursors = BTreeSet::new();
        let mut args = json!({});
        for _ in 0..16 {
            let payload = self.request("tools/list", args).await?;
            if !self.secrets.is_empty() {
                let encoded = payload.to_string();
                if self
                    .secrets
                    .values()
                    .filter(|value| !value.is_empty())
                    .any(|value| {
                        let secret = Value::String(value.clone()).to_string();
                        encoded.contains(&secret[1..secret.len() - 1])
                    })
                {
                    return Err("MCP 工具目录包含已配置的系统凭据。".into());
                }
            }
            let page: ToolsPage =
                serde_json::from_value(payload).map_err(|_| "MCP 工具目录格式无效。")?;
            for tool in page.tools {
                if tool.name.trim().is_empty()
                    || tool.name.len() > 512
                    || !tool.input_schema.is_object()
                    || !names.insert(tool.name.clone())
                {
                    return Err("MCP 工具目录包含无效或重复的工具。".into());
                }
                tools.push(tool);
                if tools.len() > 512 {
                    return Err("MCP 工具目录超过 512 个工具。".into());
                }
            }
            let Some(cursor) = page.next_cursor else {
                return Ok(tools);
            };
            if !cursors.insert(cursor.clone()) {
                return Err("MCP 工具目录分页游标重复。".into());
            }
            args = json!({"cursor":cursor});
        }
        Err("MCP 工具目录超过分页上限。".into())
    }

    pub(super) async fn call(
        &mut self,
        name: &str,
        arguments: &Value,
    ) -> Result<McpExecutionResult, String> {
        let output = self
            .request("tools/call", json!({"name": name,"arguments":arguments}))
            .await?;
        protocol::tool_result(&output, |text| self.redact(text))
    }

    pub(super) async fn close(self) {
        match self.kind {
            Link::Stdio(link) => link.close().await,
            Link::Http(link) => link.close().await,
        }
    }
}

struct Stdio {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl Stdio {
    fn spawn(
        command: &str,
        args: &[String],
        cwd: Option<&str>,
        env: &Pairs,
        secrets: &Pairs,
    ) -> Result<Self, String> {
        let mut command = Command::new(command);
        command.args(args).env_clear();
        for key in [
            "PATH",
            "SystemRoot",
            "WINDIR",
            "ComSpec",
            "PATHEXT",
            "USERPROFILE",
            "HOME",
            "APPDATA",
            "LOCALAPPDATA",
            "TMP",
            "TEMP",
            "TMPDIR",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        command
            .envs(env)
            .envs(secrets)
            .kill_on_drop(true)
            .stdin(Pipe::piped())
            .stdout(Pipe::piped())
            .stderr(Pipe::piped());
        if let Some(cwd) = cwd {
            command.current_dir(cwd);
        }
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command
            .spawn()
            .map_err(|error| format!("无法启动 MCP 进程：{error}"))?;
        let stdin = child.stdin.take().ok_or("MCP 进程缺少标准输入。")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("MCP 进程缺少标准输出。")?);
        let mut source = child.stderr.take().ok_or("MCP 进程缺少标准错误流。")?;
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let capture = stderr.clone();
        tauri::async_runtime::spawn(async move {
            let mut buffer = [0; 1024];
            while let Ok(n) = source.read(&mut buffer).await {
                if n == 0 {
                    break;
                }
                if let Ok(mut saved) = capture.lock() {
                    let length = n.min(MAX_STDERR - saved.len());
                    saved.extend_from_slice(&buffer[..length]);
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            stdout,
            stderr,
        })
    }

    fn error(&self, message: &str) -> String {
        let diagnostic = self
            .stderr
            .lock()
            .ok()
            .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_owned());
        match diagnostic {
            Some(value) if !value.is_empty() => format!("{message}\n{value}"),
            _ => message.into(),
        }
    }

    async fn exchange(&mut self, value: &Value, id: Option<u64>) -> Result<Value, String> {
        let mut wire = serde_json::to_vec(value).map_err(|_| "无法编码 MCP 请求。")?;
        wire.push(b'\n');
        if self.stdin.write_all(&wire).await.is_err() || self.stdin.flush().await.is_err() {
            return Err(self.error("无法写入 MCP 进程。"));
        }
        let Some(id) = id else { return Ok(Value::Null) };
        loop {
            let line = read_line(&mut self.stdout)
                .await
                .map_err(|message| self.error(message))?;
            let value = serde_json::from_slice(&line)
                .map_err(|_| self.error("MCP 进程返回了无效的 JSON。"))?;
            if let Some(response) = protocol::response(value, id) {
                return response;
            }
        }
    }

    async fn close(self) {
        let Self {
            mut child, stdin, ..
        } = self;
        drop(stdin);
        if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
    }
}

async fn read_line(reader: &mut BufReader<ChildStdout>) -> Result<Vec<u8>, &'static str> {
    let mut line = Vec::new();
    loop {
        let buffer = reader.fill_buf().await.map_err(|_| "无法读取 MCP 进程。")?;
        if buffer.is_empty() {
            return Err("MCP 进程已结束。");
        }
        let newline = buffer.iter().position(|byte| *byte == b'\n');
        let length = newline.map_or(buffer.len(), |end| end + 1);
        if length > MAX_WIRE_BYTES - line.len() {
            return Err("MCP 进程单行响应超过 2 MiB。");
        }
        line.extend_from_slice(&buffer[..length]);
        reader.consume(length);
        if newline.is_some() {
            return Ok(line);
        }
    }
}

struct Http {
    client: Client,
    url: String,
    headers: HeaderMap,
    session: Option<HeaderValue>,
    protocol_version: Option<String>,
}

impl Http {
    fn new(client: Client, url: String, headers: &Pairs, secrets: &Pairs) -> Result<Self, String> {
        let mut resolved = HeaderMap::new();
        for (key, value) in headers.iter().chain(secrets) {
            let header =
                HeaderName::from_bytes(key.as_bytes()).map_err(|_| "MCP 请求头名称无效。")?;
            let mut value = HeaderValue::from_str(value).map_err(|_| "MCP 请求头值无效。")?;
            value.set_sensitive(secrets.contains_key(key));
            resolved.insert(header, value);
        }
        Ok(Self {
            client,
            url,
            headers: resolved,
            session: None,
            protocol_version: None,
        })
    }

    fn request(&self, method: reqwest::Method) -> reqwest::RequestBuilder {
        let mut request = self
            .client
            .request(method, &self.url)
            .headers(self.headers.clone());
        if let Some(session) = &self.session {
            request = request.header("mcp-session-id", session.clone());
        }
        if let Some(version) = &self.protocol_version {
            request = request.header("mcp-protocol-version", version.as_str());
        }
        request
    }

    async fn exchange(&mut self, value: &Value, id: Option<u64>) -> Result<Value, String> {
        let response = self
            .request(reqwest::Method::POST)
            .header(
                reqwest::header::ACCEPT,
                "application/json, text/event-stream",
            )
            .json(value)
            .send()
            .await
            .map_err(|_| "无法连接 MCP HTTP 服务。")?;
        if !response.status().is_success() {
            return Err(format!(
                "MCP HTTP 服务返回状态 {}。",
                response.status().as_u16()
            ));
        }
        if let Some(session) = response.headers().get("mcp-session-id") {
            let mut session = session.clone();
            session.set_sensitive(true);
            self.session = Some(session);
        }
        let Some(id) = id else { return Ok(Value::Null) };
        read_http(response, id).await
    }

    async fn close(self) {
        if self.session.is_some() {
            let _ = timeout(
                Duration::from_secs(2),
                self.request(reqwest::Method::DELETE).send(),
            )
            .await;
        }
    }
}

#[derive(Default)]
struct Sse {
    line: Vec<u8>,
    frame: Vec<u8>,
}

impl Sse {
    fn push(&mut self, mut chunk: &[u8], id: u64) -> Result<Option<Result<Value, String>>, String> {
        while let Some(end) = chunk.iter().position(|byte| *byte == b'\n') {
            self.line.extend_from_slice(&chunk[..end]);
            let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
            if line.is_empty() && !self.frame.is_empty() {
                let frame = std::mem::take(&mut self.frame);
                let value = serde_json::from_slice(&frame)
                    .map_err(|_| "MCP SSE 数据帧不是有效的 JSON。")?;
                if let Some(response) = protocol::response(value, id) {
                    return Ok(Some(response));
                }
            } else if let Some(data) = line.strip_prefix(b"data:") {
                if !self.frame.is_empty() {
                    self.frame.push(b'\n');
                }
                self.frame
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
            }
            self.line.clear();
            chunk = &chunk[end + 1..];
        }
        self.line.extend_from_slice(chunk);
        Ok(None)
    }
}

async fn read_http(mut response: Response, id: u64) -> Result<Value, String> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim();
    let sse = match content_type {
        "application/json" => false,
        "text/event-stream" => true,
        _ => return Err("MCP HTTP 响应类型无效。".into()),
    };
    let mut decoded = Sse::default();
    let mut bytes = Vec::new();
    let mut size = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "无法读取 MCP HTTP 响应。")?
    {
        if chunk.len() > MAX_WIRE_BYTES - size {
            return Err("MCP HTTP 响应超过 2 MiB。".into());
        }
        size += chunk.len();
        if sse {
            if let Some(result) = decoded.push(&chunk, id)? {
                return result;
            }
        } else {
            bytes.extend_from_slice(&chunk);
        }
    }
    if !sse {
        let value = serde_json::from_slice(&bytes).map_err(|_| "MCP HTTP 响应不是有效的 JSON。")?;
        if let Some(result) = protocol::response(value, id) {
            return result;
        }
    }
    Err("MCP HTTP 响应未包含匹配的请求结果。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_urls_require_https_or_loopback_and_sse_selects_matching_id() {
        for url in [
            "https://example.test/mcp",
            "http://localhost:8080/mcp",
            "http://127.0.0.1/mcp",
        ] {
            assert!(config::validate_url(url).is_ok(), "{url}");
        }
        for url in [
            "http://example.test/mcp",
            "http://localhost.example.test/mcp",
            "http://127.1/mcp",
            "https://user@host/mcp",
            "file:///local",
        ] {
            assert!(config::validate_url(url).is_err(), "{url}");
        }
        let wire = concat!(
            ": ping\r\n\r\n",
            "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\n",
            "data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\n",
            "data: {\"jsonrpc\":\"2.0\",\"id\":2,\n",
            "data: \"result\":{\"tools\":[]}}\n\n",
        );
        let mut decoder = Sse::default();
        let result = wire
            .as_bytes()
            .chunks(7)
            .find_map(|chunk| decoder.push(chunk, 2).unwrap());
        assert_eq!(result.unwrap().unwrap(), json!({"tools":[]}));
    }
}
