import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectLog } from "../app/project-types";
import { projectLogText, projectTimelineHistory } from "../desktop/v2/asabaProjectLogs";

test("goal revisions distinguish the previous and new goals", () => {
  const body = JSON.stringify({ before: "阅读文献", after: "整理研究问题" });
  assert.equal(projectLogText({ kind: "goal_revision", body }), "更新项目目标\n原目标：阅读文献\n新目标：整理研究问题");
  assert.equal(projectLogText({ kind: "goal_revision", body: '更新项目目标|{"before":"阅读文献","after":""}' }),
    "更新项目目标\n原目标：阅读文献\n新目标：未填写");
});

test("task progress renders a title, result and optional next focus with either delimiter", () => {
  const progress = { taskId: "task-1", title: "复现实验", result: "完成参数比较", nextFocus: "补写运行说明" };
  for (const separator of ["｜", "|"]) {
    const body = `行动推进${separator}${JSON.stringify(progress)}`;
    assert.equal(projectLogText({ kind: "task_progress", body }), "推进「复现实验」：完成参数比较\n下一步：补写运行说明");
  }
  const body = `行动推进|${JSON.stringify({ ...progress, nextFocus: undefined })}`;
  assert.equal(projectLogText({ kind: "general", body }), "推进「复现实验」：完成参数比较");
});

test("plan adjustments summarize manual and AI revisions, including unchanged titles", () => {
  const manual = { trigger: "手动调整项目节点", accepted: { title: "交付初稿", dueDate: "2026-12-02" } };
  assert.equal(projectLogText({ kind: "plan_revision", body: `计划调整｜${JSON.stringify(manual)}` }),
    "手动调整项目节点\n里程碑：交付初稿\n日期：2026-12-02");

  const ai = {
    trigger: "压缩范围",
    before: { tasks: [{ id: "task-1", title: "验证数据" }] },
    accepted: { milestoneChanges: [{ title: "最小交付" }], taskChanges: [{ id: "task-1", title: null }] },
  };
  assert.equal(projectLogText({ kind: "plan_revision", body: `计划调整|${JSON.stringify(ai)}` }),
    "压缩范围\n里程碑：最小交付\n行动：验证数据");
});

test("mainline revisions summarize affected milestones and count detached actions", () => {
  const route = {
    trigger: "重新梳理｜保留已完成项",
    accepted: { summary: "先复现结果", nodes: [{ action: "keep", title: "背景阅读" }, { action: "create", title: "实验复现" }] },
    detachedTaskIds: ["task-1", "task-2"],
  };
  assert.equal(projectLogText({ kind: "plan_revision", body: `主线规划｜${JSON.stringify(route)}` }),
    "重新梳理｜保留已完成项\n先复现结果\n里程碑：实验复现\n2 项行动已解除里程碑关联");
});

test("unknown or damaged JSON falls back to a readable label and prose stays intact", () => {
  assert.equal(projectLogText({ kind: "task_progress", body: '行动推进｜{"result":' }), "行动推进");
  assert.equal(projectLogText({ kind: "general", body: '旧版同步 | {broken' }), "旧版同步");
  assert.equal(projectLogText({ kind: "continuation", body: '旧版记录 {"raw":"data"}' }), "旧版记录");
  assert.equal(projectLogText({ kind: "goal_revision", body: '{"before":' }), "更新项目目标");
  assert.equal(projectLogText({ kind: "general", body: "记录 {占位符} 的用途" }), "记录 {占位符} 的用途");
});

test("continuation records show the note without the internal target identifier", () => {
  assert.equal(projectLogText({ kind: "continuation", body: "接续点｜task-1｜验证数据｜从上一版样本继续｜先复核缺失值" }),
    "从上一版样本继续｜先复核缺失值");
});

test("timeline hides system adjustments and limits recent history until expanded", () => {
  const entries = [
    ["plan_revision", "手工调整"], ["general", "主线规划|{}"], ["general", "调整阶段：初稿"],
    ["general", "新增阶段：终稿"], ["general", "移除阶段：补充说明"], ["general", "完成阶段：资料整理"],
    ["continuation", "续作"], ["task_progress", "行动推进"], ["task_completed", "完成行动"],
    ["goal_revision", "更新目标"], ["general", "补充笔记"], ["general", "更早的补记"],
  ] as const;
  const logs = entries.map(([kind, body], index): ProjectLog => ({
    id: String(index), kind, body, projectId: "p", taskId: null, createdAt: `2026-11-${25 - index}`,
  }));
  assert.deepEqual(projectTimelineHistory(logs, false, false), {
    entries: logs.slice(5, 11), total: 7, systemCount: 5, canExpand: true,
  });
  assert.deepEqual(projectTimelineHistory(logs, false, true).entries, logs.slice(5));
  assert.deepEqual(projectTimelineHistory(logs, true, false).entries, logs.slice(0, 6));
  assert.deepEqual(projectTimelineHistory(logs, true, true).entries, logs);
  assert.equal(projectTimelineHistory(logs.slice(5, 11), false, false).canExpand, false);
});
