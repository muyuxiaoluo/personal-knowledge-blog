import assert from "node:assert/strict";
import test from "node:test";
import { containsDropPoint, mergeComposerAttachments } from "../desktop/v2/useAsabaComposerMedia";

test("composer deduplicates Windows paths and retains only five files", () => {
  const files = [{ path: "D:\\work\\one.txt" }];
  const incoming = ["d:/WORK/one.txt", "two.png", "three.docx", "four.jpg", "five.webp", "six.txt"].map((path) => ({ path }));
  assert.deepEqual(mergeComposerAttachments(files, incoming, true).map((file) => file.path), [
    "D:\\work\\one.txt", "two.png", "three.docx", "four.jpg", "five.webp",
  ]);
  assert.equal(mergeComposerAttachments([{ path: "/a" }], [{ path: "/A" }], false).length, 2);
});

test("drop-point validation handles Windows display scaling and excludes other panels", () => {
  const hub = { left: 220, right: 1080, top: 30, bottom: 720 };
  assert.equal(containsDropPoint(hub, { x: 600, y: 200 }, 1.5), true);
  assert.equal(containsDropPoint(hub, { x: 270, y: 200 }, 1.5), false);
  assert.equal(containsDropPoint(hub, { x: 600, y: 1090 }, 1.5), false);
});
