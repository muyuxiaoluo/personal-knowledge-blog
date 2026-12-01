import { useState } from "react";
import type { AsabaActionCard } from "../../app/asaba-agent-types";
import { Button } from "../DesktopControls";
import { AsabaProxyImage } from "./AsabaProxyImage";
import { imageSearchLink, openVisualSource, webSource } from "./asabaImageSearchApi";

export default function AsabaVisualGalleryCard({ card }: { card: Extract<AsabaActionCard, { type: "visual_gallery" }> }) {
  const [failures, setFailures] = useState<Set<string>>(() => new Set());
  const visible = card.items.filter((item) => !failures.has(item.imageUrl));
  return <article className="asaba-v2-card asaba-v2-action-card asaba-visual-gallery" data-kind="visual_gallery">
    <header className="asaba-v2-card-head">
      <h4 className="asaba-v2-card-title">{card.query}</h4>
      <span className="asaba-v2-card-meta">{card.items.length} 张参考图</span>
    </header>
    {card.caption && <p className="asaba-v2-card-summary">{card.caption}</p>}
    {visible.length ? <div className="asaba-visual-gallery-grid">
      {visible.map((item) => <figure key={item.imageUrl} className="asaba-visual-gallery-item">
        <AsabaProxyImage url={item.imageUrl} thumbnailUrl={item.thumbnailUrl} alt={item.title}
          onError={() => setFailures((previous) => previous.has(item.imageUrl) ? previous : new Set([...previous, item.imageUrl]))} />
        <figcaption>
          <strong title={item.title}>{item.title}</strong>
          <Button size="small" variant="ghost" title={item.sourceUrl} disabled={!webSource(item.sourceUrl)}
            onClick={() => openVisualSource(item.sourceUrl)}>{item.domain} ↗</Button>
        </figcaption>
      </figure>)}
    </div> : <Button size="small" variant="secondary" onClick={() => openVisualSource(imageSearchLink(card.query))}>去浏览器查看实拍图 ↗</Button>}
  </article>;
}
