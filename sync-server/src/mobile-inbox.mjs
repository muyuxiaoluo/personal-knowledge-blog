import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { ClientInputError } from "./database.mjs";

export const MAX_SNAPSHOT_BYTES = 64 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_INBOX_REQUEST_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64 * 1024;
const kinds = new Set(["meal", "expense", "note", "link", "bill"]);
const billTypes = new Map([
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", (bytes) => bytes.subarray(0, 4).equals(Buffer.from("504b0304", "hex"))],
  ["application/vnd.ms-excel", (bytes) => bytes.subarray(0, 4).equals(Buffer.from("d0cf11e0", "hex"))],
  ["text/csv", (bytes) => bytes.length > 0 && !bytes.includes(0)],
]);
const sources = new Set(["pwa", "macrodroid", "shortcut"]);
const statuses = new Set(["pending", "ingested", "archived"]);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const now = () => new Date().toISOString();
const itemColumns = `SELECT id, client_id, kind, text, meta_json, blob_sha256, source,
  status, desktop_ref, created_at, ingested_at,
  (SELECT mime_type FROM blobs WHERE sha256 = blob_sha256) image_mime_type FROM mobile_inbox_items`;

function record(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ClientInputError(`${label}须为 JSON 对象。`);
  return value;
}

function text(value, label, max, allowEmpty = false) {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()) || [...value].length > max) {
    throw new ClientInputError(`${label}格式无效或超过 ${max} 字。`);
  }
  return value;
}

function view(row) {
  const meta = JSON.parse(row.meta_json);
  const billMime = meta.__billMime;
  const isBill = row.kind === "note" && row.blob_sha256 && billTypes.has(billMime);
  if (isBill) delete meta.__billMime;
  return {
    id: row.id, clientId: row.client_id, kind: isBill ? "bill" : row.kind, text: row.text, meta,
    blobSha256: row.blob_sha256, imageMimeType: isBill ? billMime : row.image_mime_type, source: row.source,
    status: row.status, desktopRef: row.desktop_ref, createdAt: row.created_at, ingestedAt: row.ingested_at,
  };
}

function decodeAttachment(base64, mime, isBill) {
  const billValidator = billTypes.get(mime);
  if (isBill && !billValidator) throw new ClientInputError("账单须附带 XLSX、XLS 或 CSV 文件。");
  if (!isBill && base64 === undefined && mime === undefined) return null;
  if (typeof base64 !== "string" || !base64 || base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
    || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new ClientInputError("附件 Base64 无效或超过 8 MiB。");
  }
  const bytes = Buffer.from(base64, "base64");
  const magic = isBill ? billValidator(bytes)
    : mime === "image/jpeg" ? bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    : mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    : mime === "image/webp" && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!magic || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== base64) {
    throw new ClientInputError(isBill ? "账单文件格式无效或超过 8 MiB。" : "图片须为不超过 8 MiB 的 JPEG、PNG 或 WebP。");
  }
  return bytes;
}

function saveAttachment(database, userId, bytes, mime) {
  const sha256 = hash(bytes);
  const target = database.blobPath(sha256);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = target + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temporary, bytes, { flag: "wx" });
      fs.renameSync(temporary, target);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  database.registerBlob(userId, sha256, bytes.length, mime);
  return sha256;
}

