import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AsabaReasoningEffort, AsabaRepositoryWrite, AsabaRunUsage } from "../app/asaba-agent-types";
import { SqliteArticleRepository, type SqliteDatabase } from "../app/data/sqlite-article-repository";
import { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import { UniversalSyncRepository } from "../app/data/universal-sync-repository";
import { asabaAgentApi, persistAsabaAction } from "../desktop/asabaAgentApi";
import { AsabaUsageFooter } from "../desktop/v2/AsabaUsageFooter";

import { buildNoteDraft, noteDraftFields } from "../desktop/v2/asabaNoteDraft";
import { daysSince, projectProgressPrompt, upcomingProjectActions } from "../desktop/v2/asabaProjectList";
import type { Article } from "../app/types";
import type { ProjectSummary } from "../app/project-types";

test("Asaba passes the four official reasoning levels through Tauri IPC", async (context) => {
  const calls: (AsabaReasoningEffort | null)[] = [];
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI_INTERNALS__: { async invoke(command: string, args: { reasoningEffort: AsabaReasoningEffort | null }) {
      assert.equal(command, "asaba_agent_send");
      assert.equal("deepThinking" in args, false);
      calls.push(args.reasoningEffort);
      return "run";
    } } },
  });
  context.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const levels = ["none", "low", "high", "max"] as const;
  for (const reasoningEffort of levels) {
    await asabaAgentApi.send("session", "test", [], { model: "deepseek-flash", reasoningEffort });
  }
  await asabaAgentApi.send("session", "test", [], { model: "deepseek-v4-pro" });
  await asabaAgentApi.send("session", "test", [], { model: "other-model", reasoningEffort: "max" });
  assert.deepEqual(calls, [...levels, "none", null]);
});

test("run usage labels the chosen effort and falls back to the legacy boolean", () => {
  const usage: AsabaRunUsage = {
    model: "deepseek-flash", deepThinking: false, apiCalls: 2,
    promptTokens: 1200, cacheHitTokens: 900, completionTokens: 110, totalTokens: 1310,
  };
  const footer = (value?: AsabaRunUsage) => renderToStaticMarkup(createElement(AsabaUsageFooter, { usage: value }));
  assert.equal(footer(), "");
  assert.doesNotMatch(footer(usage), /思考/);
  assert.doesNotMatch(footer({ ...usage, deepThinking: true, reasoningEffort: "none" }), /思考/);
  assert.match(footer({ ...usage, deepThinking: true }), /deepseek-flash（思考：深）/);
  for (const [reasoningEffort, label] of [["low", "轻"], ["high", "深"], ["max", "极限"]] as const) {
    assert.ok(footer({ ...usage, deepThinking: true, reasoningEffort })
      .includes(`deepseek-flash（思考：${label}） · 2 次请求 · 输入 1.2k（缓存 75%） · 输出 110`));
  }
});

test("run usage opens per-request cache and tool details only when calls are available", () => {
  const usage: AsabaRunUsage = {
    model: "deepseek-flash", deepThinking: false, apiCalls: 2,
    promptTokens: 6000, completionTokens: 150, totalTokens: 6150,
  };
  const render = (value: AsabaRunUsage) => renderToStaticMarkup(createElement(AsabaUsageFooter, { usage: value }));
  const dom = new JSDOM(render(usage));
  try {
    const { document } = dom.window;
    assert.equal(document.querySelector("summary"), null);
    const summaryText = document.querySelector("footer")!.textContent;
    document.body.innerHTML = render({ ...usage, calls: [] });
    assert.equal(document.querySelector("summary"), null);
    document.body.innerHTML = render({
      ...usage,
      calls: [
        {
          round: 1, promptTokens: 5900, cacheHitTokens: 4840, completionTokens: 100, totalTokens: 6000,
          tools: ["query_projects", "read_folder_file"], toolResultChars: 2430,
        },
        { round: 2, promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      ],
    });
    const details = document.querySelector("details")!;
    const summary = details.querySelector("summary")!;
    assert.equal(summary.textContent, summaryText);
    assert.equal(details.open, false);
    summary.click();
    assert.equal(details.open, true);
    assert.deepEqual([...details.querySelectorAll("li")].map((item) => item.textContent), [
      "#1 · 输入 5.9k · 命中 82%（未命中 1.1k） · 输出 100 · query_projects、read_folder_file（返回 2.4k 字）",
      "#2 · 输入 100 · 输出 50",
    ]);
    summary.click();
    assert.equal(details.open, false);
  } finally {
    dom.window.close();
  }
});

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
    { ...project("maintenance", "active", "2026-11-20"), workspaceKind: "maintenance" },
  ], "2026-11-22");
  assert.deepEqual(queue.map(({ project, dueToday }) => [project.id, dueToday]), [
    ["today", true], ["later", false], ["unscheduled", false],
  ]);
  assert.match(projectProgressPrompt(queue[0].project, "folder"), /项目 ID：today/);
  assert.match(projectProgressPrompt(queue[0].project, "folder"), /只读巡检/);
  assert.match(projectProgressPrompt(queue[0].project, "resume"), /先问我两三个小问题/);
  assert.match(projectProgressPrompt(queue[0].project, "inspect"), /只读日志和隐患排查/);
  assert.equal(daysSince("2026-11-12T00:00:00Z", Date.parse("2026-11-22T00:00:00Z")), 10);
  assert.equal(daysSince(null), null);
});

