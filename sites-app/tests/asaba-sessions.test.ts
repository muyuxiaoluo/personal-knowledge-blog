import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AgentSessionSummary, AgentSessionView, AsabaAgentEvent } from "../app/asaba-agent-types";
import { asabaAgentApi } from "../desktop/asabaAgentApi";
import { applySessionDelta, emptySessionFeed, mergeSessionHistory, routeAgentEvent } from "../desktop/v2/asabaSessionFeed";
import { useAsabaAgent } from "../desktop/v2/useAsabaAgent";
import { useAsabaComposerInput } from "../desktop/v2/useAsabaComposerInput";

const now = "2026-11-24T12:00:00Z";
const storageKey = "asaba.agent.session.v1";
type Run = AgentSessionView["runs"][number];

function running(runId: string, assistantText = "", input = runId): Run {
  return { runId, input, assistantText, status: "running", createdAt: now, updatedAt: now, cards: [], error: null };
}

function delta(sessionId: string, runId: string, textOffset: number, text: string): Extract<AsabaAgentEvent, { kind: "delta" }> {
  return { kind: "delta", sessionId, runId, textOffset, text };
}

test("a live history snapshot catches up buffered deltas without splitting or repeating Unicode", () => {
  let feed = emptySessionFeed("a");
  const current = delta("a", "r", 3, "你好");
  feed = applySessionDelta(feed, current);
  assert.equal(applySessionDelta(feed, delta("b", "r", 0, "串流")), feed);
  assert.equal(mergeSessionHistory(feed, { sessionId: "b", runs: [running("r", "其它")] }), feed);

  feed = mergeSessionHistory(feed, { sessionId: "a", runs: [running("r", "甲🙂你")] });
  assert.equal(feed.runs[0].assistantText, "甲🙂你好");
  assert.equal(feed.pending.length, 0);
  assert.equal(applySessionDelta(feed, current), feed);
  feed = mergeSessionHistory(feed, { sessionId: "a", runs: [running("r", "甲🙂")] });
  assert.equal(feed.runs[0].assistantText, "甲🙂你好");

  const failed = { ...feed.runs[0], status: "failed" as const, error: "断流" };
  feed = mergeSessionHistory(feed, { sessionId: "a", runs: [failed] });
  assert.equal(feed.runs[0].error, "断流");
  assert.equal(applySessionDelta(feed, delta("a", "r", 5, "过期片段")), feed);
});

