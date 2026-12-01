import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AsabaHandoffSessionResult, AsabaRunUsage } from "../app/asaba-agent-types";
import { asabaAgentApi } from "../desktop/asabaAgentApi";
import { AsabaHandoffBanner, AsabaHandoffBrief } from "../desktop/v2/AsabaHandoffBanner";
import { ASABA_HANDOFF_SOFT_TOKENS, latestSessionContextTokens, shouldSuggestSessionHandoff } from "../desktop/v2/asabaSessionHandoff";
import type { AgentRunItem } from "../desktop/v2/asabaSessionFeed";
import { useAsabaAgent } from "../desktop/v2/useAsabaAgent";

const tokenUsage = (promptTokens: number) => ({ promptTokens, completionTokens: 1, totalTokens: promptTokens + 1 });
const usage = (total: number, apiCalls: number, last?: number): AsabaRunUsage => ({
  ...tokenUsage(total), model: "deepseek-flash", deepThinking: true, apiCalls,
  ...(last !== undefined && { calls: [{ round: 1, ...tokenUsage(90_000) }, { round: 2, ...tokenUsage(last) }] }),
});
const run = (runId: string, value?: AsabaRunUsage, status: AgentRunItem["status"] = "completed"): AgentRunItem => ({
  runId, input: "需求", assistantText: "结果", status, createdAt: "", updatedAt: "", error: null, cards: [], usage: value,
});

test("handoff uses the last single request, suggests at 100k and waits for another 50k after dismissal", () => {
  const under = run("under", usage(250_000, 2, ASABA_HANDOFF_SOFT_TOKENS - 1));
  const threshold = run("threshold", usage(200_000, 2, ASABA_HANDOFF_SOFT_TOKENS));
  const next = run("next", usage(300_000, 2));
  assert.equal(latestSessionContextTokens([]), 0);
  assert.equal(latestSessionContextTokens([run("no-usage")]), 0);
  assert.equal(latestSessionContextTokens([under]), 99_999);
  assert.equal(shouldSuggestSessionHandoff([under]), null);
  assert.deepEqual(shouldSuggestSessionHandoff([under, threshold]), { runId: "threshold", tokens: 100_000 });
  assert.equal(shouldSuggestSessionHandoff([threshold, run("working", usage(10, 1), "running")], 100_000), null);
  assert.equal(shouldSuggestSessionHandoff([threshold, run("larger", usage(149_999, 1))], 100_000), null);
  assert.deepEqual(shouldSuggestSessionHandoff([threshold, next], 100_000), { runId: "next", tokens: 150_000 });
  assert.equal(shouldSuggestSessionHandoff([next, run("larger", usage(199_999, 1))], 150_000), null);
  assert.deepEqual(shouldSuggestSessionHandoff([next, run("larger", usage(200_000, 1))], 150_000), { runId: "larger", tokens: 200_000 });
  assert.equal(latestSessionContextTokens([threshold, run("failed", usage(1, 1), "failed"), run("no-usage")]), 100_000);
  assert.equal(latestSessionContextTokens([run("legacy", { ...usage(41_000, 0), calls: [] })]), 41_000);
});

function fixture(context: TestContext) {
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
  return { root, container, storage: dom.window.localStorage };
}

test("handoff banner actions and brief support initial reading, folding and returning to the source", async (context) => {
  const { root, container } = fixture(context);
  const actions: string[] = [];
  const render = (handingOff: boolean, started: boolean, showSource = true) => createElement("div", null,
    createElement(AsabaHandoffBanner, {
      suggestion: { runId: "large", tokens: 102_130 }, handingOff,
      onHandoff: () => actions.push("handoff"), onDismiss: (id) => actions.push(id),
    }),
    createElement(AsabaHandoffBrief, {
      brief: "## 核心目标\n保留约束", started,
      onOpenSource: showSource ? () => actions.push("source") : undefined,
    }),
  );
  const click = async (name: string) => {
    const button = Array.from(container.querySelectorAll("button")).find((node) => node.textContent === name);
    assert.ok(button, name);
    await act(async () => button.click());
  };
  await act(async () => root.render(render(false, false)));
  assert.match(container.textContent!, /约 102k/);
  assert.match(container.querySelector("article")?.textContent ?? "", /承接自上一段对话.*保留约束/s);
  assert.equal(container.querySelector("details"), null);
  await click("整理精华并开启新对话");
  await click("暂不");
  await click("回看原对话");
  assert.deepEqual(actions, ["handoff", "large", "source"]);

  await act(async () => root.render(render(true, true)));
  assert.equal(container.querySelector('[role="status"]')?.textContent, "正在整理本对话精华…");
  assert.doesNotMatch(container.textContent!, /整理精华并开启新对话/);
  const details = container.querySelector("details")!;
  assert.equal(details.open, false);
  await act(async () => details.querySelector("summary")!.click());
  assert.equal(details.open, true);
  await click("回看原对话");
  await act(async () => root.render(render(false, true, false)));
  assert.doesNotMatch(container.textContent!, /回看原对话/);
});

