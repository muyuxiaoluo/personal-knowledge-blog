import type { AsabaActionCard } from "../../app/asaba-agent-types";
import { Button } from "../DesktopControls";

type Props = {
  card: Extract<AsabaActionCard, { type: "mcp_tool_call" }>;
  confirming: boolean;
  onConfirm: (actionId: string) => void | Promise<void>;
};

export default function AsabaMcpActionCard({ card, confirming, onConfirm }: Props) {
  return <article className="asaba-v2-card asaba-v2-action-card" data-kind="mcp">
    <header className="asaba-v2-card-head">
      <span className="asaba-v2-pill">{card.serverName}</span>
      <span className={card.destructive ? "asaba-v2-error-line" : "asaba-v2-card-meta"}>
        {card.destructive ? "高风险控制 · 需确认" : "外部工具 · 一键轻确认"}
      </span>
    </header>
    <div className="asaba-v2-card-body">
      <p className="asaba-v2-card-summary">{card.summary}</p>
      <details>
        <summary>查看参数 JSON</summary>
        <pre className="asaba-v2-prewrap" style={{ maxHeight: "12rem", overflow: "auto", overflowWrap: "anywhere" }}>{card.argumentsPreview}</pre>
      </details>
    </div>
    <footer className="asaba-v2-card-actions">
      {card.confirmed
        ? <span className={card.ok ? "asaba-v2-confirmed-badge" : "asaba-v2-error-line"}>
          {card.ok ? "执行成功" : "执行未成功"}
        </span>
        : <Button size="small" variant="primary" disabled={confirming} onClick={() => void onConfirm(card.id)}>
          {confirming ? "正在执行…" : "确认执行"}
        </Button>}
    </footer>
    {card.confirmed && card.resultSummary && <p className="asaba-v2-card-summary asaba-v2-prewrap">{card.resultSummary}</p>}
  </article>;
}
