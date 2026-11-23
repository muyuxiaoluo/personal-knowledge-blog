import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";

export type CapturedScreen = { path: string; application: string; windowTitle: string; preview: string };
export type ScreenDraft = { Ok: CapturedScreen } | { Err: string };
export type ComposerAttachment = { path: string; screen?: CapturedScreen };

const MAX_ATTACHMENTS = 5;

export function mergeComposerAttachments(current: ComposerAttachment[], incoming: ComposerAttachment[], windows: boolean) {
  const key = (path: string) => windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  const merged = new Map(current.map((attachment) => [key(attachment.path), attachment]));
  for (const attachment of incoming) {
    const id = key(attachment.path);
    if (!merged.has(id) && merged.size < MAX_ATTACHMENTS) merged.set(id, attachment);
  }
  return Array.from(merged.values());
}

export function containsDropPoint(rect: { left: number; right: number; top: number; bottom: number }, point: { x: number; y: number }, scale: number) {
  const x = point.x / scale, y = point.y / scale;
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : fallback;
}

export function useAsabaComposerMedia(active: boolean, busy: boolean, onNotice: (message: string) => void) {
  const target = useRef<HTMLElement>(null);
  const [files, setFiles] = useState<ComposerAttachment[]>([]);
  const [over, setOver] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const windows = /Windows/i.test(navigator.userAgent);
  const add = useCallback((incoming: ComposerAttachment[]) => {
    setFiles((current) => mergeComposerAttachments(current, incoming, windows));
  }, [windows]);

  useEffect(() => {
    if (!active || busy || !isTauri()) {
      setOver(false);
      return;
    }
    let running = true;
    const unlisten = getCurrentWindow().onDragDropEvent(({ payload }) => {
      if (!running) return;
      if (payload.type === "leave") {
        setOver(false);
        return;
      }
      const rect = target.current?.getBoundingClientRect();
      const inside = !!rect && containsDropPoint(rect, payload.position, window.devicePixelRatio);
      setOver(inside && payload.type !== "drop");
      if (inside && payload.type === "drop") add(payload.paths.map((path) => ({ path })));
    });
    void unlisten.catch(() => undefined);
    return () => { running = false; void unlisten.then((stop) => stop()).catch(() => undefined); };
  }, [active, add, busy]);

  const receiveScreen = useCallback((draft: ScreenDraft) => {
    if ("Err" in draft) {
      onNotice(draft.Err);
      return;
    }
    add([{ path: draft.Ok.path, screen: draft.Ok }]);
  }, [add, onNotice]);

  async function capture() {
    if (capturing || files.length >= MAX_ATTACHMENTS) return;
    setCapturing(true);
    try {
      receiveScreen({ Ok: await invoke<CapturedScreen>("asaba_capture_active_screen") });
    } catch (error) {
      onNotice(errorMessage(error, "无法生成窗口截图。"));
    } finally {
      setCapturing(false);
    }
  }

  async function pick() {
    try {
      const picked = await open({
        multiple: true,
        title: "选择给浅羽阅读的图片、文档或代码",
        filters: [
          { name: "图片、文档与代码", extensions: ["png", "jpg", "jpeg", "webp", "md", "txt", "docx", "json", "ts", "tsx", "rs", "py", "js", "log", "csv"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (picked) add((Array.isArray(picked) ? picked : [picked]).map((path) => ({ path })));
    } catch (error) {
      onNotice(errorMessage(error, "无法打开文件选择器。"));
    }
  }

  return {
    target, files, over, capture, pick, receiveScreen,
    captureAvailable: windows && isTauri(),
    full: files.length >= MAX_ATTACHMENTS,
    capturing,
    clear: () => setFiles([]),
    restore: (previous: ComposerAttachment[]) => setFiles((current) => mergeComposerAttachments(previous, current, windows)),
    remove: (path: string) => setFiles((current) => current.filter((file) => file.path !== path)),
  };
}
