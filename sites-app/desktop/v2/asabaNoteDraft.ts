import type { Article } from "../../app/types";

const newNote: Article = {
  id: "", slug: "", collection: "notes", collectionLabel: "笔记",
  title: "", created: "", updated: "", branch: "已整理", subbranch: "",
  stage: "常青", validity: "", category: "uncategorized", tags: [], type: "记录",
  project: "", projectId: "", confidence: "", source: ["自写"], reviewDate: "",
  summary: "", next: "", body: "",
};

export function noteDraftFields(note: Article | null, projects: Array<{ id: string; title: string }>) {
  const legacyProject = note?.project && projects.find((project) => project.title === note.project);
  return {
    title: note?.title ?? "",
    body: note?.body ?? "",
    tags: note?.tags.join("，") ?? "",
    projectId: note?.projectId || (legacyProject ? legacyProject.id : ""),
  };
}

export function buildNoteDraft(
  original: Article | null,
  fields: ReturnType<typeof noteDraftFields>,
  projects: Array<{ id: string; title: string }>,
): Article {
  const project = projects.find(({ id }) => id === fields.projectId);
  const bodyChanged = fields.body !== original?.body;
  return {
    ...(original ?? newNote),
    title: fields.title.trim(),
    body: fields.body,
    summary: bodyChanged
      ? Array.from(fields.body.replace(/\s+/g, " ").trim()).slice(0, 140).join("")
      : original?.summary ?? "",
    tags: original && fields.tags === original.tags.join("，")
      ? original.tags
      : [...new Set(fields.tags.split(/[,，、\n]/).map((tag) => tag.trim()).filter(Boolean))],
    projectId: fields.projectId,
    project: project?.title ?? (original && noteDraftFields(original, projects).projectId === fields.projectId ? original.project : ""),
  };
}
