import { lazy, Suspense } from "react";
import { Button } from "../DesktopControls";
import type { shouldSuggestSessionHandoff } from "./asabaSessionHandoff";

const AiMarkdown = lazy(async () => ({ default: (await import("../AiMarkdown")).AiMarkdown }));

export function AsabaHandoffBanner({ suggestion, handingOff, onHandoff, onDismiss }: {
  suggestion: ReturnType<typeof shouldSuggestSessionHandoff>;
  handingOff: boolean;
  onHandoff: () => void;
  onDismiss: (runId: string) => void;
}) {
  if (handingOff) return <div className="asaba-handoff-banner" role="status">正在整理本对话精华…</div>;
  if (!suggestion) return null;
  return (
    <div className="asaba-handoff-banner" role="region" aria-label="对话上下文提醒">
      <span>当前对话上下文较长（约 {Math.round(suggestion.tokens / 1_000)}k），继续聊会增加费用并影响专注度</span>
      <div className="asaba-handoff-actions">
        <Button size="small" variant="primary" onClick={onHandoff}>整理精华并开启新对话</Button>
        <Button size="small" variant="ghost" onClick={() => onDismiss(suggestion.runId)}>暂不</Button>
      </div>
    </div>
  );
}

export function AsabaHandoffBrief({ brief, started, onOpenSource }: {
  brief: string;
  started: boolean;
  onOpenSource?: () => void;
}) {
  const content = (
    <div className="asaba-handoff-content">
      <div className="asaba-v2-markdown">
        <Suspense fallback={<p className="asaba-v2-prewrap">{brief}</p>}>
          <AiMarkdown>{brief}</AiMarkdown>
        </Suspense>
      </div>
      {onOpenSource && <Button size="small" variant="ghost" onClick={onOpenSource}>回看原对话</Button>}
    </div>
  );
  return started ? (
    <details className="asaba-handoff-brief">
      <summary>已承接上一段对话精华 · 展开查看</summary>
      {content}
    </details>
  ) : (
    <article className="asaba-handoff-brief">
      <h2>承接自上一段对话</h2>
      {content}
    </article>
  );
}
