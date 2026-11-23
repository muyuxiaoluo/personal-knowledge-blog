import assert from "node:assert/strict";
import test from "node:test";
import { CLOUD_SYNC_ENABLED_KEY, loadCloudSyncEnabled, startDesktopSyncSchedule, startSyncSchedule, startSyncSessionRestore } from "../desktop/sync-schedule";

test("desktop cloud sync stays silent until the preference explicitly enables it", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const storage = new Map<string, string>();
  const enabled = () => loadCloudSyncEnabled({ getItem: (key) => storage.get(key) ?? null });
  const events = new EventTarget();
  let registrations = 0;
  const subscribe = {
    addEventListener(type: string, listener: EventListener) {
      registrations++;
      events.addEventListener(type, listener);
    },
    removeEventListener: events.removeEventListener.bind(events),
  };
  let restores = 0;
  let syncs = 0;
  let isCurrent: (() => boolean) | undefined;
  const startRestore = () => startSyncSessionRestore(enabled(), (current) => { restores++; isCurrent = current; });
  const startPolling = () => startDesktopSyncSchedule(enabled(), async () => { syncs++; }, subscribe, () => 100);

  storage.set("mind-garden.username", "saved-account");
  assert.equal(enabled(), false);
  assert.equal(startRestore(), undefined);
  assert.equal(startPolling(), undefined);
  events.dispatchEvent(new Event("focus"));
  events.dispatchEvent(new Event("online"));
  context.mock.timers.tick(1000);
  assert.deepEqual([restores, syncs, registrations], [0, 0, 0]);

  storage.set(CLOUD_SYNC_ENABLED_KEY, "true");
  const cancelRestore = startRestore();
  const stop = startPolling();
  assert.equal(isCurrent?.(), true);
  events.dispatchEvent(new Event("focus"));
  events.dispatchEvent(new Event("online"));
  context.mock.timers.tick(100);
  assert.deepEqual([restores, syncs, registrations], [1, 4, 2]);
  await Promise.resolve();

  storage.set(CLOUD_SYNC_ENABLED_KEY, "false");
  cancelRestore?.();
  stop?.();
  assert.equal(isCurrent?.(), false);
  context.mock.timers.tick(1000);
  events.dispatchEvent(new Event("focus"));
  events.dispatchEvent(new Event("online"));
  assert.deepEqual([enabled(), restores, syncs], [false, 1, 4]);
});

test("stopping during a request prevents the old session from scheduling again", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: () => void;
  let calls = 0;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const stop = startSyncSchedule(async () => { calls++; await pending; }, () => 100);
  context.mock.timers.tick(100);
  assert.equal(calls, 1);
  stop();
  finish();
  await Promise.resolve();
  await Promise.resolve();
  context.mock.timers.tick(1000);
  assert.equal(calls, 1);
});

test("active schedule repeats after completion and cancels pending work on logout", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const stop = startSyncSchedule(async () => { calls++; }, () => 100);
  context.mock.timers.tick(100);
  await Promise.resolve();
  context.mock.timers.tick(100);
  assert.equal(calls, 2);
  await Promise.resolve();
  stop();
  context.mock.timers.tick(1000);
  assert.equal(calls, 2);
});