test("every event is scoped and only terminal events refresh the background session list", () => {
  const events: AsabaAgentEvent[] = [
    { kind: "state", mood: "searching", statusText: "正在搜索", sessionId: "a", runId: "r" },
    { kind: "tool_activity", tool: "query_projects", label: "查询项目", done: false, sessionId: "a", runId: "r" },
    delta("a", "r", 0, "正文"),
    { kind: "action_card", card: { type: "note_proposal", id: "card", title: "笔记", markdown: "内容", confirmed: false }, sessionId: "a", runId: "r" },
    { kind: "worker_progress", jobId: "job", state: "running", summary: "正在处理", sessionId: "a" },
    { kind: "done", sessionId: "a", runId: "r" },
    { kind: "error", sessionId: "a", runId: "r", message: "失败" },
  ];
  for (const event of events) assert.equal(routeAgentEvent(event, "a"), "current");
  assert.deepEqual(events.map((event) => routeAgentEvent(event, "b")), [
    "ignore", "ignore", "ignore", "ignore", "ignore", "refresh", "refresh",
  ]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => { resolve = ok; });
  return { promise, resolve };
}

test("main and companion switch together while runs remain independent, and project sessions are reused", async (context) => {
  const dom = new JSDOM('<div id="main"></div><div id="companion"></div>', { url: "https://asaba.test" });
  const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.localStorage.setItem(storageKey, "a");
  const mainRoot = createRoot(dom.window.document.querySelector("#main")!);
  const companionRoot = createRoot(dom.window.document.querySelector("#companion")!);
  context.after(async () => {
    await act(async () => { mainRoot.unmount(); companionRoot.unmount(); });
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });

  const listeners = new Set<(event: AsabaAgentEvent) => void>();
  const publish = (event: AsabaAgentEvent) => listeners.forEach((listen) => listen(event));
  const history = new Map<string, Run[]>([["a", [running("run-a", "甲")]]]);
  const metadata = new Map<string, Pick<AgentSessionSummary, "title" | "projectId" | "projectTitle">>();
  let delayedA: Promise<AgentSessionView> | undefined;
  const readList = context.mock.method(asabaAgentApi, "listSessions", async () => {
    return Array.from(history, ([sessionId, runs]): AgentSessionSummary => ({
      sessionId, ...metadata.get(sessionId) ?? { title: sessionId, projectId: null, projectTitle: null },
      turnCount: runs.length, running: runs.some((run) => run.status === "running"),
      createdAt: now, updatedAt: now, preview: "",
    })).reverse();
  });
  context.mock.method(asabaAgentApi, "listen", async (handler: (event: AsabaAgentEvent) => void) => {
    listeners.add(handler);
    return () => { listeners.delete(handler); };
  });
  context.mock.method(asabaAgentApi, "history", async (id: string) => {
    if (id === "a" && delayedA) return delayedA;
    return { sessionId: id, runs: structuredClone(history.get(id) ?? []) };
  });
  const send = context.mock.method(asabaAgentApi, "send", async (
    id: string, input: string, _attachments: readonly string[], options?: { projectId?: string; projectTitle?: string },
  ) => {
    const runs = history.get(id) ?? [];
    const runId = `${id}:${runs.length}`;
    history.set(id, [...runs, running(runId, "乙", input)]);
    if (options?.projectId) metadata.set(id, { title: input, projectId: options.projectId, projectTitle: options.projectTitle ?? null });
    publish({ kind: "state", sessionId: id, runId, mood: "thinking", statusText: "在写乙" });
    publish(delta(id, runId, 0, "乙"));
    return runId;
  });
  context.mock.method(asabaAgentApi, "renameSession", async (id: string, title: string) => {
    metadata.set(id, { projectId: null, projectTitle: null, ...metadata.get(id), title });
  });
  context.mock.method(asabaAgentApi, "deleteSession", async (id: string) => {
    history.delete(id);
    metadata.delete(id);
  });

  type Agent = ReturnType<typeof useAsabaAgent>;
  const agents = new Map<string, Agent>();
  const composers = new Map<string, ReturnType<typeof useAsabaComposerInput>>();
  function Probe({ id }: { id: string }) {
    const agent = useAsabaAgent();
    agents.set(id, agent);
    composers.set(id, useAsabaComposerInput(agent.sessionId));
    return null;
  }
  const main = () => agents.get("main")!;
  const companion = () => agents.get("companion")!;
  const input = () => composers.get("main")!;
  await act(async () => {
    mainRoot.render(createElement(Probe, { id: "main" }));
    companionRoot.render(createElement(Probe, { id: "companion" }));
  });
  assert.equal(main().busy, true);
  assert.equal(companion().runs[0].assistantText, "甲");
  await act(async () => input()[1]("甲的未发送草稿"));

  const stale = deferred<AgentSessionView>();
  delayedA = stale.promise;
  await act(async () => {
    void main().reloadHistory();
    main().selectSession("b");
    dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key: storageKey, newValue: "b" }));
  });
  assert.equal(main().busy, false);
  assert.equal(companion().sessionId, "b");
  assert.equal(input()[0], "");
  assert.equal(dom.window.localStorage.getItem(storageKey), "b");

  await act(async () => assert.equal(await main().send("乙的问题", [], "b"), true));
  assert.equal(main().busy, true);
  assert.equal(companion().runs[0].assistantText, "乙");
  assert.equal(main().sessions.filter(({ running }) => running).length, 2);
  const listsBefore = readList.mock.callCount();
  await act(async () => {
    publish(delta("a", "run-a", 1, "不应出现"));
    publish({ kind: "state", sessionId: "a", runId: "run-a", mood: "searching", statusText: "甲在查找" });
    publish({ kind: "tool_activity", sessionId: "a", runId: "run-a", tool: "web_search", label: "甲的工具", done: false });
    stale.resolve({ sessionId: "a", runs: [running("run-a", "上一份快照")] });
  });
  assert.equal(readList.mock.callCount(), listsBefore);
  assert.equal(main().runs[0].assistantText, "乙");
  assert.equal(main().mood, "thinking");
  assert.deepEqual(main().toolActivities, []);

  history.set("a", [{ ...running("run-a", "甲的最终正文"), status: "completed" }]);
  delayedA = undefined;
  await act(async () => publish({ kind: "done", sessionId: "a", runId: "run-a" }));
  assert.equal(main().sessions.find(({ sessionId }) => sessionId === "a")?.running, false);
  assert.equal(main().busy, true);
  await act(async () => main().selectSession("a"));
  assert.equal(main().runs[0].assistantText, "甲的最终正文");
  assert.equal(input()[0], "甲的未发送草稿");
  await act(async () => main().renameSession("a", "改过的名字"));
  assert.equal(main().sessions.find(({ sessionId }) => sessionId === "a")?.title, "改过的名字");
  await act(async () => main().deleteSession("a"));
  assert.equal(main().sessionId, "b");

  const project = { id: "paper", title: "实验项目" };
  await act(async () => {
    const id = main().openProjectSession(project);
    assert.equal(id, "project:paper");
    assert.equal(await main().send("看项目", [], id), true);
  });
  assert.deepEqual(send.mock.calls.at(-1)?.arguments, ["project:paper", "看项目", [], {
    projectId: "paper", projectTitle: "实验项目", workspaceFolder: null,
  }]);
  assert.equal(main().sessions.find(({ sessionId }) => sessionId === "project:paper")?.projectTitle, "实验项目");
  history.set("project:paper", [{ ...running("project:paper:0", "项目回复"), status: "completed" }]);
  await act(async () => publish({ kind: "done", sessionId: "project:paper", runId: "project:paper:0" }));
  await act(async () => input()[1]("旧项目未发送的内容"));
  const sentBefore = send.mock.callCount();
  const projectPrompt = "我想新建一个项目，目标大概是：";
  await act(async () => {
    const id = main().newSession();
    input()[1](projectPrompt, id);
  });
  assert.notEqual(main().sessionId, "project:paper");
  assert.equal(main().runs.length, 0);
  assert.equal(input()[0], projectPrompt);
  assert.equal(send.mock.callCount(), sentBefore);
  await act(async () => main().openProjectSession(project));
  assert.equal(input()[0], "旧项目未发送的内容");
  await act(async () => {
    const id = main().openProjectSession(project);
    assert.equal(await main().send("继续这个项目", [], id), true);
  });
  assert.equal(main().runs.length, 2);
  assert.equal(main().runs[0].assistantText, "项目回复");
});
