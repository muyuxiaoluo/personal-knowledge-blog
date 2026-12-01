import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { StoredArticle } from "../app/types";
import { createNoteDraft } from "../desktop/v2/asabaNoteDraft";
import { listNoteDrafts, loadNoteDraft, noteDraftKey, saveNoteDraft } from "../desktop/v2/asabaNoteDraftStorage";

test("deleting a note clears only its draft after the repository succeeds and refreshes the gallery", async (context) => {
  // Load the real pane and its matching dialog context without the Vite stylesheet loader.
  const load = createRequire(import.meta.url);
  const cssLoader = load.extensions[".css"];
  load.extensions[".css"] = () => {};
  let pane: typeof import("../desktop/v2/AsabaNotesPane");
  let controls: typeof import("../desktop/DesktopControls");
  try {
    pane = load("../desktop/v2/AsabaNotesPane.tsx");
    controls = load("../desktop/DesktopControls.tsx");
  } finally {
    if (cssLoader) load.extensions[".css"] = cssLoader;
    else delete load.extensions[".css"];
  }

  const dom = new JSDOM('<div id="root"></div>', { url: "https://asaba.test", pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const container = dom.window.document.querySelector("#root")!;
  const root = createRoot(container);
  context.after(async () => {
    await act(async () => root.unmount());
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });

  const note: StoredArticle = {
    ...createNoteDraft(), id: "existing", title: "待删除笔记", body: "已保存正文", updated: "2026-11-24",
    storage: { version: 1, deviceId: "fixture", syncStatus: "pending", deletedAt: null },
  };
  const other = { ...createNoteDraft(), id: "other", title: "另一篇笔记" };
  assert.equal(saveNoteDraft({ ...note, body: "待删除笔记的未保存改动" }, note), true);
  assert.equal(saveNoteDraft({ ...other, body: "另一篇的未保存改动" }, other), true);

  let finishRemoval!: () => void;
  const pendingRemoval = new Promise<void>((resolve) => { finishRemoval = resolve; });
  const remove = context.mock.fn(async (_id: string) => pendingRemoval);
  const onChanged = context.mock.fn();
  type Props = ComponentProps<typeof pane.default>;
  const repository = {
    get: async (id: string) => id === note.id ? note : null,
    listSummaries: async () => [],
    listSummaryFacets: async () => ({ projects: [], tags: [] }),
    remove,
  } as unknown as Props["repository"];
  await act(async () => root.render(createElement(controls.ConfirmDialogProvider, {
    children: createElement(pane.default, {
      noteRequest: { id: note.id }, repository, attachmentRepository: {} as Props["attachmentRepository"],
      projects: [], revision: 0, onChanged, onNotice() {}, onDraftPresenceChange() {}, onOpenProfile() {},
    }),
  })));

  function click(label: string) {
    const button = [...dom.window.document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
    assert.ok(button, `Missing button: ${label}`);
    button.click();
  }

  await act(async () => click("删除"));
  await act(async () => click("确认删除"));
  assert.deepEqual(remove.mock.calls[0]?.arguments, [note.id]);
  assert.ok(loadNoteDraft(noteDraftKey(note.id)));
  assert.equal(onChanged.mock.callCount(), 0);

  await act(async () => finishRemoval());
  assert.equal(loadNoteDraft(noteDraftKey(note.id)), null);
  assert.deepEqual(listNoteDrafts().map(({ noteId }) => noteId), [other.id]);
  const gallery = container.querySelector(".asaba-notes-gallery")!;
  assert.equal(gallery.closest("[hidden]"), null);
  assert.doesNotMatch(gallery.textContent ?? "", /待删除笔记/);
  assert.match(gallery.textContent ?? "", /另一篇笔记/);
  assert.equal(onChanged.mock.callCount(), 1);
});
