import { lazy, Suspense } from "react";
import { Button } from "../DesktopControls";
import { AsabaActionCardView } from "../v2/AsabaActionCardView";
import { AsabaUsageFooter } from "../v2/AsabaUsageFooter";
import type { AgentRunItem } from "../v2/asabaSessionFeed";
import type { useAsabaAgent } from "../v2/useAsabaAgent";

const AiMarkdown = lazy(async () => ({ default: (await import("../AiMarkdown")).AiMarkdown }));

export function CompanionQuickReply({ input, run, pending, error, agent, onClear, onContinue }: {
  input: string;
  run?: AgentRunItem;
  pending: boolean;
  error?: string;
  agent: ReturnType<typeof useAsabaAgent>;
  onClear: () => void;
  onContinue: () => void;
}) {
  return <section className="asaba-spotlight-thread" aria-label="本轮答复">
    <div className="asaba-spotlight-user">{input}</div>
    <div className="asaba-spotlight-reply">
      {run?.assistantText
        ? <Suspense fallback={<p>{run.assistantText}</p>}><AiMarkdown asaba>{run.assistantText}</AiMarkdown></Suspense>
        : pending ? <p className="asaba-muted" role="status">{agent.statusText || "正在思考…"}</p> : null}
      {(error || run?.error) && <p className="asaba-err" role="status">{error || run?.error}</p>}
      {run?.status === "cancelled" && <p className="asaba-muted" role="status">已停止。</p>}
      {run?.status === "completed" && <AsabaUsageFooter usage={run.usage} createdAt={run.createdAt} />}
    </div>
    {run?.cards.map((card) => {
      const key = card.type === "worker_result" ? card.jobId : card.id;
      return <AsabaActionCardView key={key} card={card} compact
        confirming={agent.confirmingIds.has(key)}
        onConfirm={(id, edits) => agent.confirmCard(id, edits, card.type !== "worker_dispatch" && card.type !== "mcp_tool_call")}
        onOpenProjects={onContinue} />;
    })}
    <div className="companion-reply-actions">
      <Button size="small" variant="ghost" disabled={pending} onClick={onClear}>收起清空</Button>
      <Button size="small" variant="ghost" disabled={!run} onClick={onContinue}>转大屏继续 ↗</Button>
    </div>
  </section>;
}
