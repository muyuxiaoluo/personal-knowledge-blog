import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  SqliteArticleRepository,
  type SqliteDatabase,
  type SqliteExecuteResult,
  type SqliteValue,
} from "../app/data/sqlite-article-repository";
import type { Article } from "../app/types";
import { AttachmentRepository, attachmentUri } from "../app/data/attachment-repository";
import { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import { initialProjectSeeds } from "../app/data/project-seeds";
import { UniversalSyncRepository } from "../app/data/universal-sync-repository";

class NodeSqliteAdapter implements SqliteDatabase {
  constructor(private readonly database: DatabaseSync) {}

  async execute(
    sql: string,
    bindValues: SqliteValue[] = [],
  ): Promise<SqliteExecuteResult> {
    const result = this.database.prepare(sql).run(...bindValues);
    return {
      rowsAffected: Number(result.changes),
      lastInsertId: Number(result.lastInsertRowid),
    };
  }

  async select<T>(sql: string, bindValues: SqliteValue[] = []): Promise<T[]> {
    return this.database.prepare(sql).all(...bindValues) as T[];
  }
}

const seedArticle: Article = {
  id: "thoughts/seed",
  slug: "seed",
  collection: "thoughts",
  collectionLabel: "想法与随笔",
  title: "已有想法",
  created: "2026-07-01",
  updated: "2026-07-01",
  branch: "思考随笔",
  subbranch: "生活观察",
  stage: "常青",
  validity: "有效",
  category: "想法与随笔",
  tags: ["旧记录"],
  type: "思考",
  project: "",
  confidence: "中",
  source: ["迁移"],
  reviewDate: "",
  summary: "用于验证首次迁移。",
  next: "",
  body: "这是一条已有内容。",
};

test("links only the current unassigned collection to a live project and syncs the existing article", async () => {
  const database = new DatabaseSync(":memory:");
  const adapter = new NodeSqliteAdapter(database);
  const articles = new SqliteArticleRepository(adapter, { seedArticles: [], deviceId: "test-device" });
  const projects = new SqliteProjectRepository(adapter, { seedProjects: initialProjectSeeds });
  await articles.ready();
  const [project] = (await projects.list()).filter(item => item.status === "active" && !item.isDraft);
  assert.ok(project);
  const sync = new UniversalSyncRepository(adapter);
  await sync.initialize();
  const fixture = await articles.save({ ...seedArticle, id: "sources/current", collection: "sources", branch: "收藏中" });
  const [row] = await articles.listAttentionSources();
  assert.equal(row.id, fixture.id);
  const changed = await articles.save({ ...fixture, tags: ["更新"] });
  assert.equal(await articles.linkAttentionSource(row.id, row.version, project.id, project.title), false);
  assert.equal(await articles.linkAttentionSource(row.id, changed.storage.version, project.id, "旧名称"), false);
  assert.equal(await articles.linkAttentionSource(row.id, changed.storage.version, project.id, project.title), true);
  assert.equal(await articles.linkAttentionSource(row.id, changed.storage.version, project.id, project.title), false);
  const [summary] = await articles.listProjectArticleSummaries(project.id);
  assert.equal(summary.id, fixture.id);
  assert.equal(summary.collection, "sources");
  assert.equal((await articles.get(summary.id))?.body, fixture.body);
  const pending = database.prepare("SELECT payload_json FROM sync_outbox WHERE entity_type = 'article' AND entity_id = ?").get(row.id);
  assert.equal(JSON.parse(String(pending?.payload_json)).project_id, project.id);
  const second = await articles.save({ ...fixture, id: "sources/second", storage: undefined });
  await projects.updateProjectStatus(project.id, "completed", "验收");
  assert.equal(await articles.linkAttentionSource(second.id, second.storage.version, project.id, project.title), false);
  await articles.remove(second.id);
  assert.equal(await articles.linkAttentionSource(second.id, second.storage.version, project.id, project.title), false);
  database.close();
});

test("note filters and facets reach older notes before pagination and return summaries only", async () => {
  const database = new DatabaseSync(":memory:");
  const repository = new SqliteArticleRepository(new NodeSqliteAdapter(database), { seedArticles: [], deviceId: "notes" });
  const [latest, older, source, deleted] = await Promise.all([
    repository.save({ ...seedArticle, id: "notes/new", title: "新记录", category: "reflection", tags: ["通用"] }),
    repository.save({ ...seedArticle, id: "notes/old", project: "论文", category: "uncategorized", tags: ["论文", "通用"], body: "早期的实验方案" }),
    repository.save({ ...seedArticle, id: "sources/saved", collection: "sources", category: "uncategorized", tags: ["通用"], projectId: "paper", project: "论文" }),
    repository.save({ ...seedArticle, id: "notes/deleted", tags: ["隐藏"], project: "隐藏项目" }),
  ]);
  await repository.remove(deleted.id);
  const dates = database.prepare("UPDATE articles SET updated_at = ? WHERE id = ?");
  dates.run("2026-11-20", latest.id);
  dates.run("2026-01-01", older.id);
  dates.run("2026-10-01", source.id);
  assert.deepEqual((await repository.listSummaries(1)).map(({ id }) => id), [latest.id]);
  const project = { id: "paper", title: "论文" };
  const filtered = await repository.listSummaries(1, 0, "实验方案", { project, tag: "论文", view: "unclassified" });
  assert.deepEqual(filtered.map(({ id, body }) => [id, body]), [[older.id, ""]]);
  assert.deepEqual((await repository.listSummaries(1, 1, "", { project })).map(({ id }) => id), [older.id]);
  assert.deepEqual((await repository.listSummaries(1, 0, "", { view: "sources" })).map(({ id }) => id), [source.id]);
  assert.deepEqual((await repository.listSummaries(5, 0, "", { view: "unclassified" })).map(({ id }) => id), [older.id]);
  assert.deepEqual((await repository.listSummaryFacets()).tags, ["通用", "论文"]);
  database.close();
});

test("Asaba taxonomy filters all five views without rewriting historic categories and ranks every tag", async (context) => {
  const database = new DatabaseSync(":memory:");
  context.after(() => database.close());
  const scenarios = [
    { id: "learning", category: "科研", tags: ["ROS2", "ros2", " 笔记 "] },
    { id: "practice", category: "practice", tags: ["ros2"], collection: "sources" },
    { id: "experience", category: "systems", tags: ["笔记"] },
    { id: "life", category: "life", tags: ["ROS2", "随记"] },
    { id: "external", category: "uncategorized", type: "外部资料", branch: "待分类" },
    { id: "collection", category: "uncategorized", collection: "sources" },
    { id: "canon-source", category: "sources", branch: "待分类" },
    { id: "pending", category: "learning", branch: "待分类" },
    { id: "unknown", category: "其他", tags: Array.from({ length: 12 }, (_, index) => `额外${index}`) },
  ];
  const repository = new SqliteArticleRepository(new NodeSqliteAdapter(database), {
    seedArticles: scenarios.map((item) => ({ ...seedArticle, ...item, tags: item.tags ?? [] })),
  });
  const expected = {
    knowledge: ["learning"],
    practice: ["experience", "practice"],
    reflection: ["life"],
    sources: ["canon-source", "collection", "external"],
    unclassified: ["pending", "unknown"],
  } as const;
  for (const view of Object.keys(expected) as Array<keyof typeof expected>) {
    assert.deepEqual((await repository.listSummaries(20, 0, "", { view })).map(({ id }) => id), expected[view]);
  }
  const { tags, categoryCounts } = await repository.listSummaryFacets();
  assert.deepEqual(categoryCounts, { knowledge: 1, practice: 2, reflection: 1, sources: 3, unclassified: 2 });
  assert.deepEqual(tags.slice(0, 2), ["ROS2", "笔记"]);
  assert.equal(tags.length, 15);
  assert.deepEqual((await repository.listSummaries(20, 0, "", { tag: "ROS2" })).map(({ id }) => id), ["learning", "life", "practice"]);
  assert.equal((await repository.get("learning"))?.category, "科研");
});

test("category previews return only the newest six summaries for each of the five buckets", async (context) => {
  const database = new DatabaseSync(":memory:");
  context.after(() => database.close());
  const categories = {
    knowledge: { category: "科研" },
    practice: { category: "systems" },
    reflection: { category: "life" },
    sources: { category: "uncategorized", collection: "sources" },
    unclassified: { category: "learning", branch: "待分类" },
  } as const;
  const views = Object.keys(categories) as Array<keyof typeof categories>;
  const repository = new SqliteArticleRepository(new NodeSqliteAdapter(database), {
    seedArticles: views.flatMap((view) => Array.from({ length: 8 }, (_, i) => ({
      ...seedArticle, ...categories[view], id: `${view}/${i}`, slug: `${view}-${i}`,
      updated: `2026-11-0${i === 5 ? 7 : i + 1}`,
    }))),
  });
  await repository.ready();
  for (const view of views) await repository.remove(`${view}/7`);
  const result = await repository.listCategoryPreviewSummaries(6);
  assert.deepEqual(Object.keys(result).sort(), [...views].sort());
  for (const view of views) {
    assert.deepEqual(result[view]?.map(({ id }) => id), [5, 6, 4, 3, 2, 1].map((i) => `${view}/${i}`));
    assert.ok(result[view]?.every(({ body, summary }) => body === "" && summary === seedArticle.summary));
    assert.equal((await repository.listCategoryPreviewSummaries(2))[view]?.length, 2);
    assert.equal((await repository.listSummaryFacets()).categoryCounts[view], 7);
  }
});

test("saving a note keeps image references atomic on a write failure or stale draft", async () => {
  const database = new DatabaseSync(":memory:");
  const adapter = new NodeSqliteAdapter(database);
  const repository = new SqliteArticleRepository(adapter, { seedArticles: [], deviceId: "notes" });
  const attachments = new AttachmentRepository(adapter);
  await repository.ready();
  await attachments.initialize();
  const insertImage = database.prepare(`
    INSERT INTO attachments (id, original_hash, preview_hash, original_mime_type, preview_mime_type,
      file_name, width, height, original_bytes, preview_bytes, created_at, updated_at)
    VALUES (?, ?, ?, 'image/png', 'image/png', 'fixture.png', 1, 1, 1, 1, '2026-11-22', '2026-11-22')
  `);
  const first = "fixture-image-first";
  const second = "fixture-image-second";
  insertImage.run(first, "a".repeat(64), "a".repeat(64));
  insertImage.run(second, "b".repeat(64), "b".repeat(64));
  const firstBody = `![第一张图](${attachmentUri(first)})`;
  const secondBody = `![第二张图](${attachmentUri(second)})`;
  const original = await repository.save({ ...seedArticle, body: firstBody }, { attachments });
  const references = database.prepare("SELECT attachment_id FROM article_attachment_refs WHERE article_id = ?");
  assert.equal(references.get(original.id)?.attachment_id, first);

  database.exec(`
    CREATE TRIGGER test_reference_failure BEFORE INSERT ON article_attachment_refs
    BEGIN SELECT RAISE(ABORT, 'test write failure'); END
  `);
  await assert.rejects(() => repository.save({ ...original, body: secondBody }, { attachments }), /保存到本地 SQLite 失败/);
  assert.equal((await repository.get(original.id))?.body, firstBody);
  assert.equal(references.get(original.id)?.attachment_id, first);
  database.exec("DROP TRIGGER test_reference_failure");

  const saved = await repository.save({ ...original, body: secondBody }, { attachments });
  await assert.rejects(() => repository.save(original, { attachments }), /当前草稿没有覆盖新版本/);
  assert.equal((await repository.get(saved.id))?.storage.version, original.storage.version + 1);
  assert.equal(references.get(saved.id)?.attachment_id, second);
  assert.equal(database.prepare("SELECT ever_referenced FROM attachments WHERE id = ?").get(second)?.ever_referenced, 1);
  database.close();
});

test("persists articles and sync metadata in a real SQLite database", async () => {
  const database = new DatabaseSync(":memory:");
  const adapter = new NodeSqliteAdapter(database);
  const fixedTime = new Date("2026-07-31T08:30:00.000Z");
  const repository = new SqliteArticleRepository(adapter, {
    deviceId: "windows-test-device",
    seedArticles: [seedArticle],
    clock: () => fixedTime,
  });

  const seeded = await repository.list();
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].storage.syncStatus, "pending");
  assert.deepEqual(seeded[0].tags, ["旧记录"]);
  const summaries = await repository.listSummaries();
  assert.equal(summaries[0].body, "");
  const bodyMatches = await repository.listSummaries(50, 0, "已有内容");
  assert.deepEqual(bodyMatches.map((article) => article.id), [seedArticle.id]);
  assert.equal(bodyMatches[0].body, "");
  assert.equal((await repository.get(seedArticle.id))?.body, seedArticle.body);
  assert.equal(await repository.getDeviceId(), "windows-test-device");
  await repository.markSynced([
    { id: seeded[0].id, version: seeded[0].storage.version },
  ]);

  const created = await repository.save({
    ...seedArticle,
    id: "",
    slug: "",
    title: "新的本地想法",
    created: "",
    updated: "",
    stage: "种子",
    body: "先记录，再慢慢整理。",
  });

  assert.match(created.id, /^thoughts\/新的本地想法-/);
  assert.equal(created.storage.version, 1);
  assert.equal(created.storage.deviceId, "windows-test-device");
  assert.equal(created.storage.syncStatus, "pending");

  let pending = await repository.listPendingChanges();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].operation, "upsert");
  assert.equal(
    pending[0].changeId,
    `windows-test-device:${created.id}:1:upsert`,
  );

  await repository.markSynced([
    { id: created.id, version: created.storage.version },
  ]);
  assert.equal((await repository.listPendingChanges()).length, 0);

  const updatedBody = "这条想法已经补充了一次。\n保留手动换行。\n\n";
  const updated = await repository.save({
    ...created,
    body: updatedBody,
  });
  assert.equal(updated.storage.version, 2);
  assert.equal(updated.storage.syncStatus, "pending");
  assert.equal(updated.body, updatedBody);

  await repository.remove(updated.id);
  assert.equal((await repository.list()).length, 1);
  pending = await repository.listPendingChanges();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].operation, "delete");
  assert.ok(pending[0].article.storage.deletedAt);
  const restored = await repository.restore(updated.id);
  assert.equal(restored.storage.deletedAt, null);
  assert.equal(restored.storage.version, updated.storage.version + 2);
  assert.equal((await repository.list()).length, 2);
  pending = await repository.listPendingChanges();
  assert.equal(pending[0].operation, "upsert");

  assert.equal(await repository.getSyncCursor(), "");
  await repository.setSyncCursor("server-sequence-42");
  assert.equal(await repository.getSyncCursor(), "server-sequence-42");

  const remote = {
    ...seeded[0],
    title: "来自另一台设备的版本",
    updated: "2026-07-31T09:00:00.000Z",
    storage: {
      version: 2,
      deviceId: "another-device",
      syncStatus: "synced" as const,
      deletedAt: null,
    },
  };
  const remoteResult = await repository.applyRemoteChanges([
    { article: remote, operation: "upsert" },
  ]);
  assert.equal(remoteResult.applied, 1);
  assert.equal(remoteResult.conflicts, 0);
  assert.equal(
    (await repository.list()).find((article) => article.id === remote.id)?.title,
    "来自另一台设备的版本",
  );

  await assert.rejects(
    () => repository.save({
      ...seeded[0],
      title: "基于旧版本继续编辑",
      body: "这段草稿不能覆盖同步得到的新版本。",
    }),
    /当前草稿没有覆盖新版本/,
  );
  assert.equal(
    (await repository.list()).find((article) => article.id === remote.id)?.title,
    "来自另一台设备的版本",
  );

  const backupDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "mind-garden-backup-"),
  );
  const backupPath = path.join(backupDirectory, "backup.sqlite3");
  await repository.createBackup(backupPath);
  const backupDatabase = new DatabaseSync(backupPath, { readOnly: true });
  assert.equal(
    backupDatabase
      .prepare("SELECT COUNT(*) AS count FROM articles")
      .get().count,
    2,
  );
  backupDatabase.close();
  fs.rmSync(backupDirectory, { recursive: true, force: true });

  database.close();
});

