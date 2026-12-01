export const mountedDocLimit = 16;

export function normalizeMountedDocs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) continue;
    // A leading @<8hex>/ directory key is scoped and resolved by the native reader.
    const path = item.replaceAll("\\", "/");
    if (path.startsWith("/") || /[:\p{Cc}]/u.test(path)) continue;
    const segments = path.split("/").filter((part) => part && part !== ".");
    if (!segments.length || segments.some((part) => part === ".." || /[. ]$/.test(part))) continue;
    paths.add(segments.join("/"));
    if (paths.size === mountedDocLimit) break;
  }
  return [...paths];
}

export function readMountedDocs(raw: string | undefined): string[] {
  try {
    return normalizeMountedDocs(JSON.parse(raw ?? "[]"));
  } catch {
    return [];
  }
}