async function fixture(clock?: () => Date) {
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
  const projects = new SqliteProjectRepository(database, { seedProjects: [], clock });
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

test("maintenance proposals create direct workspaces with no milestones", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, { ...project, operation: {
    type: "project", expectedProjectUpdatedAt: null, change: {
      mode: "new_project", workspaceKind: "maintenance", projectTitle: "机器人运维",
      outcome: "维持机器人服务可用", actionTitle: "读今天的日志", milestones: ["不要保存的阶段"],
    },
  } });
  const saved = (await repositories.projects.get(project.persistedRef.id))!;
  assert.equal(saved.project.workspaceKind, "maintenance");
  assert.equal(saved.project.planningMode, "direct");
  assert.deepEqual(saved.milestones, []);
  assert.deepEqual(saved.tasks.map(({ title, milestoneId }) => [title, milestoneId]), [["读今天的日志", null]]);
});

test("new project binds its mounted directory after commit and binding failure preserves creation", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  assert.equal(project.operation.type, "project");
  if (project.operation.type !== "project" || project.operation.change.mode !== "new_project") return;
  const mounted: AsabaRepositoryWrite = { ...project, operation: { ...project.operation, change: { ...project.operation.change, boundFolder: "D:\\学习资料" } } };
  const calls: string[][] = [];
  await persistAsabaAction(repositories, mounted, { bindRepository: async (id, path) => {
    assert.ok(await repositories.projects.get(id), "project must exist before binding");
    calls.push([id, path]); return path;
  } });
  assert.deepEqual(calls, [[project.persistedRef.id, "D:\\学习资料"]]);
  const warnings: string[] = [];
  const ref = await persistAsabaAction(repositories, mounted, {
    bindRepository: async () => { throw new Error("目录已移走"); }, onNotice: (message) => warnings.push(message),
  });
  assert.deepEqual(ref, { persistedRef: project.persistedRef });
  assert.ok(await repositories.projects.get(ref.persistedRef.id));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM projects WHERE id=?").get(ref.persistedRef.id)?.n, 1);
  assert.match(warnings[0], /项目已创建.*绑定失败.*目录已移走/);
});

test("binding failure is surfaced while confirmAndApply still marks the created project committed", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  if (project.operation.type !== "project" || project.operation.change.mode !== "new_project") return;
  const mounted = { ...project, operation: { ...project.operation, change: { ...project.operation.change, boundFolder: "D:\\study" } } };
  const commands: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: { invoke: async (command: string) => {
    commands.push(command);
    if (command === "asaba_agent_confirm_action") return mounted;
    if (command === "asaba_bind_repository") throw new Error("目录不可用");
    assert.equal(command, "asaba_agent_mark_action_committed");
    assert.ok(await repositories.projects.get(project.persistedRef.id));
  } } } });
  context.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const result = await asabaAgentApi.confirmAndApply(repositories, project.actionId);
  assert.equal(result.kind, "already_committed");
  assert.ok("warning" in result && /项目已创建.*绑定失败/.test(result.warning ?? ""));
  assert.deepEqual(commands, ["asaba_agent_confirm_action", "asaba_bind_repository", "asaba_agent_mark_action_committed"]);
});

