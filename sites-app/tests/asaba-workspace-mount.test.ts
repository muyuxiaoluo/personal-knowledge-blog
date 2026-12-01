import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { asabaAgentApi } from "../desktop/asabaAgentApi";
import { useAsabaAgent } from "../desktop/v2/useAsabaAgent";
import { useAsabaComposerMedia } from "../desktop/v2/useAsabaComposerMedia";
import { AsabaComposer } from "../desktop/v2/AsabaComposer";

test("workspace mounts persist per session, survive sending, restore from history and unmount explicitly; plus menu closes and restores focus", async (context) => {
  const dom = new JSDOM('<div id="root"></div><button id="outside">outside</button>', { url: "https://asaba.test", pretendToBeVisual: true });
  const mounts = new Map<string, string[]>();
  let picked: string | string[] = ["D:\\学习资料", "D:\\实验记录"];
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true, isTauri: true,
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  Object.defineProperty(dom.window.navigator, "userAgent", { value: "Windows" });
  Object.assign(dom.window, { __TAURI_INTERNALS__: { invoke: async (name: string, args: { options?: { directory?: boolean; title?: string } }) => {
    assert.equal(name, "plugin:dialog|open");
    assert.equal(args.options?.directory, true);
    assert.equal(args.options?.title, "选择供浅羽只读浏览的文件夹");
    return picked;
  } } });
  dom.window.localStorage.setItem("asaba.agent.session.v1", "a");
  context.mock.method(asabaAgentApi, "listen", async () => () => {});
  context.mock.method(asabaAgentApi, "listSessions", async () => []);
  context.mock.method(asabaAgentApi, "history", async (id: string) => ({ sessionId: id, workspaceFolders: mounts.get(id), runs: [] }));
  context.mock.method(asabaAgentApi, "setWorkspaceFolders", async (id: string, paths: string[]) => { mounts.set(id, paths); return paths; });
  const send = context.mock.method(asabaAgentApi, "send", async () => "run");
  const notices: string[] = [];
  const root = createRoot(dom.window.document.querySelector("#root")!);
  let provider = { apiBaseUrl: "https://api.deepseek.com", model: "deepseek-flash" };
  let agent!: ReturnType<typeof useAsabaAgent>;
  let media!: ReturnType<typeof useAsabaComposerMedia>;
  function Probe() {
    agent = useAsabaAgent({ provider });
    media = useAsabaComposerMedia(false, false, (message) => notices.push(message), agent.sessionId, agent);
    return createElement(AsabaComposer, { media, busy: false, listening: false, input: "", focusRequest: 0,
      canThinkDeeply: agent.canThinkDeeply, reasoningEffort: agent.reasoningEffort, onReasoningEffortChange: agent.setReasoningEffort,
      onInput() {}, onSend() {}, onCancel() {}, onVoice() {} });
  }
  context.after(async () => {
    await act(async () => root.unmount());
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  await act(async () => root.render(createElement(Probe)));
  const thinking = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="思考强度"]');
  const effortLabel = () => thinking()?.querySelector("span")?.textContent;
  assert.equal(agent.reasoningEffort, "low");
  assert.equal(effortLabel(), "思考：轻");
  await act(async () => thinking()!.click());
  const levels = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')];
  assert.deepEqual(levels.map((option) => option.querySelector("span")?.textContent), ["思考：关", "思考：轻", "思考：深", "思考：极限"]);
  assert.equal(levels[1].getAttribute("aria-selected"), "true");
  await act(async () => {
    levels[3].click();
    await new Promise<void>((resolve) => dom.window.requestAnimationFrame(() => resolve()));
  });
  assert.equal(effortLabel(), "思考：极限");
  const button = () => dom.window.document.querySelector<HTMLButtonElement>('[aria-label="添加附件或文件夹"]')!;
  await act(async () => button().click());
  assert.equal(button().getAttribute("aria-expanded"), "true");
  assert.equal(dom.window.document.querySelectorAll('[role="menuitem"]').length, 3);
  await act(async () => dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  assert.equal(dom.window.document.querySelector('[role="menu"]'), null);
  assert.equal(dom.window.document.activeElement?.tagName, "TEXTAREA");
  await act(async () => button().click());
  await act(async () => dom.window.document.querySelector("#outside")!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
  assert.equal(dom.window.document.querySelector('[role="menu"]'), null);
  await act(async () => button().click());
  await act(async () => (dom.window.document.querySelectorAll('[role="menuitem"]')[1] as HTMLButtonElement).click());
  assert.deepEqual(media.workspaceFolders, picked);
  assert.equal(dom.window.document.querySelectorAll(".asaba-v2-folder-chip").length, 2);
  assert.match(dom.window.document.querySelector(".asaba-v2-folder-chip")?.getAttribute("title") ?? "", /学习资料.*本会话只读/);
  assert.equal(dom.window.document.querySelector('[role="menu"]'), null);
  assert.equal(dom.window.document.activeElement?.tagName, "TEXTAREA");
  await act(async () => media.receiveScreen({ Ok: { path: "screen.png", preview: "", application: "fixture", windowTitle: "test" } }));
  assert.equal(media.files.length, 1);
  await act(async () => { media.clear(); await agent.send("看看进度", ["screen.png"]); });
  assert.equal(media.files.length, 0);
  assert.deepEqual(media.workspaceFolders, picked);
  assert.equal(send.mock.calls[0].arguments[3]?.workspaceFolder, "D:\\学习资料");
  assert.deepEqual(send.mock.calls[0].arguments[3]?.workspaceFolders, picked);
  assert.equal(send.mock.calls[0].arguments[3]?.reasoningEffort, "max");
  await act(async () => agent.selectSession("b"));
  assert.deepEqual(media.workspaceFolders, []);
  assert.equal(effortLabel(), "思考：轻");
  await act(async () => { await agent.send("使用默认思考档位"); });
  assert.equal(send.mock.calls[1].arguments[3]?.reasoningEffort, "low");
  picked = "D:\\另一个目录";
  await act(async () => media.pickFolder());
  assert.deepEqual(media.workspaceFolders, [picked]);
  await act(async () => agent.selectSession("a"));
  assert.deepEqual(media.workspaceFolders, ["D:\\学习资料", "D:\\实验记录"]);
  assert.equal(effortLabel(), "思考：极限");
  provider = { ...provider, apiBaseUrl: "https://example.com" };
  await act(async () => root.render(createElement(Probe)));
  assert.equal(thinking(), null);
  await act(async () => { await agent.send("使用兼容服务"); });
  assert.equal(send.mock.calls[2].arguments[3]?.reasoningEffort, undefined);
  await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="卸载文件夹 学习资料"]')!.click());
  assert.deepEqual(media.workspaceFolders, ["D:\\实验记录"]);
  assert.deepEqual(mounts.get("a"), ["D:\\实验记录"]);
  assert.deepEqual(mounts.get("b"), ["D:\\另一个目录"]);
  await act(async () => agent.reloadHistory());
  assert.deepEqual(media.workspaceFolders, ["D:\\实验记录"]);
  assert.deepEqual(notices, []);
});
