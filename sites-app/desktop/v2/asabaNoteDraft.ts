import type { Article } from "../../app/types";
import { plainNoteExcerpt } from "./asabaNoteCatalog";

const newNote: Article = {
  id: "", slug: "", collection: "notes", collectionLabel: "笔记",
  title: "", created: "", updated: "", branch: "已整理", subbranch: "",
  stage: "常青", validity: "", category: "uncategorized", tags: [], type: "记录",
  project: "", projectId: "", confidence: "", source: ["自写"], reviewDate: "",
  summary: "", next: "", body: "",
};

export function createNoteDraft(): Article {
  return { ...newNote, source: [...newNote.source], tags: [] };
}

export function prepareNoteForSave(draft: Article, original: Article | null): Article {
  return {
    ...draft,
    title: draft.title.trim(),
    summary: draft.body === original?.body ? draft.summary || original.summary : plainNoteExcerpt(draft.body),
  };
}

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
  return prepareNoteForSave({
    ...(original ?? createNoteDraft()),
    title: fields.title,
    body: fields.body,
    tags: original && fields.tags === original.tags.join("，")
      ? original.tags
      : [...new Set(fields.tags.split(/[,，、\n]/).map((tag) => tag.trim()).filter(Boolean))],
    projectId: fields.projectId,
    project: project?.title ?? (original && noteDraftFields(original, projects).projectId === fields.projectId ? original.project : ""),
  }, original);
}