test("handoff locks repeat requests and sending, switches only after success and restores session metadata", async (context) => {
  const { root, storage } = fixture(context);
  const source = "original";
  const destination = "continued";
  const folder = "D:\\学习资料";
  storage.setItem("asaba.agent.session.v1", source);
  context.mock.method(asabaAgentApi, "listen", async () => () => {});
  context.mock.method(asabaAgentApi, "listSessions", async () => []);
  context.mock.method(asabaAgentApi, "history", async (sessionId: string) => sessionId === destination
    ? { sessionId, workspaceFolder: folder, handoffBrief: "## 已确认约束", sourceSessionId: source, runs: [] }
    : { sessionId, runs: [run("a"), run("b", usage(102_000, 1))] });
  const send = context.mock.method(asabaAgentApi, "send", async () => "run");
  let resolveHandoff!: (result: AsabaHandoffSessionResult) => void;
  const handoff = context.mock.method(asabaAgentApi, "handoffSession", async () => {
    if (handoff.mock.callCount() === 0) throw new Error("服务商不可用");
    return new Promise<AsabaHandoffSessionResult>((resolve) => { resolveHandoff = resolve; });
  });
  const notices: string[] = [];
  let agent!: ReturnType<typeof useAsabaAgent>;
  function Probe() {
    agent = useAsabaAgent({
      provider: { apiBaseUrl: "https://api.deepseek.com", model: "deepseek-flash" },
      onNotice: (notice) => notices.push(notice),
    });
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  assert.equal(agent.handoffSuggestion?.runId, "b");
  await act(async () => agent.dismissHandoffSuggestion("b"));
  assert.equal(agent.handoffSuggestion, null);
  await act(async () => { assert.equal(await agent.handoffSession(), false); });
  assert.equal(agent.sessionId, source);
  assert.equal(agent.error, "服务商不可用");
  await act(async () => agent.setReasoningEffort("max"));
  let request!: Promise<boolean>;
  await act(async () => { request = agent.handoffSession(); });
  assert.equal(agent.handingOff, true);
  assert.equal(await agent.handoffSession(), false);
  assert.equal(await agent.send("暂不能发送"), false);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(handoff.mock.callCount(), 2);
  await act(async () => {
    resolveHandoff({ sessionId: destination, title: "原对话（续）", handoffBrief: "## 已确认约束", sourceSessionId: source,
      workspaceFolder: folder, projectId: "project", projectTitle: "原项目" });
    assert.equal(await request, true);
  });
  assert.equal(agent.handingOff, false);
  assert.equal(agent.sessionId, destination);
  assert.equal(agent.runs.length, 0);
  assert.equal(agent.handoffBrief, "## 已确认约束");
  assert.equal(agent.sourceSessionId, source);
  assert.equal(agent.workspaceFolder, folder);
  assert.equal(agent.reasoningEffort, "max");
  assert.match(notices[0], /原对话保留/);
  await act(async () => { assert.equal(await agent.send("继续"), true); });
  assert.deepEqual(send.mock.calls[0].arguments[3], {
    projectId: "project", projectTitle: "原项目", workspaceFolder: folder, reasoningEffort: "max",
  });
  await act(async () => agent.selectSession(source));
  assert.equal(agent.handoffBrief, undefined);
  assert.equal(agent.sourceSessionId, undefined);
  assert.equal(agent.handoffSuggestion, null);
});
