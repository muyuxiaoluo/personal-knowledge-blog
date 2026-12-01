import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { initialProjectSeeds } from "../app/data/project-seeds";
import type { ProjectLog, ProjectWorkspaceKind } from "../app/project-types";
import { ConfirmDialogProvider } from "../desktop/DesktopControls";
import AsabaProjectPanel from "../desktop/v2/AsabaProjectPanel";
import { lastCheckpointSyncAt, projectDocSyncPrompt } from "../desktop/v2/asabaProjectList";
import { cleanCheckpointText } from "../desktop/v2/asabaProjectText";

test("checkpoint text and document sync use the latest checkpoint log and name the changed paths", () => {
  const project = { id: "p", title: "机器人", updatedAt: "2026-11-27T00:00:00Z" };
  const log = { id: "l", projectId: "p", taskId: null, kind: "general", createdAt: "2026-11-26T00:00:00Z" } as const;
  const logs: ProjectLog[] = [
    { ...log, body: "其他记录", createdAt: project.updatedAt },
    { ...log, body: "记录巡检结论：先核对版本" },
    { ...log, body: "更新项目断点：旧版", createdAt: "2026-11-25T00:00:00Z" },
  ];
  assert.equal(lastCheckpointSyncAt(project, logs), log.createdAt);
  assert.equal(lastCheckpointSyncAt(project, logs.slice(0, 1)), project.updatedAt);
  assert.equal(cleanCheckpointText(" 当前断点： 最近巡检结论: 已写好。\n 下次先核对。 "), "已写好。\n 下次先核对。");
  const prompt = projectDocSyncPrompt(project, ["docs/进度.md", "旧记录.markdown"], ["docs/进度.md"]);
  assert.match(prompt, /项目 ID：p.*read_folder_file.*query_projects.*update_checkpoint/);
  assert.match(prompt, /"docs\/进度.md"（刚更新）\n- "旧记录.markdown"$/);
});

test("switching an open project replaces both sections and restores existing milestones when switching back", async (context) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://asaba.test" });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  context.after(async () => {
    await act(async () => root.unmount());
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  const seed = initialProjectSeeds.find(({ project }) => project.id === "project-research-direction")!;
  type PanelProps = ComponentProps<typeof AsabaProjectPanel>;
  const empty = () => {};
  async function sections(workspaceKind: ProjectWorkspaceKind) {
    const panel = createElement(AsabaProjectPanel, {
      detail: { ...seed, project: { ...seed.project, workspaceKind }, proposals: [], accumulations: [] },
      repository: {} as PanelProps["repository"],
      articles: { listProjectArticleSummaries: async () => [] } as unknown as PanelProps["articles"],
      lastProgressAt: "", revision: 0, folders: [], agentBusy: false, onOpenNote: empty,
      onChange: empty, onFolderChange: empty, onAsk: empty, onChat: empty, onClose: empty, onNotice: empty,
    });
    await act(async () => root.render(createElement(ConfirmDialogProvider, { children: panel })));
    const titles = Array.from(container.querySelectorAll("h2"), (element) => element.textContent);
    return titles.filter((title) => ["目标与当前断点", "待办行动", "里程碑", "运行速览", "想法与待改池", "常用指令与运维备忘"].includes(title ?? ""));
  }
  assert.deepEqual(await sections("goal"), ["目标与当前断点", "待办行动", "里程碑"]);
  assert.deepEqual(await sections("maintenance"), ["运行速览", "常用指令与运维备忘", "想法与待改池"]);
  assert.deepEqual(await sections("goal"), ["目标与当前断点", "待办行动", "里程碑"]);
  assert.ok(container.textContent?.includes(seed.milestones[0].title));
});
