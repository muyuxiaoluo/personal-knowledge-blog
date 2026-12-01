import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { AsabaHeartbeatItem, AsabaHeartbeatOpen } from "../asabaHeartbeatApi";

export function useCompanionHeartbeat(blocked: boolean) {
  const [item, setItem] = useState<AsabaHeartbeatItem | null>(null);
  const [fading, setFading] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const pause = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const dismiss = useCallback(() => {
    pause();
    setFading(true);
  }, [pause]);

  const close = useCallback(() => {
    pause();
    setItem(null);
    setFading(false);
  }, [pause]);

  const hideAfter = useCallback((ms: number) => {
    pause();
    timer.current = window.setTimeout(dismiss, ms);
  }, [dismiss, pause]);

  const receive = useEffectEvent((payload: AsabaHeartbeatItem) => {
    if (blocked) return;
    setFading(false);
    setItem(payload);
    hideAfter(12_000);
  });

  useEffect(() => {
    let active = true;
    const subscription = listen<AsabaHeartbeatItem>("asaba-heartbeat-bubble", ({ payload }) => {
      if (active) receive(payload);
    });
    void subscription.catch(() => {});
    return () => {
      active = false;
      pause();
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, [pause]);

  useEffect(() => {
    if (blocked) close();
  }, [blocked, close]);

  useEffect(() => {
    if (!fading) return;
    const hide = window.setTimeout(close, 180);
    return () => window.clearTimeout(hide);
  }, [fading, close]);

  async function open() {
    if (!item || blocked || fading) return;
    const { id: itemId, prompt, projectId } = item;
    dismiss();
    await invoke("show_main_window");
    await emitTo("main", "asaba-v2-open-heartbeat", { itemId, prompt, projectId } satisfies AsabaHeartbeatOpen);
  }

  return { item: blocked ? null : item, fading, pause, resume: () => hideAfter(4_000), dismiss, open };
}
