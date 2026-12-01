use super::ReasoningEffort;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RunUsage {
    pub(super) model: String,
    pub(super) deep_thinking: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) reasoning_effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) official_provider: Option<bool>,
    pub(super) api_calls: usize,
    #[serde(flatten)]
    pub(super) tokens: TokenUsage,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) calls: Vec<CallUsage>,
}

impl RunUsage {
    pub(super) fn from_calls(
        model: &str,
        reasoning_effort: Option<ReasoningEffort>,
        api_calls: usize,
        calls: Vec<CallUsage>,
    ) -> Option<Self> {
        let tokens = calls
            .iter()
            .map(|call| call.tokens)
            .reduce(TokenUsage::add)?;
        Some(Self {
            model: model.into(),
            deep_thinking: reasoning_effort.is_some_and(ReasoningEffort::enabled),
            reasoning_effort,
            official_provider: None,
            api_calls,
            tokens,
            calls,
        })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CallUsage {
    pub(super) round: usize,
    #[serde(flatten)]
    pub(super) tokens: TokenUsage,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) tools: Vec<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub(super) tool_result_chars: usize,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TokenUsage {
    pub(super) prompt_tokens: u64,
    pub(super) completion_tokens: u64,
    pub(super) total_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) cache_hit_tokens: Option<u64>,
}

impl TokenUsage {
    pub(super) fn from_frame(usage: &Value) -> Option<Self> {
        let prompt_tokens = usage["prompt_tokens"].as_u64()?;
        let completion_tokens = usage["completion_tokens"].as_u64()?;
        Some(Self {
            prompt_tokens,
            completion_tokens,
            total_tokens: usage["total_tokens"]
                .as_u64()
                .unwrap_or_else(|| prompt_tokens.saturating_add(completion_tokens)),
            cache_hit_tokens: usage["prompt_cache_hit_tokens"]
                .as_u64()
                .or_else(|| usage["prompt_tokens_details"]["cached_tokens"].as_u64()),
        })
    }

    pub(super) fn add(self, other: Self) -> Self {
        Self {
            prompt_tokens: self.prompt_tokens.saturating_add(other.prompt_tokens),
            completion_tokens: self
                .completion_tokens
                .saturating_add(other.completion_tokens),
            total_tokens: self.total_tokens.saturating_add(other.total_tokens),
            cache_hit_tokens: self
                .cache_hit_tokens
                .zip(other.cache_hit_tokens)
                .map(|(left, right)| left.saturating_add(right)),
        }
    }
}
