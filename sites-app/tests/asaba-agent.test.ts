import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AsabaRepositoryWrite } from "../app/asaba-agent-types";
import { SqliteArticleRepository, type SqliteDatabase } from "../app/data/sqlite-article-repository";
import { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import { UniversalSyncRepository } from "../app/data/universal-sync-repository";
import { asabaAgentApi, persistAsabaAction } from "../desktop/asabaAgentApi";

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
