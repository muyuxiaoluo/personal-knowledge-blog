import type { Article } from "../../app/types";

export const asabaCategoryLabels = {
  knowledge: "知识与学习",
  practice: "经验与过程",
  reflection: "思考与随记",
  sources: "资料与收藏",
  unclassified: "未归类",
} as const;

export type AsabaNoteCategory = Exclude<keyof typeof asabaCategoryLabels, "unclassified">;
export type AsabaNoteView = keyof typeof asabaCategoryLabels;
const aliases: Record<AsabaNoteCategory, readonly string[]> = {
  knowledge: ["learning", "科研", "学习"],
  practice: ["systems", "career", "工具", "产品", "项目档案"],
  reflection: ["creative", "life", "wellbeing", "relationships", "interests"],
  sources: [],
};
const categories = Object.keys(aliases) as AsabaNoteCategory[];
export const asabaCategoryOptions = (Object.keys(asabaCategoryLabels) as AsabaNoteView[])
  .map((value) => ({ value, label: asabaCategoryLabels[value] }));

export function isAsabaNoteCategory(value: unknown): value is AsabaNoteCategory {
  return typeof value === "string" && Object.hasOwn(aliases, value);
}

export function asabaNoteCategory({ category, collection, type, branch }: Pick<Article, "category" | "collection" | "type" | "branch">): AsabaNoteView {
  const value = category.trim();
  if (value === "unclassified" || value === "sources") return value;
  if (isAsabaNoteCategory(value)) return branch === "待分类" ? "unclassified" : value;
  if (collection === "sources" || type === "外部资料") return "sources";
  if (branch === "待分类") return "unclassified";
  return categories.find((kind) => aliases[kind].includes(value)) ?? "unclassified";
}

// Keep the SQL view and card labels on the same mapping and precedence.
const sqlValues = (values: readonly string[]) => values.map((value) => `'${value}'`).join(",");
export const asabaNoteCategorySql = `CASE
  WHEN trim(category) IN ('unclassified','sources') THEN trim(category)
  WHEN trim(category) IN (${sqlValues(categories)}) THEN CASE WHEN branch = '待分类' THEN 'unclassified' ELSE trim(category) END
  WHEN collection = 'sources' OR type = '外部资料' THEN 'sources'
  WHEN branch = '待分类' THEN 'unclassified'
  ${categories.filter((kind) => aliases[kind].length).map((kind) => `WHEN trim(category) IN (${sqlValues(aliases[kind])}) THEN '${kind}'`).join("\n  ")}
  ELSE 'unclassified' END`;

export function withAsabaNoteCategory<T extends Article>(note: T, category: AsabaNoteView): T {
  return { ...note, category, branch: category === "unclassified" ? "待分类" : "已整理" };
}

export function normalizeAsabaNoteTags(tags: readonly string[], existing: readonly string[] = [], limit = 3) {
  const known = new Map<string, string>();
  for (const raw of existing) {
    const label = raw.trim();
    const key = label.toLowerCase();
    if (label && !known.has(key)) known.set(key, label);
  }
  const result = new Map<string, string>();
  for (const raw of tags) {
    const label = Array.from(raw.trim()).slice(0, 24).join("").trimEnd();
    const key = label.toLowerCase();
    if (label && !result.has(key)) result.set(key, known.get(key) ?? label);
    if (result.size === limit) break;
  }
  return [...result.values()];
}

export function splitAsabaNoteTags(text: string, existing: readonly string[] = [], limit = 3) {
  return normalizeAsabaNoteTags(text.split(/[,，、\n]/), existing, limit);
}