export function submitItem(database, userId, body) {
  record(body, "投递内容");
  const clientId = text(body.clientId, "投递编号", 128);
  const select = database.database.prepare(itemColumns + " WHERE user_id=? AND client_id=?");
  const existing = select.get(userId, clientId);
  if (existing) return { created: false, item: view(existing) };
  if (!kinds.has(body.kind) || !sources.has(body.source)) throw new ClientInputError("投递分类或来源无效。");
  const message = text(body.text ?? "", "投递正文", 8000, true);
  const isBill = body.kind === "bill";
  const bytes = decodeAttachment(body.imageBase64, body.imageMimeType, isBill);
  const fields = { ...record(body.meta ?? {}, "投递附加信息") };
  // The existing SQLite CHECK only permits legacy kinds. Persist the bill discriminator in metadata.
  if (isBill) fields.__billMime = body.imageMimeType;
  else delete fields.__billMime;
  const meta = JSON.stringify(fields);
  if (Buffer.byteLength(meta) > 4096) throw new ClientInputError("投递附加信息超过 4096 字节。");
  if (!message.trim() && !bytes) throw new ClientInputError("请填写正文或附上一张图片。");
  const sha256 = bytes ? saveAttachment(database, userId, bytes, body.imageMimeType) : null;
  database.database.prepare(`INSERT INTO mobile_inbox_items
    (id,user_id,client_id,kind,text,meta_json,blob_sha256,source,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(randomUUID(), userId, clientId, isBill ? "note" : body.kind, message, meta, sha256, body.source, now());
  return { created: true, item: view(select.get(userId, clientId)) };
}

export function listItems(database, userId, search) {
  const status = search.get("status") ?? "all";
  const limit = Number(search.get("limit") ?? 50);
  if (status !== "all" && !statuses.has(status) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new ClientInputError("收件状态或分页大小无效。");
  }
  const rows = status === "all"
    ? database.database.prepare(itemColumns + " WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(userId, limit)
    : database.database.prepare(itemColumns + " WHERE user_id=? AND status=? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(userId, status, limit);
  return { items: rows.map(view) };
}

export function acknowledge(database, userId, id, body) {
  record(body, "收件回执");
  if (!["ingested", "archived"].includes(body.status)) throw new ClientInputError("收件回执状态无效。");
  const reference = body.desktopRef == null ? null : text(body.desktopRef, "桌面引用", 200);
  const select = database.database.prepare(itemColumns + " WHERE user_id=? AND id=?");
  const previous = select.get(userId, id);
  if (!previous) return { status: 404, body: { error: "收件条目不存在。" } };
  if (previous.status !== "pending") return previous.status === body.status
    ? { status: 200, body: view(previous) } : { status: 409, body: { error: "收件条目已处理。" } };
  database.database.prepare("UPDATE mobile_inbox_items SET status=?,desktop_ref=?,ingested_at=? WHERE user_id=? AND id=? AND status='pending'")
    .run(body.status, reference, body.status === "ingested" ? now() : null, userId, id);
  return { status: 200, body: view(select.get(userId, id)) };
}

export function authenticateInboxToken(database, token) {
  if (typeof token !== "string" || !/^inbox_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const changed = database.database.prepare(
    "UPDATE inbox_tokens SET last_used_at=? WHERE token_hash=? AND revoked_at IS NULL RETURNING user_id",
  ).get(now(), hash(token));
  return changed?.user_id ?? null;
}

function tokenView(row) {
  return { id: row.id, label: row.label, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at };
}

export function listTokens(database, userId) {
  return { tokens: database.database.prepare("SELECT * FROM inbox_tokens WHERE user_id=? ORDER BY created_at DESC, rowid DESC")
    .all(userId).map(tokenView) };
}

export function createToken(database, userId, body) {
  const label = text(record(body, "口令配置").label, "口令名称", 48).trim();
  const token = "inbox_" + randomBytes(32).toString("base64url");
  const row = { id: randomUUID(), label, created_at: now(), last_used_at: null, revoked_at: null };
  database.database.prepare("INSERT INTO inbox_tokens(id,user_id,label,token_hash,created_at) VALUES (?,?,?,?,?)")
    .run(row.id, userId, label, hash(token), row.created_at);
  return { ...tokenView(row), token };
}

export function revokeToken(database, userId, id) {
  return database.database.prepare("UPDATE inbox_tokens SET revoked_at=coalesce(revoked_at,?) WHERE user_id=? AND id=?")
    .run(now(), userId, id).changes > 0;
}

export function readSnapshot(database, userId) {
  const row = database.database.prepare("SELECT payload_json,updated_at FROM mobile_snapshots WHERE user_id=?").get(userId);
  return row ? { payload: JSON.parse(row.payload_json), updatedAt: row.updated_at } : { payload: null, updatedAt: null };
}

export function writeSnapshot(database, userId, body) {
  const payload = JSON.stringify(record(body, "随身快照"));
  if (Buffer.byteLength(payload) > MAX_SNAPSHOT_BYTES) return { status: 413, body: { error: "随身快照超过 64 KiB。" } };
  const updatedAt = now();
  database.database.prepare(`INSERT INTO mobile_snapshots (user_id,payload_json,updated_at) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at`).run(userId, payload, updatedAt);
  return { status: 200, body: { updatedAt } };
}

const assets = new Map([
  ["/mobile/", ["index.html", "text/html; charset=utf-8"]],
  ["/mobile/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/mobile/app.mjs", ["app.mjs", "text/javascript; charset=utf-8"]],
  ["/mobile/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/mobile/manifest.json", ["manifest.json", "application/manifest+json; charset=utf-8"]],
  ["/mobile/icon-192.png", ["icon-192.png", "image/png"]],
  ["/mobile/icon-512.png", ["icon-512.png", "image/png"]],
]);

export async function serveMobile(pathname, response, sendJson) {
  if (pathname === "/mobile") {
    response.writeHead(302, { Location: "/mobile/" }).end();
    return;
  }
  const asset = assets.get(pathname);
  if (!asset) return sendJson(response, 404, { error: "文件不存在。" });
  const [name, mime] = asset;
  let bytes;
  try { bytes = await readFile(new URL(`../public/mobile/${name}`, import.meta.url)); }
  catch (error) {
    if (error.code === "ENOENT") return sendJson(response, 404, { error: "文件不存在。" });
    throw error;
  }
  response.writeHead(200, {
    "Content-Type": mime, "Content-Length": bytes.length, "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  }).end(bytes);
}
