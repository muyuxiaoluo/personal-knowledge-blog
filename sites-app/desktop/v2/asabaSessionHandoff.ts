import type { AgentRunItem } from "./asabaSessionFeed";

export const ASABA_HANDOFF_SOFT_TOKENS = 100_000;
const REPROMPT_TOKENS = 50_000;

export function latestSessionContextTokens(runs: readonly AgentRunItem[]) {
  const usage = runs.findLast((run) => run.status === "completed" && run.usage)?.usage;
  if (!usage) return 0;
  return usage.calls?.at(-1)?.promptTokens ?? Math.round(usage.promptTokens / Math.max(1, usage.apiCalls));
}

export function shouldSuggestSessionHandoff(runs: readonly AgentRunItem[], dismissedAtTokens?: number) {
  const latest = runs.findLast((run) => run.status === "completed");
  if (!latest) return null;
  const tokens = latestSessionContextTokens(runs);
  const threshold = Math.max(ASABA_HANDOFF_SOFT_TOKENS, (dismissedAtTokens ?? 0) + REPROMPT_TOKENS);
  return tokens >= threshold ? { runId: latest.runId, tokens } : null;
}
