import { useState, type FormEvent } from "react";
import { localDate } from "../../app/date-helpers";
import type { Project } from "../../app/project-types";
import { Button } from "../DesktopControls";
import { daysSince, type ProjectQuestion } from "./asabaProjectList";
import { cleanCheckpointText } from "./asabaProjectText";

type Props = {
  project: Project;
  lastProgressAt: string;
  busy: boolean;
  agentBusy: boolean;
  onAsk: (question: ProjectQuestion) => void;
  onSaveOutcome: (value: string) => Promise<boolean>;
  onSaveCheckpoint: (value: string, markChecked?: boolean) => Promise<boolean>;
};

export function AsabaProjectOverview({ project, lastProgressAt, busy, agentBusy, onAsk, onSaveOutcome, onSaveCheckpoint }: Props) {
  const [draft, setDraft] = useState<{ field: "outcome" | "checkpoint"; value: string } | null>(null);
  const maintenance = project.workspaceKind === "maintenance";
  const archived = project.status === "completed";
  const checkpointLabel = maintenance ? "最近巡检结论" : "当前断点";
  const outcomeLabel = maintenance ? "运行简介" : "项目目标";
  const days = daysSince(lastProgressAt);
  const inspection = daysSince(project.lastCheckedAt);
  const checkpoint = cleanCheckpointText(project.checkpoint ?? "");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const saved = draft.field === "outcome" ? await onSaveOutcome(draft.value) : await onSaveCheckpoint(draft.value);
    if (saved) setDraft(null);
  }

  function edit(field: "outcome" | "checkpoint") {
    setDraft({ field, value: field === "checkpoint" ? checkpoint : project.outcome });
  }

  return <section className="asaba-v2-card asaba-v2-detail-group">
    <div className="asaba-v2-card-head">
      <h2 className="asaba-v2-card-title">{maintenance ? "运行速览" : "目标与当前断点"}</h2>
      <Button size="small" variant="ghost" disabled={busy || Boolean(draft)} onClick={() => edit("outcome")}>编辑{outcomeLabel}</Button>
    </div>
    <p className="asaba-v2-card-summary">{project.outcome || `暂无${outcomeLabel}`}</p>
    <div className="asaba-v2-soft-box">
      <div className="asaba-v2-card-head">
        <h3>{checkpointLabel}</h3>
        {!archived && <Button size="small" variant="ghost" disabled={busy || Boolean(draft)} onClick={() => edit("checkpoint")}>编辑</Button>}
      </div>
      <p className="asaba-v2-card-summary">{checkpoint || (maintenance ? "尚未记录结论" : "记下上次停在哪，方便下次接着做。")}</p>
    </div>
    {draft && <form className="asaba-v2-inline-form" onSubmit={(event) => void save(event)}>
      <label className="asaba-v2-field">{draft.field === "checkpoint" ? checkpointLabel : outcomeLabel}
        <textarea rows={3} value={draft.value} maxLength={draft.field === "checkpoint" ? 400 : 1200}
          onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
      </label>
      <div className="asaba-v2-card-actions">
        <Button size="small" type="submit" disabled={busy || (draft.field === "outcome" && !draft.value.trim())}>保存</Button>
        <Button size="small" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
      </div>
    </form>}
    {maintenance && <>
      <p className={inspection === null || inspection > 21 ? "asaba-v2-project-warm" : "asaba-v2-card-meta"}>
        {inspection === null ? "尚未巡检。有空时可以看一眼近期日志。"
          : `上次巡检 ${localDate(new Date(project.lastCheckedAt!))}${inspection > 21 ? ` · 已隔 ${inspection} 天，可以看一眼近期日志。` : ""}`}
      </p>
      {!archived && <div className="asaba-v2-card-actions">
        <Button size="small" variant="secondary" disabled={agentBusy} onClick={() => onAsk("inspect")}>让浅羽排查日志/隐患</Button>
        <Button size="small" variant="ghost" disabled={busy || Boolean(draft)}
          onClick={() => void onSaveCheckpoint(project.checkpoint ?? "", true)}>记为今日已巡检</Button>
      </div>}
    </>}
    {!maintenance && !archived && days !== null && days >= 10 && <div className="asaba-v2-soft-box asaba-v2-project-warm-box">
      <p>已隔 {days} 天未推进，记忆可能已生疏</p>
      <Button size="small" variant="ghost" disabled={agentBusy} onClick={() => onAsk("resume")}>让浅羽帮我重新接上</Button>
    </div>}
  </section>;
}
