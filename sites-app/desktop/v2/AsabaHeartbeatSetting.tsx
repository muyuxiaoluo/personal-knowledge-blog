import { useState } from "react";
import type { AsabaHeartbeatStatus } from "../asabaHeartbeatApi";
import { Button } from "../DesktopControls";

type Props = {
  status: AsabaHeartbeatStatus | null;
  unavailable: boolean;
  onSetEnabled: (enabled: boolean) => Promise<void>;
  onNotice: (message: string) => void;
};

export function AsabaHeartbeatSetting({ status, unavailable, onSetEnabled, onNotice }: Props) {
  const [saving, setSaving] = useState(false);

  async function toggle(enabled: boolean) {
    setSaving(true);
    try {
      await onSetEnabled(enabled);
    } catch (error) {
      onNotice(typeof error === "string" ? error : "暂时无法切换浅羽心跳。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="asaba-v2-ambient-row asaba-v2-heartbeat-setting">
      <div>
        <strong>浅羽心跳</strong>
        {status ? (
          <>
            <div className="asaba-v2-card-meta">开机 {(status.uptimeHours / 24).toFixed(1)} 天 · 内存 {status.memoryUsedPercent}% · 系统盘余 {status.systemDiskFreeGb.toFixed(0)} GB</div>
            <div className="asaba-v2-card-meta">今日轻气泡 {status.bubbleCountToday}/3 · 空闲整理 {status.idleCountToday}/2</div>
            <div className="asaba-v2-card-meta">锁屏时暂停心跳，全屏和专注时静默。</div>
          </>
        ) : <div className="asaba-v2-card-meta">{unavailable ? "暂时无法读取心跳状态" : "正在读取心跳状态…"}</div>}
      </div>
      {status && <Button size="small" variant="secondary" disabled={saving}
        onClick={() => void toggle(!status.enabled)}>{status.enabled ? "暂停浅羽心跳" : "开启浅羽心跳"}</Button>}
    </div>
  );
}
