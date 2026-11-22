import { useEffect, useRef, useState } from "react";
import type { Milestone, MilestoneStatus } from "../../app/project-types";
import { Button, SelectMenu } from "../DesktopControls";

const statusOptions = [
  { value: "planned", label: "计划中" },
  { value: "current", label: "进行中" },
  { value: "completed", label: "已完成" },
  { value: "superseded", label: "已替代" },
];
const dateKinds = [{ value: "target", label: "目标日" }, { value: "deadline", label: "截止日" }];

type Props = {
  projectId: string;
  milestones: Milestone[];
  busy: boolean;
  onSave: (draft: Milestone, original?: Milestone) => Promise<boolean>;
};

export default function AsabaProjectMilestones({ projectId, milestones, busy, onSave }: Props) {
  const [draft, setDraft] = useState<Milestone | null>(null);
  const editorRef = useRef<HTMLFormElement>(null);
  const editingId = draft?.id;

  useEffect(() => {
    if (editingId !== undefined) editorRef.current?.scrollIntoView({ block: "nearest" });
  }, [editingId]);

  function startNew() {
    setDraft({
      id: "", projectId, title: "", definitionOfDone: "",
      status: milestones.some(({ status }) => status === "current" || status === "planned") ? "planned" : "current",
      dueDate: "", dueDateKind: "deadline", createdAt: "", updatedAt: "",
      sortOrder: Math.max(0, ...milestones.map(({ sortOrder }) => sortOrder)) + 10,
    });
  }

  function renderEditor(item: Milestone) {
    return (
      <form ref={editorRef} className="asaba-v2-inline-form asaba-v2-milestone-editor" onSubmit={async (event) => {
        event.preventDefault();
        const original = milestones.find(({ id }) => id === item.id);
        if (item.title.trim() && await onSave({ ...item, dueDateKind: item.dueDate ? item.dueDateKind ?? "deadline" : null }, original)) setDraft(null);
      }}>
        <label className="asaba-v2-field">里程碑名称<input required value={item.title} onChange={(event) => setDraft({ ...item, title: event.target.value })} /></label>
        <div className="asaba-v2-milestone-fields">
          <div className="asaba-v2-field">
            <span>状态</span>
            <SelectMenu label="里程碑状态" value={item.status} options={statusOptions} onChange={(value) => setDraft({ ...item, status: value as MilestoneStatus })} />
          </div>
          <label className="asaba-v2-field">日期<input type="date" value={item.dueDate} onChange={(event) => setDraft({ ...item, dueDate: event.target.value })} /></label>
          <div className="asaba-v2-field">
            <span>日期类型</span>
            <SelectMenu label="日期类型" value={item.dueDateKind ?? "deadline"} options={dateKinds} onChange={(value) => setDraft({ ...item, dueDateKind: value as Milestone["dueDateKind"] })} />
          </div>
        </div>
        <div className="asaba-v2-card-actions">
          <Button size="small" type="submit" disabled={busy || !item.title.trim()}>保存里程碑</Button>
          <Button size="small" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
        </div>
      </form>
    );
  }

  return (
    <section className="asaba-v2-card asaba-v2-detail-group" aria-label="里程碑">
      <div className="asaba-v2-card-head">
        <h2 className="asaba-v2-card-title">里程碑</h2>
        <Button size="small" disabled={busy || !!draft} onClick={startNew}>新增里程碑</Button>
      </div>
      {draft?.id === "" && renderEditor(draft)}
      {milestones.map((item) => (
        <div className="asaba-v2-milestone-item" key={item.id}>
          <div className="asaba-v2-task-row">
            <div>
              <strong>{item.title}</strong>
              <small>{statusOptions.find(({ value }) => value === item.status)?.label}{item.dueDate && ` · ${item.dueDateKind === "target" ? "目标日" : "截止日"} ${item.dueDate}`}</small>
            </div>
            <Button size="small" variant="ghost" aria-expanded={draft?.id === item.id} aria-label={`编辑里程碑 ${item.title}`}
              disabled={busy || !!draft} onClick={() => setDraft({ ...item })}>编辑</Button>
          </div>
          {draft?.id === item.id && renderEditor(draft)}
        </div>
      ))}
      {!milestones.length && !draft && <p className="asaba-v2-card-meta">暂无里程碑</p>}
    </section>
  );
}
