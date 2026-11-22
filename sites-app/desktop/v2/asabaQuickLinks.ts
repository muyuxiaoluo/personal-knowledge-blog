import type { QuickLink, ToolArea } from "../../app/workspace-preferences";

export const quickLinkAreas = [
  { value: "entertainment", label: "娱乐窗口" },
  { value: "ai", label: "AI 工具" },
  { value: "development", label: "开发常用" },
  { value: "web", label: "常用网页" },
] as const;

export function displayQuickLinkArea(area: ToolArea) {
  return area === "accounts" ? "web" : area;
}

export function orderedQuickLinks(links: readonly QuickLink[]) {
  return [...links].sort((a, b) => a.order - b.order);
}

export function moveQuickLink(links: readonly QuickLink[], id: string, targetId: string, position: "before" | "after") {
  if (id === targetId) return null;
  const ordered = orderedQuickLinks(links);
  const moving = ordered.find((link) => link.id === id);
  const target = ordered.find((link) => link.id === targetId);
  if (!moving || !target) return null;
  const nextArea = displayQuickLinkArea(target.area);
  const changed = displayQuickLinkArea(moving.area) === nextArea ? moving : {
    ...moving,
    area: nextArea,
    openMode: nextArea === "entertainment" ? "internal" as const : "external" as const,
  };
  const next = ordered.filter((link) => link.id !== id);
  const destination = next.indexOf(target) + (position === "after" ? 1 : 0);
  next.splice(destination, 0, changed);
  return next.map((link, order) => ({ ...link, order }));
}
