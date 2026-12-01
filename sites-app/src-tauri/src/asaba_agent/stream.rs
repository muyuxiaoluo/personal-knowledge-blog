use super::usage::TokenUsage;
use super::{MAX_STREAM_CONTENT_BYTES, MAX_STREAM_WIRE_BYTES, MAX_TOOL_CALLS};
use crate::{asaba_profile::MAX_PROFILE_BYTES, asaba_tools::PROFILE_UPDATE_TOOL};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub(super) struct ToolCall {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) arguments: String,
}

pub(super) struct Completion {
    pub(super) content: String,
    pub(super) reasoning: String,
    pub(super) calls: Vec<ToolCall>,
    pub(super) usage: Option<TokenUsage>,
}

#[derive(Default)]
pub(super) struct StreamDecoder {
    bytes: Vec<u8>,
    event: Vec<u8>,
    wire_bytes: usize,
    content_bytes: usize,
    text: String,
    reasoning: String,
    calls: BTreeMap<usize, ToolCall>,
    finish_reason: Option<String>,
    usage: Option<TokenUsage>,
    pub(super) done: bool,
}

impl StreamDecoder {
    pub(super) fn push(
        &mut self,
        bytes: &[u8],
        publish: &mut impl FnMut(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let accepted = bytes.len().min(MAX_STREAM_WIRE_BYTES - self.wire_bytes);
        self.wire_bytes += accepted;
        let mut search_from = self.bytes.len();
        self.bytes.extend_from_slice(&bytes[..accepted]);
        let mut consumed = 0;
        while let Some(length) = self.bytes[search_from..]
            .iter()
            .position(|byte| *byte == b'\n')
        {
            let end = search_from + length;
            let line = &self.bytes[consumed..end];
            consumed = end + 1;
            search_from = consumed;
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.is_empty() {
                self.dispatch_event(publish)?;
                if self.done {
                    break;
                }
            } else {
                Self::append_data_line(&mut self.event, line);
            }
        }
        self.bytes.drain(..consumed);
        if accepted < bytes.len() {
            return Err("DeepSeek 流式响应原始数据超过 16 MiB。".into());
        }
        Ok(())
    }

    pub(super) fn flush(
        &mut self,
        publish: &mut impl FnMut(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let remaining = std::mem::take(&mut self.bytes);
        let line = remaining.strip_suffix(b"\r").unwrap_or(&remaining);
        Self::append_data_line(&mut self.event, line);
        self.dispatch_event(publish)
    }

    fn append_data_line(event: &mut Vec<u8>, line: &[u8]) {
        if let Some(data) = line.strip_prefix(b"data:") {
            if !event.is_empty() {
                event.push(b'\n');
            }
            event.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
        }
    }

    fn dispatch_event(
        &mut self,
        publish: &mut impl FnMut(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        if self.event.is_empty() {
            return Ok(());
        }
        let event = std::mem::take(&mut self.event);
        self.event(&event, publish)
    }

    fn count_content(&mut self, bytes: usize) -> Result<(), String> {
        if self.content_bytes + bytes > MAX_STREAM_CONTENT_BYTES {
            return Err("DeepSeek 流式响应解码内容超过 2 MiB。".into());
        }
        self.content_bytes += bytes;
        Ok(())
    }

    fn event(
        &mut self,
        data: &[u8],
        publish: &mut impl FnMut(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        if data == b"[DONE]" {
            self.done = true;
            return Ok(());
        }
        let frame: Value =
            serde_json::from_slice(data).map_err(|_| "DeepSeek 返回无效流式数据。")?;
        if frame.get("error").is_some() {
            return Err("DeepSeek 中断了流式响应。".into());
        }
        if let Some(usage) = TokenUsage::from_frame(&frame["usage"]) {
            self.usage = Some(usage);
        }
        let Some(choice) = frame["choices"].get(0) else {
            return Ok(());
        };
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finish_reason = Some(reason.into());
        }
        let delta = &choice["delta"];
        if let Some(content) = delta["content"].as_str().filter(|value| !value.is_empty()) {
            self.count_content(content.len())?;
            publish(content)?;
            self.text.push_str(content);
        }
        if let Some(reasoning) = delta["reasoning_content"].as_str() {
            self.count_content(reasoning.len())?;
            self.reasoning.push_str(reasoning);
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            let index = call["index"]
                .as_u64()
                .filter(|index| *index < MAX_TOOL_CALLS as u64)
                .ok_or("DeepSeek 工具调用索引无效。")?;
            if call["type"].as_str().is_some_and(|kind| kind != "function") {
                return Err("DeepSeek 返回了不支持的工具类型。".into());
            }
            let args = call["function"]["arguments"].as_str().unwrap_or_default();
            self.count_content(args.len())?;
            let entry = self.calls.entry(index as usize).or_default();
            if let Some(id) = call["id"].as_str() {
                entry.id.push_str(id);
            }
            if let Some(name) = call["function"]["name"].as_str() {
                entry.name.push_str(name);
            }
            entry.arguments.push_str(args);
        }
        Ok(())
    }

    pub(super) fn finish(self) -> Result<Completion, String> {
        match self.finish_reason.as_deref() {
            Some("stop") if self.calls.is_empty() => {}
            Some("tool_calls") if !self.calls.is_empty() => {}
            Some("length") => return Err("DeepSeek 回复达到长度限制。".into()),
            Some("content_filter") => return Err("DeepSeek 未返回可展示的回复。".into()),
            _ => return Err("DeepSeek 未完整结束本轮回复。".into()),
        }
        let mut ids = HashSet::new();
        for call in self.calls.values() {
            // JSON escapes can take six bytes per byte of profile text.
            let argument_limit = if call.name == PROFILE_UPDATE_TOOL {
                (MAX_PROFILE_BYTES as usize) * 6 + 4 * 1024
            } else {
                16 * 1024
            };
            if call.id.is_empty()
                || call.name.is_empty()
                || !ids.insert(&call.id)
                || call.arguments.len() > argument_limit
            {
                return Err("DeepSeek 返回了不完整的工具调用。".into());
            }
        }
        Ok(Completion {
            content: self.text,
            reasoning: self.reasoning,
            calls: self.calls.into_values().collect(),
            usage: self.usage,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sse_accepts_trailing_usage_with_empty_choices() {
        for (cache_fields, cached) in [
            (
                json!({"prompt_cache_hit_tokens": 60, "prompt_tokens_details":{"cached_tokens":50}}),
                Some(60),
            ),
            (
                json!({"prompt_tokens_details":{"cached_tokens":30}}),
                Some(30),
            ),
            (json!({}), None),
        ] {
            let mut usage = json!({"prompt_tokens":120,"completion_tokens":19,"total_tokens":139});
            usage
                .as_object_mut()
                .unwrap()
                .extend(cache_fields.as_object().unwrap().clone());
            let input = format!(
                "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}],"usage":null}),
                json!({"choices":[],"usage":usage}),
            );
            let mut decoder = StreamDecoder::default();
            let mut delivered = String::new();
            for chunk in input.as_bytes().chunks(7) {
                decoder
                    .push(chunk, &mut |text| {
                        delivered.push_str(text);
                        Ok(())
                    })
                    .unwrap();
            }
            assert!(decoder.done);
            assert_eq!(delivered, "完成");
            assert_eq!(
                decoder.finish().unwrap().usage,
                Some(TokenUsage {
                    prompt_tokens: 120,
                    completion_tokens: 19,
                    total_tokens: 139,
                    cache_hit_tokens: cached,
                })
            );
        }
    }

    #[test]
    fn sse_preserves_utf8_tool_indices_and_reasoning_across_chunks() {
        let frames = [
            json!({"choices":[{"delta":{"content":"中文","reasoning_content":"内部"}}]}),
            json!({"choices":[{"delta":{"tool_calls":[
                {"index":1,"id":"b","type":"function","function":{"name":"query_projects","arguments":"{"}},
                {"index":0,"id":"a","type":"function","function":{"name":"read_user_profile","arguments":"{}"}}
            ]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}),
        ];
        let stream: String = frames
            .iter()
            .map(|value| format!("data: {value}\r\n\r\n"))
            .collect();
        let stream = format!("{stream}data: [DONE]\r\n\r\n");
        let mut delivered = String::new();
        let mut decoder = StreamDecoder::default();
        for byte in stream.bytes() {
            decoder
                .push(&[byte], &mut |text| {
                    delivered.push_str(text);
                    Ok(())
                })
                .unwrap();
        }
        assert!(decoder.done);
        let completion = decoder.finish().unwrap();
        assert_eq!(completion.content, "中文");
        assert_eq!(completion.reasoning, "内部");
        assert_eq!(delivered, "中文");
        assert_eq!(
            completion
                .calls
                .iter()
                .map(|call| (call.id.as_str(), call.arguments.as_str()))
                .collect::<Vec<_>>(),
            vec![("a", "{}"), ("b", "{}")]
        );
        let mut malformed = StreamDecoder::default();
        assert!(malformed
            .push(b"data: not json\n\n", &mut |_| Ok(()))
            .is_err());
        assert!(StreamDecoder::default().finish().is_err());
    }

    #[test]
    fn sse_flushes_final_done_event_without_a_blank_line() {
        let frame = json!({"choices":[{"delta":{"content":"已整理"},"finish_reason":"stop"}]});
        for ending in ["", "\n", "\r\n"] {
            let input = format!("data: {frame}\n\ndata: [DONE]{ending}");
            let mut decoder = StreamDecoder::default();
            decoder.push(input.as_bytes(), &mut |_| Ok(())).unwrap();
            assert!(!decoder.done);
            decoder.flush(&mut |_| Ok(())).unwrap();
            assert!(decoder.done);
            assert_eq!(decoder.finish().unwrap().content, "已整理");
        }
    }

    #[test]
    fn sse_accepts_more_than_256_kib_of_frame_overhead() {
        let mut decoder = StreamDecoder::default();
        let frame = json!({
            "id":"fixture", "padding":"x".repeat(220),
            "choices":[{"delta":{"content":"字","reasoning_content":"推"}}]
        });
        let input = format!("data: {frame}\n\n").repeat(1100);
        assert!(input.len() > 320 * 1024);
        for chunk in input.as_bytes().chunks(4096) {
            decoder.push(chunk, &mut |_| Ok(())).unwrap();
        }
        decoder
            .push(
                b"data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
                &mut |_| Ok(()),
            )
            .unwrap();
        assert!(decoder.done);
        let completion = decoder.finish().unwrap();
        assert_eq!(completion.content, "字".repeat(1100));
        assert_eq!(completion.reasoning, "推".repeat(1100));
    }

    #[test]
    fn sse_limits_wire_bytes_independently_of_content() {
        let first = b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n";
        let mut decoder = StreamDecoder {
            wire_bytes: MAX_STREAM_WIRE_BYTES - first.len(),
            ..StreamDecoder::default()
        };
        decoder.push(first, &mut |_| Ok(())).unwrap();
        let error = decoder.push(b" ", &mut |_| Ok(())).unwrap_err();
        assert!(error.contains("原始数据超过 16 MiB"));
        assert_eq!(decoder.text, "ok");
    }

    #[test]
    fn sse_counts_decoded_text_reasoning_and_tool_arguments_together() {
        let mut decoder = StreamDecoder {
            content_bytes: MAX_STREAM_CONTENT_BYTES - "正文".len() - "推理".len() - "{}".len(),
            ..StreamDecoder::default()
        };
        let frame = json!({"choices":[{"delta":{
            "content":"正文",
            "reasoning_content":"推理",
            "tool_calls":[{"index":0,"function":{"arguments":"{}"}}]
        }}]});
        let input = format!("data: {frame}\n\n");
        decoder.push(input.as_bytes(), &mut |_| Ok(())).unwrap();
        assert_eq!(decoder.content_bytes, MAX_STREAM_CONTENT_BYTES);
        let error = decoder
            .push(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"!\"}}]}\n\n",
                &mut |_| panic!("over-limit delta published"),
            )
            .unwrap_err();
        assert!(error.contains("解码内容超过 2 MiB"));
        assert_eq!(decoder.text, "正文");
    }

    #[test]
    fn sse_length_cutoff_reports_error_after_delivering_partial_text() {
        let mut decoder = StreamDecoder::default();
        let mut delivered = String::new();
        let frame = json!({"choices":[{"delta":{"content":"部分正文"},"finish_reason":"length"}]});
        let stream = format!("data: {frame}\n\ndata: [DONE]\n\n");
        decoder
            .push(stream.as_bytes(), &mut |text| {
                delivered.push_str(text);
                Ok(())
            })
            .unwrap();

        assert!(decoder.done);
        assert!(matches!(decoder.finish(), Err(message) if message.contains("达到长度限制")));
        assert_eq!(delivered, "部分正文");
    }
}
