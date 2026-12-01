import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { asabaHeartbeatApi, type AsabaHeartbeatStatus } from "../asabaHeartbeatApi";

export function useAsabaHeartbeat(showSettings: boolean) {
  const [status, setStatus] = useState<AsabaHeartbeatStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await asabaHeartbeatApi.status();
      if (id !== request.current) return;
      setStatus(next);
      setUnavailable(false);
    } catch {
      if (id === request.current) setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const subscription = listen("asaba-heartbeat-updated", () => { if (active) void refresh(); });
    void subscription.finally(() => { if (active) void refresh(); }).catch(() => {});
    return () => {
      active = false;
      request.current += 1;
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, [refresh]);

  useEffect(() => {
    if (!showSettings) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => window.clearInterval(timer);
  }, [refresh, showSettings]);

  async function setEnabled(enabled: boolean) {
    await asabaHeartbeatApi.setEnabled(enabled);
    await refresh();
  }

  async function dismiss(itemId: string) {
    await asabaHeartbeatApi.dismiss(itemId);
    await refresh();
  }

  return { status, unavailable, setEnabled, dismiss };
}
