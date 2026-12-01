import { useState } from "react";
import type { AsabaHeartbeatItem } from "../asabaHeartbeatApi";
import { Button } from "../DesktopControls";

type Props = {
  items: readonly AsabaHeartbeatItem[];
  sendDisabled: boolean;
  onSend: (item: AsabaHeartbeatItem) => Promise<boolean>;
  onDismiss: (itemId: string) => Promise<void>;
  onNotice: (message: string) => void;
};

const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function AsabaHeartbeatStrip({ items, sendDisabled, onSend, onDismiss, onNotice }: Props) {
  const [pending, setPending] = useState(false);
  if (items.length === 0) return null;

  async function act(item: AsabaHeartbeatItem, send: boolean) {
    setPending(true);
    try {
      if (!send || await onSend(item)) await onDismiss(item.id);
    } catch (error) {
      onNotice(typeof error === "string" ? error : "暂时无法处理这条浅羽动态。");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="浅羽动态" className="asaba-v2-heartbeat">
      <span className="asaba-v2-soft-label">浅羽动态</span>
      {items.slice(0, 2).map((item) => (
        <div className="asaba-v2-soft-box" key={item.id}>
          <div className="asaba-v2-card-head">
            <span className="asaba-v2-pill">{item.title}</span>
            <time className="asaba-v2-card-meta" dateTime={item.createdAt}>{time.format(new Date(item.createdAt))}</time>
          </div>
          <p>{item.detailText}</p>
          <div className="asaba-v2-card-actions">
            {item.prompt && <Button size="small" variant="secondary" disabled={sendDisabled || pending}
              onClick={() => void act(item, true)}>带入对话</Button>}
            <Button size="small" variant="ghost" disabled={pending} onClick={() => void act(item, false)}>知道了</Button>
          </div>
        </div>
      ))}
    </section>
  );
}
