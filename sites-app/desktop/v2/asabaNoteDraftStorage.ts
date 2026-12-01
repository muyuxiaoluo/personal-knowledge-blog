import type { Article } from "../../app/types";

const prefix = "asaba.note-draft:";
const version = 1;
const textFields = ["title", "body", "category", "branch", "project", "projectId", "summary"] as const;
const listFields = ["tags", "source"] as const;
const fields = [...textFields, ...listFields];
type DraftChanges = Partial<Pick<Article, typeof fields[number]>>;

export type StoredNoteDraft = {
  key: string;
  noteId: string;
  title: string;
  savedAt: string;
  changes: DraftChanges;
};

export function noteDraftKey(noteId: string) {
  return `note:${noteId || "__new__"}`;
}

function sameField(value: string | string[] | undefined, baseline: typeof value) {
  if (Array.isArray(value)) {
    return Array.isArray(baseline) && value.length === baseline.length && value.every((item, index) => item === baseline[index]);
  }
  return (value ?? "") === (baseline ?? "");
}

export function isNoteDraftDirty(draft: Article, baseline: Article) {
  return fields.some((field) => !sameField(draft[field], baseline[field]));
}

export function saveNoteDraft(draft: Article, baseline: Article): boolean {
  const changes: DraftChanges = {};
  for (const field of textFields) {
    if (!sameField(draft[field], baseline[field])) changes[field] = draft[field] ?? "";
  }
  for (const field of listFields) {
    if (!sameField(draft[field], baseline[field])) changes[field] = draft[field];
  }
  if (!Object.keys(changes).length) return false;

  const key = noteDraftKey(draft.id);
  try {
    localStorage.setItem(prefix + key, JSON.stringify({
      version, key, noteId: draft.id, title: draft.title, savedAt: new Date().toISOString(), changes,
    }));
    return true;
  } catch {
    return false;
  }
}

export function loadNoteDraft(key: string): StoredNoteDraft | null {
  try {
    const raw = localStorage.getItem(prefix + key);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (record?.version !== version || record.key !== key || typeof record.noteId !== "string"
      || noteDraftKey(record.noteId) !== key || typeof record.title !== "string"
      || typeof record.savedAt !== "string" || !Number.isFinite(Date.parse(record.savedAt))
      || !record.changes || typeof record.changes !== "object") return null;

    const changes: DraftChanges = {};
    for (const field of textFields) {
      const value: unknown = record.changes[field];
      if (value === undefined) continue;
      if (typeof value !== "string") return null;
      changes[field] = value;
    }
    for (const field of listFields) {
      const value: unknown = record.changes[field];
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
      changes[field] = value;
    }
    if (!Object.keys(changes).length) return null;
    return { key, noteId: record.noteId, title: record.title, savedAt: record.savedAt, changes };
  } catch {
    return null;
  }
}

export function listNoteDrafts(): StoredNoteDraft[] {
  const drafts: StoredNoteDraft[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const draft = loadNoteDraft(key.slice(prefix.length));
      if (draft) drafts.push(draft);
    }
  } catch {
    // Keep any entries already read if storage becomes inaccessible.
  }
  return drafts.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
}

export function clearNoteDraft(key: string): boolean {
  try {
    localStorage.removeItem(prefix + key);
    return true;
  } catch {
    return false;
  }
}
