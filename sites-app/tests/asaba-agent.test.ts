import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AsabaRepositoryWrite } from "../app/asaba-agent-types";
import { SqliteArticleRepository, type SqliteDatabase } from "../app/data/sqlite-article-repository";
import { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import { UniversalSyncRepository } from "../app/data/universal-sync-repository";
import { asabaAgentApi, persistAsabaAction } from "../desktop/asabaAgentApi";

import { buildNoteDraft, noteDraftFields } from "../desktop/v2/asabaNoteDraft";
import { projectProgressPrompt, upcomingProjectActions } from "../desktop/v2/asabaProjectList";
import type { Article } from "../app/types";
import type { ProjectSummary } from "../app/project-types";

test("note drafts write through the repository and preserve existing identity, source, and linkage", async () => {
  const { repositories: { articles } } = await fixture();
  const projects = [{ id: "paper", title: "论文" }];
  const created = await articles.save(buildNoteDraft(null, {
    title: " 论文梳理 ", body: "第一章\n\n实验设计", tags: "论文, 实验，论文、分析", projectId: "paper",
  }, projects));
  assert.equal(created.title, "论文梳理");
  assert.equal(created.project, "论文");
  assert.deepEqual(created.tags, ["论文", "实验", "分析"]);
  assert.equal(created.summary, "第一章 实验设计");
  const original: Article = { ...created, collection: "sources", source: ["原始链接"], tags: ["带，逗号"] };
  const edited = buildNoteDraft(original, { ...noteDraftFields(original, projects), title: "论文进展" }, projects);
  assert.equal(edited.id, created.id);
  assert.equal(edited.collection, "sources");
  assert.deepEqual(edited.source, ["原始链接"]);
  assert.deepEqual(edited.tags, ["带，逗号"]);
  assert.equal(edited.storage?.version, created.storage.version);
  const saved = await articles.save(edited);
  assert.equal(saved.title, "论文进展");
  assert.equal(saved.projectId, "paper");
  assert.equal(saved.storage.version, created.storage.version + 1);
  await articles.remove(saved.id);
  assert.equal(await articles.get(saved.id), null);
});

test("project queue sorts due actions first and analysis identifies the exact project", () => {
  const project = (id: string, status: ProjectSummary["status"], dueDate: string, taskStatus = "next") => ({
    id, status, title: "重名项目", nextTask: { id: id + "-task", title: "复盘", status: taskStatus, dueDate },
  }) as ProjectSummary;
  const queue = upcomingProjectActions([
    project("later", "active", "2026-11-25"),
    project("paused", "paused", "2026-11-20"),
    project("waiting", "active", "2026-11-19", "waiting"),
    project("today", "active", "2026-11-22"),
    project("unscheduled", "active", ""),
  ], "2026-11-22");
  assert.deepEqual(queue.map(({ project, dueToday }) => [project.id, dueToday]), [
    ["today", true], ["later", false], ["unscheduled", false],
  ]);
  assert.match(projectProgressPrompt(queue[0].project, true), /项目 ID：today/);
  assert.match(projectProgressPrompt(queue[0].project, true), /只读巡检/);
});

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database: SqliteDatabase = {
    async execute(sql, values = []) {
      const result = sqlite.prepare(sql).run(...values);
      return { rowsAffected: Number(result.changes), lastInsertId: Number(result.lastInsertRowid) };
    },
    async select<T>(sql: string, values: Parameters<SqliteDatabase["select"]>[1] = []) {
      return sqlite.prepare(sql).all(...values) as T[];
    },
    async transaction(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        for (const statement of statements) sqlite.prepare(statement.sql).run(...(statement.bindValues ?? []));
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const articles = new SqliteArticleRepository(database, { deviceId: "fixture-device", seedArticles: [] });
  const projects = new SqliteProjectRepository(database, { seedProjects: [] });
  await articles.ready();
  await projects.ready();
  const sync = new UniversalSyncRepository(database);
  await sync.initialize();
  return { sqlite, sync, repositories: { articles, projects } };
}

const note: AsabaRepositoryWrite = {
  kind: "repository_write", actionId: "note-action",
  persistedRef: { type: "note", id: "notes/asaba-note-action" },
  operation: { type: "save_note", title: "精选归档", markdown: "这是一条待确认笔记", sources: ["https://example.org/source"] },
};

const project: AsabaRepositoryWrite = {
  kind: "repository_write", actionId: "project-action",
  persistedRef: { type: "project", id: "project-asaba-project-action" },
  operation: { type: "project", expectedProjectUpdatedAt: null, change: {
    mode: "new_project", projectTitle: "验证立项", outcome: "完成工作范围", actionTitle: "确认第一步",
    milestones: ["第一阶段", "第二阶段"],
  } },
};

test("Asaba note retries preserve the original version, index and synchronization", async (context) => {
  const { sqlite, sync, repositories } = await fixture();
  context.after(() => sqlite.close());
  const save = () => persistAsabaAction(repositories, note);
  const [first, second] = await Promise.all([save(), save()]);
  assert.deepEqual(first, second);
  const stored = await repositories.articles.get(note.persistedRef.id);
  assert.equal(stored?.storage.version, 1);
  assert.equal(stored?.storage.deviceId, "fixture-device");
  assert.equal(stored?.storage.syncStatus, "pending");
  assert.ok(stored?.source.includes("https://example.org/source"));
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM articles_fts WHERE id=?").get(note.persistedRef.id)?.count, 1);
  assert.equal((await sync.listPending()).filter((change) => change.id === note.persistedRef.id).length, 1);
  await repositories.articles.remove(note.persistedRef.id);
  await save();
  assert.equal(await repositories.articles.get(note.persistedRef.id), null);
});

test("Asaba project and action commits are atomic, idempotent and check the project revision", async (context) => {
  const { sqlite, sync, repositories } = await fixture();
  context.after(() => sqlite.close());
  await Promise.all([persistAsabaAction(repositories, project), persistAsabaAction(repositories, project)]);
  const detail = (await repositories.projects.get(project.persistedRef.id))!;
  assert.equal(detail.project.planningMode, "staged");
  assert.deepEqual(detail.milestones.map((item) => item.status), ["current", "planned"]);
  assert.equal(detail.tasks.length, 1);
  assert.equal(detail.tasks[0].milestoneId, detail.milestones[0].id);
  assert.ok((await sync.listPending()).some((change) => change.id === detail.project.id));
  const action: AsabaRepositoryWrite = {
    kind: "repository_write", actionId: "task-action",
    persistedRef: { type: "task", id: "task-asaba-task-action" },
    operation: { type: "project", expectedProjectUpdatedAt: "stale",
      change: { mode: "add_action", projectId: detail.project.id, actionTitle: "后续行动" } },
  };
  await assert.rejects(persistAsabaAction(repositories, action), /项目或行动已有变化/);
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM app_meta WHERE key=?").get("asaba_agent_action:task-action")?.count, 0);
  action.operation.expectedProjectUpdatedAt = detail.project.updatedAt;
  await persistAsabaAction(repositories, action);
  await persistAsabaAction(repositories, action);
  const after = (await repositories.projects.get(detail.project.id))!;
  assert.equal(after.tasks.filter((task) => task.id === action.persistedRef.id).length, 1);
  assert.equal(after.tasks.find((task) => task.id === detail.tasks[0].id)?.status, "next");
});

test("the client marks a card committed only after the repository succeeds", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  const commands: string[] = [];
  const invoke = async (command: string, parameters: Record<string, unknown>) => {
    commands.push(command);
    if (command === "asaba_agent_confirm_action") return note;
    assert.equal(command, "asaba_agent_mark_action_committed");
    assert.deepEqual(parameters.persistedRef, note.persistedRef);
    const stored = await repositories.articles.get(note.persistedRef.id);
    assert.equal(stored?.storage.version, 1);
    if (commands.length === 2) throw new Error("模拟回写中断");
  };
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
  context.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  await assert.rejects(asabaAgentApi.confirmAndApply(repositories, note.actionId), /模拟回写中断/);
  await asabaAgentApi.confirmAndApply(repositories, note.actionId);
  assert.deepEqual(commands, [
    "asaba_agent_confirm_action", "asaba_agent_mark_action_committed",
    "asaba_agent_confirm_action", "asaba_agent_mark_action_committed",
  ]);
});
