import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { companionApi } from "../companionApi";

let startup: Promise<void> | undefined;

function showPetAtStartup() {
  startup ??= (async () => {
    if (await companionApi.windowVisible()) return;
    await companionApi.window(false, true);
    if (!await companionApi.windowVisible()) throw new Error("桌宠窗口未显示。");
  })().catch((error) => {
    startup = undefined;
    throw error;
  });
  return startup;
}

export function useAsabaPetVisibility(onNotice: (message: string) => void) {
  const desktop = isTauri();
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(desktop);

  useEffect(() => {
    if (!desktop) return;
    let current = true;
    let visibilityVersion = 0;
    const subscription = listen<boolean>("companion-visibility", ({ payload }) => {
      visibilityVersion += 1;
      if (current) setVisible(payload);
    });
    void (async () => {
      try {
        await subscription;
        if (!current) return;
        await showPetAtStartup();
        const queriedAt = visibilityVersion;
        const actual = await companionApi.windowVisible();
        if (current && queriedAt === visibilityVersion) setVisible(actual);
      } catch {
        if (current) onNotice("无法自动显示桌宠，可点击「呼出桌宠」重试。");
      } finally {
        if (current) setPending(false);
      }
    })();
    return () => {
      current = false;
      void subscription.then((unlisten) => unlisten(), () => {});
    };
  }, [desktop, onNotice]);

  async function toggle() {
    if (!desktop || pending) return;
    setPending(true);
    const next = !visible;
    try {
      await companionApi.window(false, next);
      const actual = await companionApi.windowVisible();
      setVisible(actual);
      onNotice(actual === next
        ? actual ? "桌面浅羽已唤出。" : "桌面浅羽已暂时收起。"
        : "桌宠显示状态未能切换，请重试。");
    } catch {
      onNotice("切换桌面浅羽失败。");
    } finally {
      setPending(false);
    }
  }

  return { visible, disabled: !desktop || pending, toggle };
}
