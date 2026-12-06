import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { createSyncServer } from "../src/app.mjs";
import { SyncDatabase } from "../src/database.mjs";

async function startMobileServer(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "asaba-mobile-test-"));
  const database = new SyncDatabase(path.join(directory, "test.sqlite3"));
  const owner = database.ensureOwner("owner", "fixture-mobile-password");
  const server = createSyncServer({ database, authSecret: "fixture-secret-more-than-thirty-two-bytes", logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    database.close();
    assert.ok(directory.startsWith(path.join(os.tmpdir(), "asaba-mobile-test-")));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const request = (endpoint, method = "GET", content, headers) => fetch(base + endpoint, {
    method, headers: { ...(content === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: content === undefined ? undefined : JSON.stringify(content),
  });
  const login = async (username) => {
    const response = await request("/v1/auth/login", "POST", { username, password: "fixture-mobile-password", deviceId: username });
    assert.equal(response.status, 200);
    return { Authorization: "Bearer " + (await response.json()).accessToken };
  };
  return { database, owner, server, base, request, login };
}

test("mobile deposit tokens stay write-only and preserve deduplicated images through maintenance", async (t) => {
  const { database, owner, server, request, login } = await startMobileServer(t);
  database.database.prepare("INSERT INTO users(username,password_hash,created_at,updated_at) SELECT ?,password_hash,created_at,updated_at FROM users ORDER BY id LIMIT 1").run("second");
  const bearer = await login("owner");
  const other = await login("second");
  const created = await request("/v4/inbox/tokens", "POST", { label: "快捷指令" }, bearer);
  assert.equal(created.status, 201);
  const { token, id: tokenId } = await created.json();
  assert.ok(token.startsWith("inbox_"));
  const writeOnly = { "X-Inbox-Token": token };
  for (const [endpoint, method, body] of [
    ["/v4/inbox/items", "GET"], ["/v4/mobile/snapshot", "GET"], ["/v4/mobile/chat", "POST", { messages: [] }],
  ]) assert.equal((await request(endpoint, method, body, writeOnly)).status, 401);
  const tokens = await (await request("/v4/inbox/tokens", "GET", undefined, bearer)).json();
  assert.equal(tokens.tokens[0].id, tokenId);
  assert.equal(tokens.tokens[0].token, undefined);
  assert.notEqual(database.database.prepare("SELECT token_hash FROM inbox_tokens WHERE id=?").get(tokenId).token_hash, token);

  const imageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL88AAAAASUVORK5CYII=";
  const hash = createHash("sha256").update(Buffer.from(imageBase64, "base64")).digest("hex");
  const body = { clientId: "notification-1", kind: "meal", source: "shortcut", text: "餐食原始内容", imageBase64, imageMimeType: "image/png" };
  const first = await request("/v4/inbox/items", "POST", body, writeOnly);
  assert.equal(first.status, 201);
  const receipt = await first.json();
  const retry = await request("/v4/inbox/items", "POST", { ...body, text: "重试" }, writeOnly);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), receipt);
  assert.deepEqual(Object.keys(receipt).sort(), ["clientId", "id"]);
  const items = await (await request("/v4/inbox/items?status=pending&limit=50", "GET", undefined, bearer)).json();
  assert.equal(items.items.length, 1);
  assert.equal(items.items[0].text, body.text);
  assert.equal(items.items[0].blobSha256, hash);
  assert.equal(items.items[0].imageMimeType, "image/png");
  assert.deepEqual(await (await request("/v4/inbox/items", "GET", undefined, other)).json(), { items: [] });
  database.runMaintenance({ now: "2030-01-01T00:00:00.000Z" });
  assert.equal(database.getBlob(owner.id, hash).mimeType, "image/png");
  assert.equal((await request("/v3/blobs/" + hash, "GET", undefined, bearer)).status, 200);

  assert.equal((await request(`/v4/inbox/items/${receipt.id}/ack`, "POST", { status: "ingested" }, other)).status, 404);
  const ack = await request(`/v4/inbox/items/${receipt.id}/ack`, "POST", { status: "ingested", desktopRef: "notes/test" }, bearer);
  assert.equal((await ack.json()).status, "ingested");
  assert.equal((await request("/v4/inbox/tokens/" + tokenId, "DELETE", undefined, bearer)).status, 200);
  assert.equal((await request("/v4/inbox/items", "POST", { ...body, clientId: "rejected" }, writeOnly)).status, 401);

  const snapshot = { projects: [{ title: "项目断点" }], actions: [] };
  assert.equal((await request("/v4/mobile/snapshot", "PUT", snapshot, bearer)).status, 200);
  assert.deepEqual((await (await request("/v4/mobile/snapshot", "GET", undefined, bearer)).json()).payload, snapshot);
  assert.equal((await request("/v4/mobile/snapshot", "PUT", { overflow: "字".repeat(22_000) }, bearer)).status, 413);
  assert.equal((await (await request("/v4/mobile/snapshot", "GET", undefined, other)).json()).payload, null);
  const chat = await request("/v4/mobile/chat", "POST", { messages: [{ role: "user", content: "你好" }] }, bearer);
  assert.equal(chat.status, 503);
  assert.match((await chat.json()).error, /随手投递与随身看/);

  const page = await request("/mobile/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /浅羽轻助手/);
  for (const asset of ["/mobile/", "/mobile/manifest.json", "/mobile/app.mjs"]) {
    const head = await request(asset, "HEAD");
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get("content-length")) > 0);
    assert.equal(await head.text(), "");
  }
  for (const rawPath of ["/mobile/../src/index.mjs", "/mobile/%2e%2e/src/index.mjs"]) {
    const status = await new Promise((resolve, reject) => {
      http.get({ hostname: "127.0.0.1", port: server.address().port, path: rawPath }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 404);
  }
});

test("the inbox accepts spreadsheet bills and rejects wrong signatures and mixed attachment kinds", async (t) => {
  const { request, login, database } = await startMobileServer(t);
  const bearer = await login("owner");
  const { token } = await (await request("/v4/inbox/tokens", "POST", { label: "账单" }, bearer)).json();
  const writeOnly = { "X-Inbox-Token": token };
  const body = { clientId: "bill-xlsx", kind: "bill", source: "shortcut", text: "微信账单.xlsx",
    imageBase64: Buffer.from("504b0304", "hex").toString("base64"),
    imageMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
  const created = await request("/v4/inbox/items", "POST", body, writeOnly);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const { items: [bill] } = await (await request("/v4/inbox/items", "GET", undefined, bearer)).json();
  assert.equal(bill.kind, "bill");
  assert.equal(bill.imageMimeType, body.imageMimeType);
  assert.equal(database.database.prepare("SELECT kind FROM mobile_inbox_items WHERE id = ?").get(id).kind, "note");
  const blob = await request(`/v3/blobs/${bill.blobSha256}`, "GET", undefined, bearer);
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from(body.imageBase64, "base64"));
  assert.equal((await request(`/v4/inbox/items/${id}/ack`, "POST", { status: "ingested" }, bearer)).status, 200);

  for (const invalid of [
    { imageMimeType: "image/png", imageBase64: "iVBORw0KGgo=" },
    { imageBase64: "d3Jvbmc=" },
    { imageMimeType: undefined, imageBase64: undefined },
    { imageMimeType: "text/csv", imageBase64: "YQBi" },
    { kind: "meal" },
  ]) assert.equal((await request("/v4/inbox/items", "POST", { ...body, ...invalid, clientId: "invalid" }, writeOnly)).status, 400);
});

test("MacroDroid can deposit a form with a generated client ID and an intact notification", async (t) => {
  const { base, request, login } = await startMobileServer(t);
  const bearer = await login("owner");
  const created = await request("/v4/inbox/tokens", "POST", { label: "MacroDroid" }, bearer);
  assert.equal(created.status, 201);
  const { token } = await created.json();
  const text = '支付给"午餐 & 茶饮"\n实付 ¥29.50 + 优惠 ¥5';
  const response = await fetch(base + "/v4/inbox/items", {
    method: "POST",
    headers: { "X-Inbox-Token": token },
    body: new URLSearchParams({ text, app: "支付应用", title: "支付通知", meta: '{"channel":"notifications"}' }),
  });
  assert.equal(response.status, 201);
  const receipt = await response.json();
  assert.deepEqual(Object.keys(receipt).sort(), ["clientId", "id"]);
  assert.match(receipt.clientId, /^[a-f0-9-]{36}$/);
  const { items } = await (await request("/v4/inbox/items", "GET", undefined, bearer)).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].id, receipt.id);
  assert.equal(items[0].clientId, receipt.clientId);
  assert.equal(items[0].text, text);
  assert.equal(items[0].kind, "note");
  assert.equal(items[0].source, "macrodroid");
  assert.deepEqual(items[0].meta, { channel: "notifications", app: "支付应用", title: "支付通知" });
});

test("mobile PWA serves a share target and PNG install icons", async (t) => {
  const { base, request } = await startMobileServer(t);
  const response = await request("/mobile/manifest.json");
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.deepEqual(manifest.share_target, {
    action: "/mobile/share-target",
    method: "POST",
    enctype: "multipart/form-data",
    params: {
      title: "title", text: "text", url: "url",
      files: [{ name: "image", accept: ["image/jpeg", "image/png", "image/webp", "image/*"] }],
    },
  });
  assert.equal(manifest.icons.length, 2);
  for (const [index, size] of [192, 512].entries()) {
    const src = `/mobile/icon-${size}.png`;
    assert.deepEqual(manifest.icons[index], { src, sizes: `${size}x${size}`, type: "image/png", purpose: "any" });
    const icon = await request(src);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("content-type"), "image/png");
    const bytes = Buffer.from(await icon.arrayBuffer());
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
  const fallback = await fetch(base + manifest.share_target.action, {
    method: "POST", redirect: "manual", body: new FormData(),
  });
  assert.equal(fallback.status, 303);
  assert.equal(fallback.headers.get("location"), "/mobile/");
});
