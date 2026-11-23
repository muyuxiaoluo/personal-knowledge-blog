import type { ArticleSummaryFilter } from "../../app/data/sqlite-article-repository";

export function plainNoteExcerpt(markdown: string, maxLength = 140): string {
  const plain = markdown
    .replace(/^\s*(?:`{3,}|~{3,}).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/^\s*\[[^\]]+\]:.*$/gm, "")
    .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<[^>\n]+>/g, "")
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, "")
    .replace(/^[ \t]*(?:>\s*)*(?:#{1,6}\s+|[-+*]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+)?/gm, "")
    .replace(/(\*\*|__|~~|\*|_|`+)(.+?)\1/g, "$2")
    .replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(plain);
  return characters.length > maxLength ? characters.slice(0, maxLength - 1).join("").trimEnd() + "…" : plain;
}

type Project = NonNullable<ArticleSummaryFilter["project"]>;

export function noteProjectOptions(associations: Project[], projects: Project[]) {
  const known = new Map(projects.map((project) => [project.id, project]));
  const byTitle = new Map(projects.map((project) => [project.title, project]));
  const options = new Map<string, { value: string; label: string; project: Project }>();
  for (const association of associations) {
    const project = association.id
      ? known.get(association.id) ?? association
      : byTitle.get(association.title) ?? association;
    const value = project.id ? "id:" + project.id : "title:" + project.title;
    options.set(value, { value, label: project.title || "原关联项目", project });
  }
  return Array.from(options.values()).sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
}
