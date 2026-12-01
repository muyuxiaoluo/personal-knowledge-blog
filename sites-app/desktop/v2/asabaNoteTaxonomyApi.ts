import { invoke } from "@tauri-apps/api/core";
import { loadAsabaProviderSettings } from "../../app/asaba-provider-settings";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { Article } from "../../app/types";
import { plainNoteExcerpt } from "./asabaNoteCatalog";
import { withAsabaNoteCategory, type AsabaNoteCategory } from "./asabaNoteTaxonomy";

export type NoteTaxonomySuggestion = {
  id: string;
  category: AsabaNoteCategory;
  tags: string[];
  projectId: string | null;
  summary: string | null;
};

type TaxonomyNote = Pick<Article, "id" | "title" | "body">;
export type TaxonomyProject = Pick<ProjectSummary, "id" | "title" | "status" | "isDraft">;

export async function suggestNoteTaxonomy(
  notes: readonly TaxonomyNote[], projects: readonly TaxonomyProject[],
  repository: Pick<SqliteArticleRepository, "listSummaryFacets">,
) {
  const { model, apiBaseUrl } = loadAsabaProviderSettings();
  if (!model) throw new Error("请在「快捷入口与工具」选择模型。");
  const { tags } = await repository.listSummaryFacets();
  return invoke<NoteTaxonomySuggestion[]>("asaba_suggest_note_taxonomy", {
    notes: notes.map(({ id, title, body }) => ({ id, title: title || "未命名笔记", excerpt: plainNoteExcerpt(body, 400) })),
    existingTags: tags.slice(0, 40),
    projects: projects.filter(({ status, isDraft }) => status !== "completed" && !isDraft).slice(0, 30).map(({ id, title }) => ({ id, title })),
    model, apiBaseUrl,
  });
}

export function applyNoteTaxonomy(note: Article, suggestion: NoteTaxonomySuggestion, projects: readonly TaxonomyProject[]): Article {
  const project = projects.find(({ id, status, isDraft }) => id === suggestion.projectId && status !== "completed" && !isDraft);
  return {
    ...withAsabaNoteCategory(note, suggestion.category),
    tags: suggestion.tags,
    projectId: project?.id ?? note.projectId,
    project: project?.title ?? note.project,
    summary: note.summary.trim() ? note.summary : suggestion.summary || note.summary,
  };
}

export function taxonomyError(error: unknown, fallback: string) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : fallback;
}
