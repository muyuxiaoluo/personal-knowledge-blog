import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AsabaActionCard } from "../app/asaba-agent-types";
import AsabaCuratedPicksCard from "../desktop/v2/AsabaCuratedPicksCard";
import AsabaVisualGalleryCard from "../desktop/v2/AsabaVisualGalleryCard";

test("reference cards hide failed bitmap previews, keep source links and fall back to browser search", async (context) => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://asaba.test" });
  const src = "https://img.example/unavailable.png";
  const thumb = "https://img.example/unavailable-small.png";
  const calls: string[] = [];
  Object.defineProperty(dom.window, "__TAURI_INTERNALS__", { value: { async invoke(command: string, args: { url: string }) {
    assert.equal(command, "asaba_fetch_image_proxy");
    calls.push(args.url);
    throw new Error("unavailable");
  } } });
  const globals = { window: dom.window, document: dom.window.document, isTauri: true, IS_REACT_ACT_ENVIRONMENT: true };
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

  const gallery: Extract<AsabaActionCard, { type: "visual_gallery" }> = {
    id: "gallery", type: "visual_gallery", query: "产品外观",
    items: [{ title: "图", imageUrl: src, thumbnailUrl: thumb, sourceUrl: "https://source.example/a", domain: "source.example" }],
  };
  await act(async () => root.render(createElement(AsabaVisualGalleryCard, { card: gallery })));
  assert.deepEqual(calls, [thumb, src]);
  assert.match(container.textContent ?? "", /去浏览器查看实拍图/);
  assert.equal(container.querySelector("img, .asaba-proxy-image-skeleton"), null);

  const picks: Extract<AsabaActionCard, { type: "curated_picks" }> = {
    id: "picks", type: "curated_picks", badge: "精选", confirmed: false, items: [
      { title: "有图但无法下载", reason: "理由", url: "https://source.example/a", imageUrl: src },
      { title: "历史无图条目", reason: "理由", url: "https://source.example/b" },
    ],
  };
  await act(async () => root.render(createElement(AsabaCuratedPicksCard, { card: picks, confirming: false, onConfirm() {} })));
  assert.equal(container.querySelector("img, .asaba-proxy-image-skeleton"), null);
  const labels = Array.from(container.querySelectorAll("button"), ({ textContent }) => textContent);
  assert.equal(labels.filter((title) => title?.includes("打开原链接")).length, 2);
  assert.equal(labels.filter((title) => title?.includes("看实拍图")).length, 2);
});
