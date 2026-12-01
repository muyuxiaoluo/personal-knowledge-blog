import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { emptyMountedFolders, MAX_MOUNTED_FOLDERS, mergeMountedFolders } from "./asabaFolderMounts";

export type CapturedScreen = { path: string; application: string; windowTitle: string; preview: string };
export type ScreenDraft = { Ok: CapturedScreen } | { Err: string };
export type ComposerAttachment = { path: string; screen?: CapturedScreen };

const MAX_ATTACHMENTS = 5;
const emptyFiles: ComposerAttachment[] = [];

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

type WorkspaceMount = {
  workspaceFolders: string[];
  setWorkspaceFolders: (paths: string[], sessionId: string) => Promise<string[]>;
};

export function useAsabaComposerMedia(active: boolean, busy: boolean, onNotice: (message: string) => void, sessionId: string, mount?: WorkspaceMount) {
  const target = useRef<HTMLElement>(null);
  const [drafts, setDrafts] = useState(() => new Map<string, ComposerAttachment[]>());
  const [over, setOver] = useState(false);
  const [capturingSession, setCapturingSession] = useState<string | null>(null);
  const [mounting, setMounting] = useState(new Set<string>());
  const mountRequests = useRef(new Set<string>());
  const setWorkspace = mount?.setWorkspaceFolders;
  const folders = mount?.workspaceFolders ?? emptyMountedFolders;
  const files = drafts.get(sessionId) ?? emptyFiles;
  const setFiles = useCallback((change: (files: ComposerAttachment[]) => ComposerAttachment[]) => {
    setDrafts((current) => {
      const next = new Map(current);
      const updated = change(current.get(sessionId) ?? emptyFiles);
      if (updated.length) next.set(sessionId, updated);
      else next.delete(sessionId);
      return next;
    });
  }, [sessionId]);
  const windows = /Windows/i.test(navigator.userAgent);
  const changeFolders = useCallback(async (change: () => Promise<string[]>) => {
    if (!setWorkspace || busy || mountRequests.current.has(sessionId)) return;
    mountRequests.current.add(sessionId);
    setMounting(new Set(mountRequests.current));
    try {
      const next = await change();
      if (next !== folders) await setWorkspace(next, sessionId);
    } catch (error) {
      onNotice(errorMessage(error, "无法更新挂载文件夹。"));
    } finally {
      mountRequests.current.delete(sessionId);
      setMounting(new Set(mountRequests.current));
    }
  }, [busy, folders, onNotice, sessionId, setWorkspace]);
  const add = useCallback((incoming: ComposerAttachment[]) => {
    setFiles((current) => mergeComposerAttachments(current, incoming, windows));
  }, [setFiles, windows]);

  const addPaths = useCallback(async (paths: string[]) => {
    try {
      const items = await invoke<Array<{ path: string; directory: boolean }>>("asaba_agent_classify_drop", { paths });
      add(items.filter((item) => !item.directory).map(({ path }) => ({ path })));
      const dropped = items.filter((item) => item.directory).map(({ path }) => path);
      if (dropped.length) await changeFolders(async () => mergeMountedFolders(folders, dropped, windows));
    } catch (error) {
      onNotice(errorMessage(error, "无法加入拖入的文件或目录。"));
    }
  }, [add, changeFolders, folders, onNotice, windows]);

  useEffect(() => {
    setOver(false);
    if (!active || busy || !isTauri()) return;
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
      if (inside && payload.type === "drop") void addPaths(payload.paths);
    });
    void unlisten.catch(() => undefined);
    return () => { running = false; void unlisten.then((stop) => stop()).catch(() => undefined); };
  }, [active, addPaths, busy]);

  const receiveScreen = useCallback((draft: ScreenDraft) => {
    if ("Err" in draft) {
      onNotice(draft.Err);
      return;
    }
    add([{ path: draft.Ok.path, screen: draft.Ok }]);
  }, [add, onNotice]);

  async function capture() {
    if (capturingSession || files.length >= MAX_ATTACHMENTS) return;
    setCapturingSession(sessionId);
    try {
      receiveScreen({ Ok: await invoke<CapturedScreen>("asaba_capture_active_screen") });
    } catch (error) {
      onNotice(errorMessage(error, "无法生成窗口截图。"));
    } finally {
      setCapturingSession(null);
    }
  }

  async function pick() {
    try {
      const picked = await open({
        multiple: true,
        title: "选择给浅羽阅读的图片、文档或代码",
        filters: [
          { name: "图片、文档与代码", extensions: ["png", "jpg", "jpeg", "webp", "md", "txt", "docx", "pdf", "pptx", "xlsx", "json", "ts", "tsx", "rs", "py", "js", "log", "csv"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (picked) add((Array.isArray(picked) ? picked : [picked]).map((path) => ({ path })));
    } catch (error) {
      onNotice(errorMessage(error, "无法打开文件选择器。"));
    }
  }

  async function pickFolder() {
    if (folders.length >= MAX_MOUNTED_FOLDERS) return;
    await changeFolders(async () => {
      const picked = await open({ directory: true, multiple: true, title: "选择供浅羽只读浏览的文件夹" });
      return picked ? mergeMountedFolders(folders, Array.isArray(picked) ? picked : [picked], windows) : folders;
    });
  }

  async function unmountFolder(path: string) {
    await changeFolders(async () => folders.filter((folder) => folder !== path));
  }

  return {
    target, files, over, capture, pick, receiveScreen, pickFolder, unmountFolder,
    workspaceFolders: folders,
    folderFull: folders.length >= MAX_MOUNTED_FOLDERS,
    mounting: mounting.has(sessionId),
    captureAvailable: windows && isTauri(),
    full: files.length >= MAX_ATTACHMENTS,
    capturing: capturingSession === sessionId,
    clear: () => setFiles(() => []),
    restore: (previous: ComposerAttachment[]) => setFiles((current) => mergeComposerAttachments(previous, current, windows)),
    remove: (path: string) => setFiles((current) => current.filter((file) => file.path !== path)),
  };
}