test("project rename retains old note links and a stale overview edit preserves the checkpoint", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, project);
  const id = project.persistedRef.id;
  const { project: original } = (await repositories.projects.get(id))!;
  const draft = buildNoteDraft(null, { title: "历史笔记", body: "原有内容", tags: "", projectId: "" }, []);
  const legacyNote = await repositories.articles.save({ ...draft, project: original.title });
  assert.deepEqual((await repositories.articles.listProjectArticleSummaries(id, original.title)).map(({ id }) => id), [legacyNote.id]);

  await repositories.projects.updateWorkspaceFields(id, { title: "修改后的项目" }, original.updatedAt);
  await repositories.projects.updateWorkspaceCheckpoint({ projectId: id, checkpoint: "复查第一阶段" },
    (await repositories.projects.get(id))!.project.updatedAt);
  await assert.rejects(repositories.projects.updateWorkspaceFields(id, { outcome: "过期的简介" }, original.updatedAt), /项目已变化/);
  const { project: current } = (await repositories.projects.get(id))!;
  await repositories.projects.updateWorkspaceFields(id, { outcome: "更新后的目标" }, current.updatedAt);

  const linked = await repositories.articles.get(legacyNote.id);
  assert.equal(linked?.project, "修改后的项目");
  assert.equal(linked?.body, legacyNote.body);
  assert.deepEqual((await repositories.articles.listProjectArticleSummaries(id)).map(({ id }) => id), [legacyNote.id]);
  const after = (await repositories.projects.get(id))!;
  assert.equal(after.project.outcome, "更新后的目标");
  assert.equal(after.project.checkpoint, "复查第一阶段");
  assert.deepEqual(after.logs.filter(({ kind }) => kind === "goal_revision").map(({ body }) => JSON.parse(body)), [
    { before: original.outcome, after: "更新后的目标" },
  ]);
});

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

test("confirmed note and curated plans persist category, tags and project metadata", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, project);
  const projectId = project.persistedRef.id;
  const curated = note.operation.type === "save_note" ? { ...note.operation, category: "sources" as const } : null;
  assert.ok(curated);
  await persistAsabaAction(repositories, { ...note, operation: curated });
  const categoryCard: AsabaRepositoryWrite = {
    ...note,
    actionId: "practice",
    persistedRef: { type: "note", id: "notes/asaba-practice" },
    operation: { ...curated, category: "practice", tags: ["ROS2", "配置"], projectId },
  };
  await persistAsabaAction(repositories, categoryCard);
  const saved = await repositories.articles.get(categoryCard.persistedRef.id);
  assert.deepEqual([saved?.category, saved?.branch, saved?.tags, saved?.projectId, saved?.project],
    ["practice", "已整理", ["ROS2", "配置"], projectId, "验证立项"]);
  assert.deepEqual((await repositories.articles.listSummaries(20, 0, "", { view: "sources" })).map(({ id }) => id), [note.persistedRef.id]);
  assert.deepEqual(await repositories.articles.listSummaries(20, 0, "", { view: "unclassified" }), []);
  await repositories.projects.updateProjectStatus(projectId, "completed", "归档");
  await assert.rejects(persistAsabaAction(repositories, categoryCard), /关联项目不可用/);
});

test("Asaba project and action commits are atomic, idempotent and check the project revision", async (context) => {
  let clock = new Date("2026-11-26T08:00:00.000Z");
  const { sqlite, sync, repositories } = await fixture(() => clock);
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
  const receipt = await persistAsabaAction(repositories, action);
  assert.equal(receipt.projectUpdatedAt, "2026-11-26T08:00:00.001Z");
  clock = new Date("2026-11-26T09:00:00.000Z");
  await repositories.projects.updateWorkspaceFields(detail.project.id, { title: "手动更名" }, receipt.projectUpdatedAt);
  assert.deepEqual(await persistAsabaAction(repositories, action), receipt);
  const after = (await repositories.projects.get(detail.project.id))!;
  assert.equal(after.tasks.filter((task) => task.id === action.persistedRef.id).length, 1);
  assert.equal(after.tasks.find((task) => task.id === detail.tasks[0].id)?.status, "next");
  assert.equal(after.project.title, "手动更名");
  assert.equal(after.project.updatedAt, clock.toISOString());
});

