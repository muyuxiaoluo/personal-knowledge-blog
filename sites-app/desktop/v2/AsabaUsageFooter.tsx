import type { AsabaCallUsage, AsabaRunUsage } from "../../app/asaba-agent-types";
import { isDeepSeekOfficial, loadAsabaProviderSettings } from "../../app/asaba-provider-settings";
import { asabaReasoningLabels } from "./asabaReasoningEffort";
import { asabaUsageCostEstimator, formatAsabaUsageCost } from "./asabaUsageCost";

function formatCount(count: number) {
  return count < 1000 ? String(count) : `${Number((count / 1000).toFixed(1))}k`;
}

function cacheRate(prompt: number, hit: number) {
  return Math.round(100 * Math.min(hit, prompt) / prompt);
}

function CallUsageRow({ call, cost }: { call: AsabaCallUsage; cost: ReturnType<typeof asabaUsageCostEstimator> }) {
  const { round, promptTokens, cacheHitTokens, completionTokens, tools, toolResultChars } = call;
  const cache = cacheHitTokens === undefined || promptTokens === 0
    ? ""
    : ` · 命中 ${cacheRate(promptTokens, cacheHitTokens)}%（未命中 ${formatCount(Math.max(0, promptTokens - cacheHitTokens))}）`;
  return (
    <li>
      #{round} · 输入 {formatCount(promptTokens)}{cache} · 输出 {formatCount(completionTokens)}
      {tools?.length ? <> · {tools.join("、")}{toolResultChars ? `（返回 ${formatCount(toolResultChars)} 字）` : ""}</> : null}
      {cost && <> · <span title={cost.title}>{formatAsabaUsageCost(cost.estimate(call))}</span></>}
    </li>
  );
}

export function AsabaUsageFooter({ usage, createdAt, officialProvider }: {
  usage?: AsabaRunUsage;
  createdAt?: string;
  officialProvider?: boolean;
}) {
  if (!usage) return null;
  const { model, apiCalls, promptTokens, completionTokens, cacheHitTokens, calls } = usage;
  const effort = usage.reasoningEffort ?? (usage.deepThinking ? "high" : "none");
  const modelLabel = effort === "none" ? model : `${model}（${asabaReasoningLabels[effort]}）`;
  const cache = cacheHitTokens === undefined || promptTokens === 0
    ? ""
    : `（缓存 ${cacheRate(promptTokens, cacheHitTokens)}%）`;
  const summary = `${modelLabel} · ${apiCalls} 次请求 · 输入 ${formatCount(promptTokens)}${cache} · 输出 ${formatCount(completionTokens)}`;
  const cost = asabaUsageCostEstimator(model, createdAt,
    usage.officialProvider ?? officialProvider ?? isDeepSeekOfficial(loadAsabaProviderSettings().apiBaseUrl));
  const summaryLine = <>{summary}{cost && <> · <span title={cost.title}>
    {formatAsabaUsageCost(calls?.length ? calls.reduce((total, call) => total + cost.estimate(call), 0) : cost.estimate(usage))}
  </span></>}</>;

  return (
    <footer className="asaba-v2-card-meta asaba-v2-usage" aria-label="Token 用量">
      {calls?.length ? (
        <details>
          <summary title="查看逐次请求用量">{summaryLine}</summary>
          <ul className="asaba-v2-usage-calls">
            {calls.map((call) => <CallUsageRow key={call.round} call={call} cost={cost} />)}
          </ul>
        </details>
      ) : summaryLine}
    </footer>
  );
}
