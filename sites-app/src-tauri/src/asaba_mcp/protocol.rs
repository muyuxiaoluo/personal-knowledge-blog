use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const VERSION: &str = "2025-03-26";
pub(super) const MAX_WIRE_BYTES: usize = 2 * 1024 * 1024;
const MAX_RESULT_BYTES: usize = 16 * 1024;

pub(super) fn supports_version(version: &str) -> bool {
    matches!(
        version,
        "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" | "2026-07-28"
    )
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct McpToolAnnotations {
    pub(super) title: Option<String>,
    pub(super) read_only_hint: Option<bool>,
    pub(super) destructive_hint: Option<bool>,
    pub(super) idempotent_hint: Option<bool>,
    pub(super) open_world_hint: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct McpToolDescriptor {
    pub(super) name: String,
    #[serde(default)]
    pub(super) description: String,
    pub(super) input_schema: Value,
    #[serde(default)]
    pub(super) annotations: McpToolAnnotations,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ToolsPage {
    pub(super) tools: Vec<McpToolDescriptor>,
    pub(super) next_cursor: Option<String>,
}

pub(super) fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
}

pub(super) fn initialize(id: u64) -> Value {
    request(
        id,
        "initialize",
        json!({
            "protocolVersion": VERSION, "clientInfo":{"name":"asaba","version":"2.0.0"}, "capabilities":{}
        }),
    )
}

pub(super) fn initialized() -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
}

pub(super) fn response(value: Value, id: u64) -> Option<Result<Value, String>> {
    if let Value::Array(batch) = value {
        return batch.into_iter().find_map(|item| response(item, id));
    }
    if value["id"].as_u64() != Some(id) || value.get("method").is_some() {
        return None;
    }
    if value["jsonrpc"] != "2.0" {
        return Some(Err("MCP 返回了无效的 JSON-RPC 版本。".into()));
    }
    if let Some(error) = value.get("error") {
        let message = error["message"].as_str().unwrap_or("未知错误");
        return Some(Err(format!("MCP 请求失败：{message}")));
    }
    Some(
        value
            .get("result")
            .cloned()
            .ok_or_else(|| "MCP 响应缺少 result。".into()),
    )
}

pub(super) fn truncate(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_owned();
    }
    const MARK: &str = "\n（输出已截断）";
    let end = value.floor_char_boundary(max_bytes.saturating_sub(MARK.len()));
    format!("{}{}", &value[..end], MARK)
}

#[derive(Clone)]
pub(crate) struct McpExecutionResult {
    pub(crate) ok: bool,
    pub(crate) summary: String,
}

impl McpExecutionResult {
    pub(super) fn failure(summary: String) -> Self {
        Self {
            ok: false,
            summary: truncate(&summary, MAX_RESULT_BYTES),
        }
    }
}

pub(super) fn tool_result(
    value: &Value,
    redact: impl FnOnce(&str) -> String,
) -> Result<McpExecutionResult, String> {
    let content = value["content"]
        .as_array()
        .ok_or("MCP 工具响应缺少 content。")?;
    let text = content
        .iter()
        .filter_map(|item| match item["type"].as_str()? {
            "text" => item["text"].as_str(),
            "resource" => item["resource"]["text"].as_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    let ok = value["isError"] != true;
    let summary = if text.is_empty() {
        if ok {
            "外部工具未返回文本。"
        } else {
            "外部工具报告执行失败。"
        }
        .to_owned()
    } else {
        truncate(&redact(&text), MAX_RESULT_BYTES)
    };
    Ok(McpExecutionResult { ok, summary })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiates_only_allowlisted_protocol_versions() {
        for version in [
            "2024-11-05",
            "2025-03-26",
            "2025-06-18",
            "2025-11-25",
            "2026-07-28",
        ] {
            assert!(supports_version(version), "{version}");
        }
        assert!(!supports_version("2026-07-29"));
        assert!(!supports_version(""));
    }

    #[test]
    fn handshake_catalog_and_tool_result_follow_protocol_and_limits() {
        let hello = initialize(1);
        assert_eq!(hello["params"]["protocolVersion"], VERSION);
        assert_eq!(hello["params"]["clientInfo"]["name"], "asaba");
        assert!(initialized().get("id").is_none());
        assert!(response(
            json!({"jsonrpc":"2.0","method":"notifications/progress"}),
            1
        )
        .is_none());
        let page: ToolsPage = serde_json::from_value(response(json!({
            "jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"list","inputSchema":{"type":"object"},
            "annotations":{"readOnlyHint":true}}],"nextCursor":"next"}
        }), 2).unwrap().unwrap()).unwrap();
        assert_eq!(page.next_cursor.as_deref(), Some("next"));
        assert_eq!(page.tools[0].annotations.read_only_hint, Some(true));
        let result = tool_result(&json!({"isError":true,"content":[
            {"type":"text","text":"说明"},{"type":"resource","resource":{"text":"字".repeat(9000)}}
        ]}), str::to_owned)
        .unwrap();
        assert!(!result.ok);
        assert!(result.summary.starts_with("说明\n字"));
        assert!(result.summary.ends_with("（输出已截断）"));
        assert!(result.summary.len() <= MAX_RESULT_BYTES);
    }
}
