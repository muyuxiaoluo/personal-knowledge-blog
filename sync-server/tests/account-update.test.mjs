import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SyncDatabase } from "../src/database.mjs";
import { createSyncServer } from "../src/app.mjs";

test("account rename and password update preserve user data across restart and revoke old sessions", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "account-update-"));
  const filename = path.join(directory, "test.sqlite3");
  let database = new SyncDatabase(filename);
  const owner = database.ensureOwner("owner", "old-fixture-password");
  database.database.prepare("INSERT INTO users(username,password_hash,created_at,updated_at) SELECT 'taken',password_hash,created_at,updated_at FROM users").run();
  const now = new Date().toISOString();
  database.database.prepare("INSERT INTO articles VALUES (?,?,?,?,?,?,?,?)").run(owner.id, "kept", '{"title":"preserved"}', 1, "desktop", "upsert", null, now);
  const original = database.database.prepare("SELECT * FROM articles").all();
  const server = createSyncServer({ database, authSecret: "fixture-account-secret-at-least-32-characters" });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (endpoint, body, token) => fetch(base + endpoint, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const session = await (await post("/v1/auth/login", { username: "owner", password: "old-fixture-password" })).json();
  const update = body => post("/v1/auth/update-account", body, session.accessToken);
  const wrong = await update({ currentPassword: "wrong", newUsername: "renamed" });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).error, "当前密码不正确。");
  assert.equal((await update({ currentPassword: "old-fixture-password", newUsername: "taken" })).status, 409);
  for (const fields of [{}, { newUsername: "x" }, { newUsername: "bad name" }, { newPassword: "short" }, { newPassword: "x".repeat(33) }]) {
    assert.equal((await update({ currentPassword: "old-fixture-password", ...fields })).status, 400);
  }
  const changed = await update({ currentPassword: "old-fixture-password", newUsername: "  personal.name  ", newPassword: "new-fixture-password" });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { username: "personal.name", changed: true });
  assert.equal((await update({ currentPassword: "new-fixture-password", newUsername: "again" })).status, 401);
  assert.equal(database.rotateRefreshSession(session.refreshToken), null);
  assert.equal(await database.authenticate("owner", "old-fixture-password"), null);
  assert.equal(await database.authenticate("personal.name", "old-fixture-password"), null);
  assert.equal((await database.authenticate("personal.name", "new-fixture-password")).id, owner.id);
  assert.deepEqual(database.database.prepare("SELECT * FROM articles").all(), original);
  database.close();
  database = new SyncDatabase(filename);
  assert.equal(database.ensureOwner("owner", "stale-env-password").id, owner.id);
  assert.equal(database.ensureOwner("owner", "").username, "personal.name");
  assert.equal(database.database.prepare("SELECT count(*) n FROM users").get().n, 2);
  assert.deepEqual(database.database.prepare("SELECT * FROM articles").all(), original);
  assert.equal(database.database.prepare("PRAGMA quick_check").get().quick_check, "ok");
  assert.ok(await database.updateAccount(owner.id, "new-fixture-password", { newPassword: "six123" }));
  assert.ok(await database.authenticate("personal.name", "six123"));
  assert.ok(await database.updateAccount(owner.id, "six123", { newPassword: "x".repeat(32) }));
  assert.ok(await database.authenticate("personal.name", "x".repeat(32)));
});
