import assert from "node:assert/strict";
import test from "node:test";
import { noteProjectOptions, plainNoteExcerpt } from "../desktop/v2/asabaNoteCatalog";
import { createNoteDraft, prepareNoteForSave } from "../desktop/v2/asabaNoteDraft";

test("note cards show clean Markdown excerpts without leaking image URLs", () => {
  const markdown = "## 标题\n\n> 引用\n- [x] **行动**\n2. [文档](https://example.test/a(b))\n![图表](attachment://chart)\n\n\u0060\u0060\u0060js\n命令\n\u0060\u0060\u0060\n---";
  assert.equal(plainNoteExcerpt(markdown), "标题 引用 行动 文档 图表 命令");
  assert.equal(plainNoteExcerpt("🌱🌿🌸🌲", 3), "🌱🌿…");
});

test("project filters include legacy title links and deduplicate renamed projects", () => {
  assert.deepEqual(noteProjectOptions([
    { id: "paper", title: "旧名称" },
    { id: "", title: "论文" },
    { id: "gone", title: "" },
  ], [{ id: "paper", title: "论文" }, { id: "unused", title: "没有笔记" }]).map(({ value, project }) => [value, project]).sort(), [
    ["id:gone", { id: "gone", title: "" }],
    ["id:paper", { id: "paper", title: "论文" }],
  ]);
});

test("the visual editor preserves saved note metadata and refreshes the summary when the body changes", () => {
  const original = {
    ...createNoteDraft(), id: "sources/old", collection: "sources", source: ["网页", "https://example.test", "原始作者"],
    tags: ["保留，逗号"], project: "旧项目", body: "旧正文", summary: "手写摘要",
    storage: { version: 4, deviceId: "test", syncStatus: "synced" as const, deletedAt: null },
  };
  const renamed = prepareNoteForSave({ ...original, title: "  改名 " }, original);
  assert.deepEqual(renamed, { ...original, title: "改名" });
  const updated = prepareNoteForSave({ ...renamed, body: "### 新章节\n- **一项**" }, original);
  assert.deepEqual(updated, { ...renamed, body: "### 新章节\n- **一项**", summary: "新章节 一项" });
});
