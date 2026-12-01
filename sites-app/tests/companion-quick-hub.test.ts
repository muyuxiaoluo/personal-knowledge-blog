import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { CompanionQuickHub } from "../desktop/companion/CompanionQuickHub";

test("companion keeps history hidden and clears only the reply for its own request", async (context) => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: "https://asaba.test" });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const container = dom.window.document.querySelector("#root")!;
  const root = createRoot(container);
  context.after(async () => {
    await act(async () => root.unmount());
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
  });

  const noOp = () => {};
  const noOpWrite = async () => {};
  const makeRun = (runId: string, title: string) => ({
    runId, input: title, assistantText: "", status: "completed" as const, createdAt: "", updatedAt: "", error: null,
    cards: [{
      type: "project_proposal" as const, id: runId, title, summary: title, confirmed: false,
      payload: { mode: "update_checkpoint" as const, projectId: "p", checkpoint: title },
    }],
  });
  const sent: string[] = [];
  const props: Parameters<typeof CompanionQuickHub>[0] = {
    expanded: true, layout: { petX: 0, petY: 0, bubbleX: 0, bubbleY: 0, tailY: 0, bubbleLeft: true }, panelRef: null,
    listening: false, onListening: noOp, notice: "", onNotice: noOp, onClose: noOp,
    hub: {
      busy: false, loaded: true, activeFocus: null, activeProjects: [], quickTasks: [],
      activitySummary: { enabled: true, application: "Code.exe", minutes: 32, recentWindowTitle: "本地笔记标题" },
      startFocus: noOpWrite, stopFocus: noOpWrite, completeTask: noOpWrite,
    },
    agent: {
      sessionId: "s", busy: false, confirmingIds: new Set<string>(),
      runs: [makeRun("old", "已有对话"), makeRun("local", "桌宠答复"), makeRun("unrelated", "主台后续答复")],
      sendRun: async (input: string) => { sent.push(input); return "local"; },
    } as Parameters<typeof CompanionQuickHub>[0]["agent"],
  };
  await act(async () => root.render(createElement(CompanionQuickHub, props)));
  const button = (label: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === label)!;
  assert.equal(container.querySelector('[aria-label="本轮答复"]'), null);
  await act(async () => button("同步断点").click());
  assert.equal(sent.length, 1);
  assert.match(sent[0], /本地窗口时间轴/);
  assert.doesNotMatch(sent[0], /本地笔记标题/);
  assert.match(container.textContent!, /桌宠答复/);
  assert.doesNotMatch(container.textContent!, /已有对话|主台后续答复/);
  await act(async () => button("收起清空").click());
  assert.equal(container.querySelector('[aria-label="本轮答复"]'), null);
  assert.ok(button("开始投入"));
});
