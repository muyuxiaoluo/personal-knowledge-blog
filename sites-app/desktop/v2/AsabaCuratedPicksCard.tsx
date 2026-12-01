import type { AsabaActionCard } from "../../app/asaba-agent-types";
import { Button } from "../DesktopControls";
import { AsabaProxyImage } from "./AsabaProxyImage";
import { imageSearchLink, openVisualSource, webSource } from "./asabaImageSearchApi";

export default function AsabaCuratedPicksCard({ card, compact, confirming, onConfirm }: {
  card: Extract<AsabaActionCard, { type: "curated_picks" }>;
  compact?: boolean;
  confirming: boolean;
  onConfirm: (id: string) => void | Promise<void>;
}) {
  return <article className="asaba-v2-card asaba-v2-action-card" data-kind="picks">
    <header className="asaba-v2-card-head">
      <span className="asaba-v2-pill">{card.badge || "精选过滤"}</span>
      <span className="asaba-v2-card-meta">本轮检索来源 · {card.items.length} 条</span>
    </header>
    <div className={compact ? "asaba-v2-picks-stack" : "asaba-v2-picks-grid"}>
      {card.items.map((item) => {
        const domain = webSource(item.url)?.hostname.replace(/^www\./, "");
        return <div key={item.url} className="asaba-v2-pick-item">
          {item.imageUrl && <AsabaProxyImage url={item.imageUrl} alt={item.title} />}
          <div className="asaba-v2-pick-top">
            <strong>{item.title}</strong>
            {item.priceOrTag && <span className="asaba-v2-price-tag">{item.priceOrTag}</span>}
          </div>
          <p>{item.reason}</p>
          <div className="asaba-v2-pick-source">
            <Button size="small" variant="ghost" disabled={!domain} onClick={() => openVisualSource(item.url)}>打开原链接 ↗</Button>
            <Button size="small" variant="ghost" onClick={() => openVisualSource(imageSearchLink(item.title))}>看实拍图 ↗</Button>
            {domain && <span className="asaba-v2-card-meta">{domain}</span>}
          </div>
        </div>;
      })}
    </div>
    {card.noteContentToSave && <footer className="asaba-v2-card-actions">
      {card.confirmed ? <span className="asaba-v2-confirmed-badge">✓ 清单已收藏到笔记</span>
        : <Button size="small" variant="primary" disabled={confirming} onClick={() => void onConfirm(card.id)}>
          {confirming ? "正在收藏…" : "收藏这份精选到笔记"}
        </Button>}
    </footer>}
  </article>;
}