test("commits remote changes and cursor atomically while preserving one conflict copy", async () => {
  const database = new DatabaseSync(":memory:");
  const repository = new SqliteArticleRepository(new NodeSqliteAdapter(database), {
    deviceId: "desktop-device",
    seedArticles: [seedArticle],
    clock: () => new Date("2026-08-16T08:00:00.000Z"),
  });
  const local = (await repository.list())[0];
  const remote = {
    ...local,
    title: "手机端已经更新",
    updated: "2026-08-16T07:30:00.000Z",
    storage: {
      version: 2,
      deviceId: "phone-device",
      syncStatus: "synced" as const,
      deletedAt: null,
    },
  };
  const changes = [{ article: remote, operation: "upsert" as const }];

  database.exec(`
    CREATE TRIGGER reject_sync_cursor
    BEFORE INSERT ON app_meta
    WHEN NEW.key = 'sync_cursor'
    BEGIN
      SELECT RAISE(ABORT, 'cursor write rejected');
    END;
  `);
  await assert.rejects(
    () => repository.commitSyncResult([], changes, "12"),
    /cursor write rejected/,
  );
  assert.equal(await repository.getSyncCursor(), "");
  assert.deepEqual(
    (await repository.list()).map((article) => article.title),
    ["已有想法"],
  );

  database.exec("DROP TRIGGER reject_sync_cursor");
  assert.deepEqual(await repository.commitSyncResult([], changes, "12"), {
    applied: 1,
    conflicts: 1,
  });
  const afterRetry = await repository.list();
  assert.equal(await repository.getSyncCursor(), "12");
  assert.equal(afterRetry.length, 2);
  assert.ok(afterRetry.some((article) => article.title === "手机端已经更新"));
  const conflict = afterRetry.find((article) =>
    article.title.endsWith("（冲突副本）"),
  );
  assert.match(conflict?.id || "", /#conflict-[a-z0-9]{7}$/);

  await repository.commitSyncResult([], changes, "12");
  assert.equal((await repository.list()).length, 2);
  database.close();
});

test("adds stable project ids to an existing article database", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE app_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE articles (
      id TEXT PRIMARY KEY NOT NULL, slug TEXT NOT NULL, collection TEXT NOT NULL,
      collection_label TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, branch TEXT NOT NULL, subbranch TEXT NOT NULL,
      stage TEXT NOT NULL, validity TEXT NOT NULL, category TEXT NOT NULL,
      tags_json TEXT NOT NULL, type TEXT NOT NULL, project TEXT NOT NULL,
      confidence TEXT NOT NULL, source_json TEXT NOT NULL, review_date TEXT NOT NULL,
      summary TEXT NOT NULL, next_action TEXT NOT NULL, body TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, device_id TEXT NOT NULL DEFAULT '',
      sync_status TEXT NOT NULL DEFAULT 'pending', deleted_at TEXT
    );
  `);
  database.prepare(`INSERT INTO articles(
    id, slug, collection, collection_label, title, created_at, updated_at, branch,
    subbranch, stage, validity, category, tags_json, type, project, confidence,
    source_json, review_date, summary, next_action, body, version, device_id,
    sync_status, deleted_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run("legacy", "legacy", "notes", "笔记", "旧笔记", "2026-08-01", "2026-08-01", "已整理", "", "常青", "有效", "笔记", "[]", "思考", "旧项目名", "中", "[]", "", "旧摘要", "", "旧正文", 1, "old-device", "synced", null);

  const repository = new SqliteArticleRepository(new NodeSqliteAdapter(database), { deviceId: "new-device" });
  const articles = await repository.list();
  assert.equal(articles[0]?.project, "旧项目名");
  assert.equal(articles[0]?.projectId, "");
  assert.ok(database.prepare("PRAGMA table_info(articles)").all().some((column) => column.name === "project_id"));
  database.close();
});