test("rapid same-turn confirmations await the previous receipt and relay each exact SQLite revision", async (context) => {
  const now = "2026-11-26T08:00:00.000Z";
  const { sqlite, repositories } = await fixture(() => new Date(now));
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, project);
  const projectId = project.persistedRef.id;
  const cards = new Map<string, AsabaRepositoryWrite>(["one", "checkpoint", "two", "manual-conflict"].map((actionId) => [
    actionId,
    {
      kind: "repository_write", actionId,
      persistedRef: actionId === "checkpoint" ? { type: "project", id: projectId } : { type: "task", id: `task-asaba-${actionId}` },
      operation: {
        type: "project", expectedProjectUpdatedAt: now,
        change: actionId === "checkpoint"
          ? { mode: "update_checkpoint", projectId, checkpoint: "确认项目进度" }
          : { mode: "add_action", projectId, actionTitle: actionId },
      },
    },
  ]));
  const commands: string[] = [];
  const revisions: string[] = [];
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI_INTERNALS__: { async invoke(command: string, args: { actionId: string; projectUpdatedAt?: string }) {
      commands.push(`${command}:${args.actionId}`);
      const card = cards.get(args.actionId)!;
      assert.equal(card.operation.type, "project");
      const expected = card.operation.expectedProjectUpdatedAt;
      const current = (await repositories.projects.get(projectId))!.project.updatedAt;
      if (command === "asaba_agent_confirm_action") {
        assert.equal(expected, current);
        if (args.actionId === "manual-conflict") {
          await repositories.projects.updateWorkspaceFields(projectId, { title: "手动编辑" }, current);
        }
        return structuredClone(card);
      }
      assert.equal(command, "asaba_agent_mark_action_committed");
      assert.equal(args.projectUpdatedAt, current);
      assert.ok(expected && current > expected);
      // Delay the first receipt so an unqueued confirmation would see the stale proposal.
      await new Promise((resolve) => setImmediate(resolve));
      revisions.push(current);
      cards.delete(args.actionId);
      for (const sibling of cards.values()) {
        if (sibling.operation.type === "project") sibling.operation.expectedProjectUpdatedAt = current;
      }
    } } },
  });
  context.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const ids = ["one", "checkpoint", "two"];
  const results = await Promise.all(ids.map((id) => asabaAgentApi.confirmAndApply(repositories, id)));
  assert.ok(results.every(({ kind }) => kind === "already_committed"));
  assert.deepEqual(commands, ids.flatMap((id) => [`asaba_agent_confirm_action:${id}`, `asaba_agent_mark_action_committed:${id}`]));
  assert.deepEqual(revisions, [1, 2, 3].map((step) => new Date(Date.parse(now) + step).toISOString()));
  const after = (await repositories.projects.get(projectId))!;
  assert.equal(after.project.checkpoint, "确认项目进度");
  assert.deepEqual(after.tasks.filter(({ title }) => title === "one" || title === "two").map(({ title }) => title), ["one", "two"]);

  await assert.rejects(asabaAgentApi.confirmAndApply(repositories, "manual-conflict"), /项目或行动已有变化/);
  assert.equal(commands.at(-1), "asaba_agent_confirm_action:manual-conflict");
  assert.equal((await repositories.projects.get(projectId))!.project.title, "手动编辑");
  assert.equal(sqlite.prepare("SELECT 1 FROM app_meta WHERE key='asaba_agent_action:manual-conflict'").get(), undefined);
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

