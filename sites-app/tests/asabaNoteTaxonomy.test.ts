import assert from "node:assert/strict";
import test from "node:test";
import { createNoteDraft } from "../desktop/v2/asabaNoteDraft";
import { asabaNoteCategory, isAsabaNoteCategory, normalizeAsabaNoteTags, withAsabaNoteCategory } from "../desktop/v2/asabaNoteTaxonomy";
import { applyNoteTaxonomy } from "../desktop/v2/asabaNoteTaxonomyApi";

test("Asaba note categories map canonical, old domain and external source fields", () => {
  const note = createNoteDraft();
  const categories = {
    knowledge: ["knowledge", "learning", "科研", "学习"],
    practice: ["practice", "systems", "career", "工具", "产品", "项目档案"],
    reflection: ["reflection", "creative", "life", "wellbeing", "relationships", "interests"],
    sources: ["sources"],
  };
  for (const [expected, variants] of Object.entries(categories)) {
    assert.equal(isAsabaNoteCategory(expected), true);
    for (const category of variants) assert.equal(asabaNoteCategory({ ...note, category: ` ${category} ` }), expected);
  }
  assert.equal(asabaNoteCategory({ ...note, category: "learning", collection: "sources", branch: "待分类" }), "sources");
  assert.equal(asabaNoteCategory({ ...note, type: "外部资料", branch: "待分类" }), "sources");
  for (const category of ["", "uncategorized", "未分类", "未归类", "other"]) {
    assert.equal(asabaNoteCategory({ ...note, category }), "unclassified");
  }
  assert.equal(asabaNoteCategory({ ...note, category: "practice", branch: "待分类" }), "unclassified");
  assert.equal(isAsabaNoteCategory("unclassified"), false);
  const archivedSource = { ...note, collection: "sources", type: "外部资料" };
  assert.equal(asabaNoteCategory(withAsabaNoteCategory(archivedSource, "unclassified")), "unclassified");
  const reviewed = withAsabaNoteCategory(archivedSource, "practice");
  assert.equal(asabaNoteCategory(reviewed), "practice");
  assert.equal(reviewed.collection, "sources");
  assert.equal(reviewed.type, "外部资料");
});

test("suggested tags are trimmed, bounded and deduplicated using the existing spelling", () => {
  assert.deepEqual(normalizeAsabaNoteTags([" ros2 ", "ROS2", "", "字".repeat(27), "配 置", "第四个"], ["ROS2", "ros2"]),
    ["ROS2", "字".repeat(24), "配 置"]);
});

test("applying taxonomy preserves content and only fills a missing summary or a valid project link", () => {
  const note = { ...createNoteDraft(), body: "原文 ![图](attachment://fixture)", summary: "原摘要", projectId: "old", project: "旧关联" };
  const suggestion = { id: "note", category: "practice" as const, tags: ["排查"], projectId: "p", summary: "建议摘要" };
  const projects = [{ id: "p", title: "合成项目", status: "paused" as const, isDraft: false }];
  const result = applyNoteTaxonomy(note, suggestion, projects);
  assert.deepEqual(result, { ...note, category: "practice", branch: "已整理", tags: ["排查"], project: "合成项目", projectId: "p" });
  const absent = applyNoteTaxonomy({ ...note, summary: "" }, suggestion, []);
  assert.equal(absent.summary, "建议摘要");
  assert.equal(absent.projectId, "old");
});
