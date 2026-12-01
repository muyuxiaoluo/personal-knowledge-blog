import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createNoteDraft } from "../desktop/v2/asabaNoteDraft";
import {
  clearNoteDraft, isNoteDraftDirty, listNoteDrafts, loadNoteDraft, noteDraftKey, saveNoteDraft,
} from "../desktop/v2/asabaNoteDraftStorage";

function withStorage(run: (storage: Storage) => void, storageQuota?: number) {
  const { window } = new JSDOM("", { url: "https://asaba.test", storageQuota });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
  try {
    run(window.localStorage);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
    window.close();
  }
}

test("draft dirtiness tracks editable fields and ignores metadata and equivalent lists", () => {
  const baseline = { ...createNoteDraft(), tags: ["A", "B"], category: "work" };
  const unchanged = { ...baseline, updated: "2026-11-24", projectId: "", tags: ["A", "B"], source: ["自写"] };
  assert.equal(isNoteDraftDirty(unchanged, baseline), false);
  for (const draft of [
    { ...baseline, title: "编辑标题" },
    { ...baseline, body: "新段落\n" },
    { ...baseline, tags: [] },
    { ...baseline, category: "life" },
    { ...baseline, branch: "待分类" },
    { ...baseline, summary: "已确认的建议摘要" },
    { ...baseline, project: "旧项目名" },
    { ...baseline, projectId: "project-1" },
    { ...baseline, source: ["网页", "https://example.com"] },
  ]) assert.equal(isNoteDraftDirty(draft, baseline), true);
});

test("new and existing drafts keep independent keys and restore only edited fields", () => {
  withStorage(() => {
    const empty = createNoteDraft();
    const existing = { ...empty, id: "existing", title: "原标题", body: "原文", tags: ["保留"] };
    const body = "正文\n\n![长图](attachment://test-image)\n";
    assert.equal(saveNoteDraft(empty, empty), false);
    assert.equal(saveNoteDraft({ ...empty, title: "新笔记", body }, empty), true);
    assert.equal(saveNoteDraft({ ...existing, body, tags: [] }, existing), true);
    assert.deepEqual(noteDraftKey(empty.id), "note:__new__");
    const saved = loadNoteDraft("note:existing");
    assert.equal(saved?.title, "原标题");
    assert.ok(saved?.savedAt);
    assert.deepEqual(saved.changes, { body, tags: [] });
    assert.deepEqual({ ...existing, title: "同步后的标题", ...saved.changes }, {
      ...existing, title: "同步后的标题", body, tags: [],
    });
    assert.deepEqual(new Set(listNoteDrafts().map(({ key }) => key)), new Set(["note:__new__", "note:existing"]));
    assert.equal(clearNoteDraft("note:existing"), true);
    assert.equal(loadNoteDraft("note:existing"), null);
    assert.deepEqual(loadNoteDraft("note:__new__")?.changes, { title: "新笔记", body });
  });
});

test("unsupported versions and corrupt records do not hide other drafts", () => {
  withStorage((storage) => {
    const blank = createNoteDraft();
    const record = { version: 1, key: "note:invalid", noteId: "invalid", title: "bad", savedAt: "2026-11-24T00:00:00Z", changes: { tags: [12] } };
    storage.setItem("asaba.note-draft:note:invalid", JSON.stringify(record));
    storage.setItem("asaba.note-draft:note:malformed", "{");
    storage.setItem("asaba.note-draft:note:future", JSON.stringify({ ...record, version: 2, key: "note:future", noteId: "future", changes: { title: "新版" } }));
    assert.equal(saveNoteDraft({ ...blank, body: "可恢复正文" }, blank), true);
    assert.deepEqual(listNoteDrafts().map(({ key }) => key), ["note:__new__"]);
    assert.equal(loadNoteDraft("note:invalid"), null);
    assert.equal(loadNoteDraft("note:future"), null);
    assert.equal(loadNoteDraft("note:malformed"), null);
  });
});

test("a storage quota failure preserves the last successful snapshot", () => {
  withStorage(() => {
    const baseline = createNoteDraft();
    const draft = { ...baseline, body: "初稿" };
    assert.equal(saveNoteDraft(draft, baseline), true);
    assert.equal(saveNoteDraft({ ...draft, body: "a".repeat(1024) }, baseline), false);
    assert.deepEqual(loadNoteDraft(noteDraftKey(draft.id))?.changes, { body: "初稿" });
  }, 512);
});
