import { invoke } from "@tauri-apps/api/core";

export type ProjectMarkdownFile = { path: string; name: string; folderName?: string; modifiedAt: string | null; size: number };
export type MountedProjectDoc = Omit<ProjectMarkdownFile, "size"> & { exists: boolean; size: number | null };
type ProjectMarkdownDoc = Omit<ProjectMarkdownFile, "size"> & { content: string };

export const asabaProjectDocsApi = {
  list: (projectId: string) => invoke<{ files: ProjectMarkdownFile[]; truncated: boolean }>(
    "asaba_project_list_markdown_files", { projectId },
  ),
  status: (projectId: string, paths: string[]) => invoke<MountedProjectDoc[]>(
    "asaba_project_mounted_docs_status", { projectId, paths },
  ),
  read: (projectId: string, relativePath: string) => invoke<ProjectMarkdownDoc>(
    "asaba_project_read_markdown_doc", { projectId, relativePath },
  ),
};

export function projectDocName(path: string) {
  return path.split("/").at(-1) || path;
}

export function projectDocError(error: unknown, fallback: string) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : fallback;
}
