import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { JSDOM } from "jsdom";
import katex from "katex";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiMarkdown } from "../desktop/AiMarkdown";
import { sanitizeAiSvg } from "../desktop/ai-svg-sanitizer";
import { isMoreCompleteAiAnswer } from "../app/ai-response-settling";

const adapter = readFileSync(new URL("../src-tauri/src/deepseek.rs", import.meta.url), "utf8");
const serializer = adapter.slice(adapter.indexOf("  const markdownText ="), adapter.indexOf("  const visible ="));
const dom = new JSDOM();
const extract = runInNewContext(`${serializer}; markdownText`, { Node: dom.window.Node });
const parse = (html: string) => {
  const element = dom.window.document.createElement("div");
  element.innerHTML = html;
  return element;
};
const render = (content: string) => parse(renderToStaticMarkup(createElement(AiMarkdown, { children: content })));

test("website matrices and inline math survive extraction and rendering exactly once", () => {
  const matrix = String.raw`x = \begin{bmatrix} p \\ v \end{bmatrix}`;
  const official = parse(`<p>状态：</p>${katex.renderToString(matrix, { displayMode: true })}<p>其中 ${katex.renderToString("p")} 是位置。</p>`);
  const markdown = extract(official);
  assert.match(markdown, /\$\$\n/);
  assert.ok(markdown.includes(matrix));
  const rendered = render(markdown);
  assert.equal(rendered.querySelectorAll(".katex").length, 2);
  assert.equal(rendered.querySelectorAll(".katex-display").length, 1);
  assert.equal(rendered.querySelector("annotation")?.textContent, matrix);
  assert.equal(rendered.querySelectorAll(".katex-error").length, 0);
  assert.equal(isMoreCompleteAiAnswer(extract(official, false), markdown, extract(official, false)), true);
  assert.equal(isMoreCompleteAiAnswer("另一条完整回答", markdown, extract(official, false)), false);
});

test("code, Markdown tables and incomplete streamed formulas remain readable", () => {
  const code = String.raw`$x$ \begin{bmatrix}`;
  const rendered = render("`$x$`\n\n```tex\n" + code + "\n```\n\n| 项目 | 值 |\n| --- | --- |\n| 位置 | $p_k$ |\n\n$$\n\\frac{1}{");
  assert.equal(rendered.querySelector("pre code")?.textContent?.trim(), code);
  assert.equal(rendered.querySelector("p code")?.textContent, "$x$");
  assert.equal(rendered.querySelectorAll("table .katex").length, 1);
  assert.ok(rendered.textContent?.includes("\\frac{1}{"));
});

test("formula commands cannot inject executable markup", () => {
  const rendered = render(String.raw`$\href{javascript:alert(1)}{click}$`);
  assert.equal(rendered.querySelectorAll('a[href^="javascript:"], script').length, 0);
});

function withSvgParser<T>(run: () => T): T {
  const names = ["DOMParser", "XMLSerializer"] as const;
  const original = names.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  names.forEach((key) => Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true }));
  try {
    return run();
  } finally {
    names.forEach((key, index) => {
      const descriptor = original[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
}

test("rebuilds safe SVG geometry, text and local gradients while stripping external content", () => withSvgParser(() => {
  const diagram = sanitizeAiSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="800px" height="400" onclick="leak()">
    <title>键盘角度</title>
    <defs><linearGradient id="surface"><stop offset="0" stop-color="#f8f6f2"/></linearGradient>
    <marker id="arrow"><path d="M 0 0 L 4 2 L 0 4 Z"/></marker></defs>
    <rect x="5" fill="url(#surface)" stroke="url(https://remote.example/s.svg#x)" style="stroke: red"/>
    <line marker-end="url(#arrow)" marker-start="url(data:image/svg+xml,bad)"/>
    <g xlink:href="https://remote.example"><text x="15">前高 &amp; 掌托<tspan>剖面</tspan></text></g>
    <script>evil()</script><foreignObject><image href="https://remote.example"/></foreignObject>
    <image href="https://remote.example/img.png"/><style>@import "https://remote.example"</style>
    <use href="#surface"/><a href="javascript:bad"><text>链接</text></a><animate attributeName="x"/>
  </svg>`);
  assert.equal(diagram.state, "ready");
  if (diagram.state !== "ready") return;
  assert.equal(diagram.title, "键盘角度");
  const svg = new dom.window.DOMParser().parseFromString(diagram.markup, "image/svg+xml").documentElement;
  assert.equal(svg.getAttribute("viewBox"), "0 0 800 400");
  assert.equal(svg.hasAttribute("width"), false);
  assert.equal(svg.querySelector("rect")?.getAttribute("fill"), "url(#surface)");
  assert.equal(svg.querySelector("line")?.getAttribute("marker-end"), "url(#arrow)");
  assert.equal(svg.querySelector("text")?.textContent, "前高 & 掌托剖面");
  assert.equal(svg.querySelector("script, foreignObject, image, style, use, a, animate, [onclick], [stroke], [marker-start]"), null);
  assert.doesNotMatch(diagram.markup, /remote\.example|href|style=|javascript|evil/);
}));

test("streams SVG with a gentle placeholder and lets invalid complete SVG fall back to code", () => withSvgParser(() => {
  const pending = render('```asaba-svg\n<svg viewBox="0 0 20 20"><rect x="');
  assert.equal(pending.querySelector('[role="status"]')?.textContent, "正在绘制示意图…");
  assert.equal(pending.querySelector("pre"), null);
  const ready = render('```svg\n<svg><title>对比</title><path d="M0 0"/></svg>\n```');
  assert.equal(ready.querySelector("figure figcaption strong")?.textContent, "对比");
  assert.equal(ready.querySelector("pre figure"), null);
  const invalid = render('```svg\n<svg><g></svg>\n```');
  assert.equal(invalid.querySelectorAll("pre").length, 1);
  assert.equal(invalid.querySelector("pre code")?.textContent?.trim(), "<svg><g></svg>");
  assert.equal(render('```text\n<svg>\n```').querySelector("pre code")?.textContent?.trim(), "<svg>");
  assert.equal(sanitizeAiSvg('<svg xmlns="https://remote.example/namespace"><text>test</text></svg>').state, "code");
  assert.equal(sanitizeAiSvg('<!DOCTYPE svg [<!ENTITY leak SYSTEM "https://remote.example">]><svg/>').state, "code");
}));
