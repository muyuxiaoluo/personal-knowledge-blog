import { Button } from "../DesktopControls";
import type { StoredNoteDraft } from "./asabaNoteDraftStorage";

const draftTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

export function AsabaNoteDraftBanner({ drafts, reading = false, busy, onResume, onDiscard }: {
  drafts: StoredNoteDraft[];
  reading?: boolean;
  busy: boolean;
  onResume: (draft: StoredNoteDraft) => void;
  onDiscard: (draft: StoredNoteDraft) => void;
}) {
  if (!drafts.length) return null;
  return (
    <div className="asaba-note-drafts" role="region" aria-label="未保存的笔记草稿">
      {drafts.map((draft) => (
        <div className="asaba-note-draft" key={draft.key}>
          <span>草稿 · <strong>{draft.title.trim() || "未命名笔记"}</strong></span>
          <time dateTime={draft.savedAt}>{draftTime.format(new Date(draft.savedAt))}</time>
          <div className="asaba-v2-head-actions">
            <Button size="small" variant="secondary" disabled={busy} onClick={() => onResume(draft)}>
              {reading ? "恢复上次未保存编辑" : "继续编辑"}
            </Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => onDiscard(draft)}>丢弃草稿</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
