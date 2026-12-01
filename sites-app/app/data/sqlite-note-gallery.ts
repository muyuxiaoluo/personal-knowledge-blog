import type { StoredArticle } from "../types";
import { asabaNoteCategorySql, type AsabaNoteView } from "../../desktop/v2/asabaNoteTaxonomy";
import type { ArticleSummaryFilter, SqliteDatabase, SqliteValue } from "./sqlite-article-repository";

const tagsJson = "CASE WHEN json_valid(tags_json) THEN CASE WHEN json_type(tags_json) = 'array' THEN tags_json ELSE '[]' END ELSE '[]' END";

export async function summaryPage<Row>(database: SqliteDatabase, columns: string,
  options: { limit: number; offset: number; query: string; filter: ArticleSummaryFilter; ftsAvailable: boolean }) {
  const { limit, offset, query, filter, ftsAvailable } = options;
  const safeLimit = Number.isSafeInteger(limit) ? Math.min(200, Math.max(1, limit)) : 50;
  const safeOffset = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
  const search = query.trim();
  const conditions = ["deleted_at IS NULL"];
  const bindings: SqliteValue[] = [];
  if (search && ftsAvailable && !/[\u3400-\u9fff]/u.test(search) && Array.from(search).length >= 3) {
    conditions.push("id IN (SELECT id FROM articles_fts WHERE articles_fts MATCH ?)");
    bindings.push('"' + search.replaceAll('"', '""') + '"');
  } else if (search) {
    const like = "%" + search.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_") + "%";
    const searchable = ["title", "summary", "tags_json", "project", "category", "body"];
    conditions.push("(" + searchable.map((column) => column + " LIKE ? ESCAPE '\\'").join(" OR ") + ")");
    bindings.push(...searchable.map(() => like));
  }
  if (filter.view) {
    conditions.push("(" + asabaNoteCategorySql + ") = ?");
    bindings.push(filter.view);
  }
  if (filter.project) {
    const { id, title } = filter.project;
    conditions.push("((? != '' AND project_id = ?) OR (project_id = '' AND ? != '' AND project = ?))");
    bindings.push(id, id, title, title);
  }
  if (filter.tag) {
    conditions.push("EXISTS (SELECT 1 FROM json_each(" + tagsJson + ") WHERE type = 'text' AND trim(value) = ? COLLATE NOCASE)");
    bindings.push(filter.tag);
  }
  return database.select<Row>(
    "SELECT " + columns + " FROM articles WHERE " + conditions.join(" AND ") + " ORDER BY updated_at DESC, id LIMIT ? OFFSET ?",
    [...bindings, safeLimit, safeOffset],
  );
}

export async function categoryPreviewSummaries<Row>(database: SqliteDatabase, columns: string,
  toSummary: (row: Row) => StoredArticle, perCategory: number) {
  const limit = Number.isSafeInteger(perCategory) ? Math.min(6, Math.max(1, perCategory)) : 6;
  const rows = await database.select<Row & { note_view: AsabaNoteView }>(
    `WITH ranked AS (
      SELECT ${columns}, ${asabaNoteCategorySql} AS note_view,
        ROW_NUMBER() OVER (PARTITION BY (${asabaNoteCategorySql}) ORDER BY updated_at DESC, id) AS rn
      FROM articles WHERE deleted_at IS NULL
    )
    SELECT ${columns}, note_view FROM ranked WHERE rn <= ? ORDER BY updated_at DESC, id`,
    [limit],
  );
  const groups: Partial<Record<AsabaNoteView, StoredArticle[]>> = {};
  for (const row of rows) (groups[row.note_view] ??= []).push(toSummary(row));
  return groups;
}

export async function summaryFacets(database: SqliteDatabase) {
  const [projects, tagRows, categoryRows] = await Promise.all([
    database.select<{ id: string; title: string }>(
      "SELECT DISTINCT project_id AS id, project AS title FROM articles WHERE deleted_at IS NULL AND (project_id != '' OR project != '')",
    ),
    database.select<{ tag: string }>(
      "SELECT min(trim(value)) AS tag FROM articles, json_each(" + tagsJson + ")" +
      " WHERE articles.deleted_at IS NULL AND json_each.type = 'text' AND trim(value) != ''" +
      " GROUP BY trim(value) COLLATE NOCASE ORDER BY count(DISTINCT articles.id) DESC, tag",
    ),
    database.select<{ note_view: AsabaNoteView; count: number }>(
      `SELECT ${asabaNoteCategorySql} AS note_view, count(*) AS count FROM articles
         WHERE deleted_at IS NULL GROUP BY note_view`,
    ),
  ]);
  return { projects, tags: tagRows.map(({ tag }) => tag),
    categoryCounts: Object.fromEntries(categoryRows.map(({ note_view, count }) => [note_view, count])) as Partial<Record<AsabaNoteView, number>> };
}