test("a checkpoint confirmation atomically updates the maintenance project, log, optional action and receipt", async (context) => {
  const { sqlite, repositories, sync } = await fixture();
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, project);
  const { project: original } = (await repositories.projects.get(project.persistedRef.id))!;
  await repositories.projects.updateWorkspaceFields(original.id, { workspaceKind: "maintenance", mountedDocs: ["docs/本机样稿.md"], runbook: [
    { id: "local", label: "本机指令", command: "private-fixture-command", privateOnly: true },
  ] }, original.updatedAt);
  const before = (await repositories.projects.get(original.id))!;
  const request: AsabaRepositoryWrite = {
    kind: "repository_write", actionId: "inspection", persistedRef: { type: "project", id: original.id },
    operation: { type: "project", expectedProjectUpdatedAt: "stale", change: {
      mode: "update_checkpoint", projectId: original.id, checkpoint: "发现两处超时，已确认配置范围", actionTitle: "复查连接超时", markChecked: true,
    } },
  };
  await assert.rejects(persistAsabaAction(repositories, request), /项目已变化/);
  assert.equal(sqlite.prepare("SELECT value FROM app_meta WHERE key='asaba_agent_action:inspection'").get(), undefined);
  request.operation.expectedProjectUpdatedAt = before.project.updatedAt;

  sqlite.exec("CREATE TRIGGER reject_inspection_log BEFORE INSERT ON project_logs BEGIN SELECT RAISE(ABORT, 'failure'); END");
  await assert.rejects(persistAsabaAction(repositories, request), /保存项目断点或巡检结论失败/);
  assert.equal(sqlite.prepare("SELECT value FROM app_meta WHERE key='asaba_agent_action:inspection'").get(), undefined);
  assert.equal((await repositories.projects.get(original.id))!.project.lastCheckedAt, null);
  sqlite.exec("DROP TRIGGER reject_inspection_log");

  await Promise.all([persistAsabaAction(repositories, request), persistAsabaAction(repositories, request)]);
  const after = (await repositories.projects.get(original.id))!;
  assert.equal(after.project.checkpoint, "发现两处超时，已确认配置范围");
  assert.ok(after.project.lastCheckedAt);
  assert.notEqual(after.project.updatedAt, before.project.updatedAt);
  assert.equal(after.tasks.filter((task) => task.title === "复查连接超时").length, 1);
  assert.equal(after.logs.filter((log) => log.body === "记录巡检结论：发现两处超时，已确认配置范围").length, 1);
  assert.equal(after.milestones.length, before.milestones.length);
  assert.ok(!JSON.stringify(await sync.listPending()).includes("private-fixture-command"));
  assert.ok(!JSON.stringify(await sync.listPending()).includes("本机样稿.md"));
  assert.deepEqual(JSON.parse(String(sqlite.prepare("SELECT value FROM app_meta WHERE key='asaba_agent_action:inspection'").get()?.value)), request.persistedRef);
});

test("project update confirmation rolls back as a unit and appends stages once on retry", async (context) => {
  const { sqlite, repositories } = await fixture();
  context.after(() => sqlite.close());
  await persistAsabaAction(repositories, project);
  const projectId = project.persistedRef.id;
  const before = (await repositories.projects.get(projectId))!;
  const request: AsabaRepositoryWrite = {
    kind: "repository_write", actionId: "revise-project", persistedRef: { type: "project", id: projectId },
    operation: { type: "project", expectedProjectUpdatedAt: "stale", change: {
      mode: "update_project", projectId, projectTitle: "新的名称", outcome: "新的目标", addMilestones: ["新阶段一", "新阶段二"],
    } },
  };
  await assert.rejects(persistAsabaAction(repositories, request), /项目已变化/);
  request.operation.expectedProjectUpdatedAt = before.project.updatedAt;
  sqlite.exec("CREATE TRIGGER reject_update_log BEFORE INSERT ON project_logs WHEN NEW.kind='plan_revision' BEGIN SELECT RAISE(ABORT, 'failure'); END");
  await assert.rejects(persistAsabaAction(repositories, request), /保存项目修改建议失败/);
  assert.equal(sqlite.prepare("SELECT value FROM app_meta WHERE key='asaba_agent_action:revise-project'").get(), undefined);
  const rolledBack = (await repositories.projects.get(projectId))!;
  assert.equal(rolledBack.project.title, before.project.title);
  assert.deepEqual(rolledBack.milestones, before.milestones);
  sqlite.exec("DROP TRIGGER reject_update_log");
  const first = await persistAsabaAction(repositories, request);
  assert.deepEqual(await persistAsabaAction(repositories, request), first);
  const after = (await repositories.projects.get(projectId))!;
  assert.deepEqual([after.project.title, after.project.outcome, after.project.updatedAt], ["新的名称", "新的目标", first.projectUpdatedAt]);
  assert.deepEqual(after.milestones.slice(0, before.milestones.length), before.milestones);
  const stages = after.milestones.slice(before.milestones.length);
  assert.deepEqual(stages.map(({ id }) => id), ["ms-asaba-revise-project-0", "ms-asaba-revise-project-1"]);
  assert.deepEqual(stages.map(({ status }) => status), [before.milestones.some(({ status }) => status === "current") ? "planned" : "current", "planned"]);
  assert.equal(after.project.planningMode, before.project.planningMode === "direct" ? "staged" : before.project.planningMode);
  const goalLog = after.logs.find(({ kind }) => kind === "goal_revision")!;
  assert.deepEqual(JSON.parse(goalLog.body), { before: before.project.outcome, after: "新的目标" });
  assert.equal(after.logs.filter(({ kind, body }) => kind === "plan_revision" && body === "新增阶段：新阶段一、新阶段二").length, 1);
});
