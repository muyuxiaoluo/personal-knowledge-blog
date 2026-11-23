export const CLOUD_SYNC_ENABLED_KEY = "mind-garden:cloud-sync-enabled:v1";

export function loadCloudSyncEnabled(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(CLOUD_SYNC_ENABLED_KEY) === "true";
  } catch {
    return false;
  }
}

export function startSyncSessionRestore(enabled: boolean, restore: (isCurrent: () => boolean) => void) {
  if (!enabled) return;
  let current = true;
  restore(() => current);
  return () => { current = false; };
}

export function startDesktopSyncSchedule(
  enabled: boolean,
  sync: () => Promise<void>,
  events: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  delay = () => 5 * 60_000 + Math.round((Math.random() - 0.5) * 60_000),
) {
  if (!enabled) return;
  const resume = () => { void sync(); };
  resume();
  const stop = startSyncSchedule(sync, delay);
  events.addEventListener("focus", resume);
  events.addEventListener("online", resume);
  return () => {
    stop();
    events.removeEventListener("focus", resume);
    events.removeEventListener("online", resume);
  };
}

// A running request may finish after its effect has been cleaned up.
export function startSyncSchedule(sync: () => Promise<void>, delay: () => number) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try { await sync(); } finally { schedule(); }
    }, delay());
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
