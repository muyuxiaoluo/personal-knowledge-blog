import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";

async function session(t, script, calls, env = {}) {
  const child = spawn(process.execPath, [path.resolve("mcp-servers", script)], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const messages = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    ...calls.map(([name, args], index) => ({ id: index + 3, method: "tools/call", params: { name, arguments: args } })),
    { id: calls.length + 3, method: "ping" },
  ];
  child.stdin.end(messages.map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n").join(""));
  assert.equal(await closed, 0, stderr);
  assert.equal(stderr, "");
  const responses = stdout.trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(responses.map(({ id }) => id), messages.flatMap(({ id }) => id === undefined ? [] : [id]));
  assert.ok(responses.every((response) => response.jsonrpc === "2.0"));
  assert.deepEqual(responses[0].result.capabilities, { tools: {} });
  assert.equal(responses[0].result.protocolVersion, "2025-03-26");
  assert.deepEqual(responses.at(-1).result, {});
  return responses.map(({ result }) => result);
}

test("pc-health stdio advertises eight tools and rejects protected operations", { timeout: 10_000 }, async (t) => {
  const [hello, catalog, protectedProcess, executable, invalidUrl] = await session(t, "pc-health-mcp.mjs", [
    ["pc_kill_process", { pid: 2147483600, processName: "EXPLORER.EXE" }],
    ["pc_open_target", { target: "C:\\fake.exe" }],
    ["pc_open_target", { target: "https://example.test/\n" }],
  ]);
  assert.equal(hello.serverInfo.name, "pc-health");
  const policy = Object.fromEntries(catalog.tools.map(({ name, annotations }) => [name, [annotations.readOnlyHint, annotations.destructiveHint]]));
  assert.deepEqual(policy, {
    pc_top_processes: [true, false], pc_disk_hotspots: [true, false], pc_recent_errors: [true, false], pc_network_battery: [true, false],
    pc_kill_process: [false, true], pc_clean_temp: [false, true], pc_power_action: [false, true], pc_open_target: [false, false],
  });
  for (const [reply, message] of [[protectedProcess, /受保护/], [executable, /禁止打开可执行文件/], [invalidUrl, /HTTPS/]]) {
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, message);
  }
});

test("bilibili-fav stdio advertises four readonly tools and validates input before network access", { timeout: 10_000 }, async (t) => {
  const [hello, catalog, invalidVideo, missingUid] = await session(t, "bilibili-fav-mcp.mjs", [
    ["bili_get_video_digest", { bvid: "invalid" }],
    ["bili_list_folders", {}],
  ], { BILI_UID: "", BILI_SESSDATA: "" });
  assert.equal(hello.serverInfo.name, "bilibili-fav");
  assert.deepEqual(catalog.tools.map(({ name }) => name).sort(), [
    "bili_get_video_digest", "bili_list_fav_items", "bili_list_folders", "bili_pick_dusty_videos",
  ]);
  for (const { annotations } of catalog.tools) {
    assert.deepEqual(annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  }
  assert.equal(invalidVideo.isError, true);
  assert.match(invalidVideo.content[0].text, /bvid 格式无效/);
  assert.equal(missingUid.isError, true);
  assert.match(missingUid.content[0].text, /MCP 设置中填写 BILI_UID/);
});
