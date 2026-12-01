import { useState, type FormEvent } from "react";
import type { ProjectRunbookItem } from "../../app/project-types";
import { Button, useConfirmDialog } from "../DesktopControls";

type Props = {
  items: ProjectRunbookItem[];
  busy: boolean;
  onSave: (items: ProjectRunbookItem[]) => Promise<boolean>;
  onNotice: (notice: string) => void;
};

export function AsabaProjectRunbook({ items, busy, onSave, onNotice }: Props) {
  const confirm = useConfirmDialog();
  const [draft, setDraft] = useState<ProjectRunbookItem | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft?.label.trim() || !draft.command.trim()) return;
    const item = { ...draft, label: draft.label.trim(), command: draft.command.trim(), note: draft.note?.trim() || undefined };
    const next = items.some(({ id }) => id === item.id)
      ? items.map((current) => current.id === item.id ? item : current)
      : [...items, item];
    if (await onSave(next)) setDraft(null);
  }

  async function remove(item: ProjectRunbookItem) {
    if (await confirm({ title: "删除这条指令备忘？", subject: item.label, description: "将从本项目的常用指令中移除。", confirmLabel: "删除", tone: "danger" })) {
      await onSave(items.filter(({ id }) => id !== item.id));
    }
  }

  async function copy(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      onNotice("已复制指令。");
    } catch {
      onNotice("复制失败，可以选中指令手动复制。");
    }
  }

  return (
    <section className="asaba-v2-card asaba-v2-detail-group">
      <div className="asaba-v2-card-head">
        <h2 className="asaba-v2-card-title">常用指令与运维备忘</h2>
        <Button size="small" disabled={busy || Boolean(draft)} onClick={() => setDraft({ id: crypto.randomUUID(), label: "", command: "", privateOnly: true })}>新增指令</Button>
      </div>
      {draft && <form className="asaba-v2-inline-form asaba-v2-soft-box" onSubmit={(event) => void save(event)}>
        <label className="asaba-v2-field">名称<input required value={draft.label} maxLength={80} onChange={(event) => setDraft({ ...draft, label: event.target.value })} /></label>
        <label className="asaba-v2-field">命令或步骤<textarea required rows={3} value={draft.command} onChange={(event) => setDraft({ ...draft, command: event.target.value })} /></label>
        <label className="asaba-v2-field">备注（可选）<textarea rows={2} value={draft.note ?? ""} onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></label>
        <label className="asaba-v2-project-timeline-filter">
          <input type="checkbox" checked={Boolean(draft.privateOnly)} onChange={(event) => setDraft({ ...draft, privateOnly: event.target.checked })} />
          仅本机备忘，不发给 AI
        </label>
        <div className="asaba-v2-card-actions">
          <Button size="small" type="submit" disabled={busy || !draft.label.trim() || !draft.command.trim()}>保存指令</Button>
          <Button size="small" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
        </div>
      </form>}
      {items.map((item) => (
        <article className="asaba-v2-soft-box" key={item.id}>
          <div className="asaba-v2-card-head"><strong>{item.label}</strong>{item.privateOnly && <span className="asaba-v2-pill">🔒 仅本机</span>}</div>
          <pre className="asaba-v2-runbook-command"><code>{item.command}</code></pre>
          {item.note && <p className="asaba-v2-card-meta">{item.note}</p>}
          <div className="asaba-v2-card-actions">
            <Button size="small" variant="secondary" onClick={() => void copy(item.command)}>复制指令</Button>
            <Button size="small" variant="ghost" disabled={busy || Boolean(draft)} onClick={() => setDraft(item)}>编辑</Button>
            <Button size="small" variant="ghost" disabled={busy || Boolean(draft)} onClick={() => void remove(item)}>删除</Button>
          </div>
        </article>
      ))}
      {items.length === 0 && !draft && <p className="asaba-v2-card-meta">暂无常用指令</p>}
    </section>
  );
}
