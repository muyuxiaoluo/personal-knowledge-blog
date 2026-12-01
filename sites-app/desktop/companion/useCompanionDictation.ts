import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { companionApi } from "../companionApi";

export function useCompanionDictation(expanded: boolean, onText: (text: string) => void,
  onListening: (value: boolean) => void, onNotice: (message: string) => void) {
  const active = useRef<{ id: string; started: boolean } | null>(null);
  const toggleRef = useRef<() => void>(() => {});
  const [preview, setPreview] = useState("");

  async function toggle() {
    if (active.current) {
      if (active.current.started) {
        await companionApi.dictation("stop").catch(() => {});
      } else {
        active.current = null;
        onListening(false);
      }
      return;
    }
    const request = { id: crypto.randomUUID(), started: false };
    active.current = request;
    setPreview("");
    onListening(true);
    try {
      if (!expanded) await companionApi.window(true);
      if (active.current !== request) return;
      request.started = true;
      const text = (await companionApi.dictation("listen", request.id)).trim();
      if (active.current !== request) return;
      if (text) onText(text);
      else onNotice("没听清，可以再说一次。");
    } catch (error) {
      if (active.current === request) onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      if (active.current === request) {
        active.current = null;
        setPreview("");
        onListening(false);
      }
    }
  }
  toggleRef.current = () => void toggle();

  useEffect(() => {
    let listening = true;
    const subscriptions = [
      listen("asaba-voice-shortcut", () => { if (listening) toggleRef.current(); }),
      listen<{ id: string; text?: string; warning?: string }>("asaba-dictation-text", ({ payload }) => {
        if (!listening || payload.id !== active.current?.id) return;
        if (payload.text !== undefined) setPreview(payload.text);
        if (payload.warning) onNotice(payload.warning);
      }),
    ];
    subscriptions.forEach((subscription) => void subscription.catch(() => {}));
    return () => {
      listening = false;
      for (const subscription of subscriptions) void subscription.then((stop) => stop()).catch(() => {});
      const request = active.current;
      active.current = null;
      if (request?.started) void companionApi.dictation("stop").catch(() => {});
    };
  }, [onNotice]);

  return { preview, toggle };
}
