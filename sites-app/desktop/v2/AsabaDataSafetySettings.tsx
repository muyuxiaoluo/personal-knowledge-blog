import type { ReactNode } from "react";
import { Button } from "../DesktopControls";

type Props = {
  enabled: boolean;
  connected: boolean;
  busy: boolean;
  pendingCount: number;
  onToggle: () => void;
  onAccount: () => void;
  onSync: () => void;
  updateEntry: ReactNode;
};

export function AsabaDataSafetySettings({ enabled, connected, busy, pendingCount, onToggle, onAccount, onSync, updateEntry }: Props) {
  return (
    <section className="asaba-v2-data-safety-settings" aria-label="后台状态与账户">
      <div className="asaba-v2-ambient-row">
        <span>云同步</span>
        <strong>{enabled
          ? connected ? pendingCount ? `已连接 · ${pendingCount} 条待同步` : "已连接" : "已启用 · 待连接"
          : "已停用（仅本地）"}</strong>
      </div>
      <p className="asaba-v2-card-meta">定时截屏默认关闭。Ollama 仅在启用本地模型后连接，需手动启动。</p>
      <div className="asaba-v2-card-actions">
        <Button size="small" variant="ghost" disabled={busy} onClick={onToggle}>{enabled ? "停用云同步" : "启用云同步"}</Button>
        {enabled && <Button size="small" variant="ghost" onClick={onAccount}>管理账户</Button>}
        {enabled && connected && <Button size="small" variant="secondary" disabled={busy} onClick={onSync}>立即同步</Button>}
        {updateEntry}
      </div>
    </section>
  );
}
