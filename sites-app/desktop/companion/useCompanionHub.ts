import { useCallback, useEffect, useRef, useState } from "react";
import { formatFocusDuration } from "../focus-format";
import { companionHubApi, type HubSnapshot } from "./companionHubApi";

const initialSnapshot: HubSnapshot = {
  activeProjects: [], activeFocus: null, quickTasks: [],
  activitySummary: { enabled: false, application: null, minutes: null, recentWindowTitle: null },
};

export function useCompanionHub(expanded: boolean, onNotice: (message: string) => void) {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const writing = useRef(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (writing.current) return;
    const revision = ++request.current;
    try {
      const view = await companionHubApi.snapshot();
      if (revision === request.current) {
        setSnapshot(view);
        setLoaded(true);
      }
    } catch {
      // Keep the last reading during a transient database error.
    }
  }, []);

  useEffect(() => {
    const update = () => { if (!document.hidden) void refresh(); };
    update();
    const interval = window.setInterval(update, expanded ? 5_000 : 15_000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      request.current += 1;
      window.clearInterval(interval);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [expanded, refresh]);

  async function write(operation: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    request.current += 1;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      writing.current = false;
      setBusy(false);
      void refresh();
    }
  }

  return {
    ...snapshot, busy, loaded,
    startFocus: (projectId: string | null) => write(async () => {
      const activeFocus = await companionHubApi.startFocus(projectId);
      setSnapshot((current) => ({ ...current, activeFocus }));
    }),
    stopFocus: (sessionId: string) => write(async () => {
      const focus = await companionHubApi.stopFocus(sessionId);
      setSnapshot((current) => ({ ...current, activeFocus: null }));
      const duration = focus.durationSeconds ? formatFocusDuration(focus.durationSeconds) : "0 秒";
      onNotice(`本次投入 ${duration}，已记录。`);
    }),
    completeTask: (taskId: string) => write(async () => {
      await companionHubApi.completeTask(taskId);
      setSnapshot((current) => ({ ...current, quickTasks: current.quickTasks.filter((task) => task.id !== taskId) }));
    }),
  };
}
