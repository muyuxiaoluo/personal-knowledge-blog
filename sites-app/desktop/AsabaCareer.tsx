import { useState, type FormEvent } from "react";
import { careerUnknown, type CareerReport, type CareerReview } from "../app/asaba-career";
import type { ResearchReport } from "../app/asaba-worker";
import { Button, SelectMenu } from "./DesktopControls";
import { openUrl } from "@tauri-apps/plugin-opener";

export function CareerSources({ report }: { report: ResearchReport }) {
  const [error, setError] = useState("");
  return <details><summary>调研依据 · {report.sources.length} 个来源 · {report.positions.length} 个岗位</summary>
    <ul>{report.positions.map(position => <li key={position.sourceId}>[{position.sourceId}] {position.company} · {position.role} · {position.requirements.join("、")}</li>)}</ul>
    <ul>{report.sources.map(source => <li key={source.id}>[{source.id}] <Button size="small" variant="ghost" onClick={() => void openUrl(source.url).catch(cause => setError(String(cause)))}>{source.title || source.url}</Button> · {source.readAt ? "已读取正文" : "搜索摘要"}</li>)}</ul>
    {report.limitations.map((item, index) => <p key={index}>{item}</p>)}
    {error && <p role="status">{error}</p>}
  </details>;
}

export function CareerReviewDialog({ jobId, report, initialProjectId, initialSnapshot, projects, onSnapshot, onSave, onClose }: {
  jobId: string; report: CareerReport; initialProjectId: string | null; initialSnapshot: string | null;
  projects: { id: string; title: string; planningMode: string }[];
  onSnapshot: (projectId: string) => Promise<{ snapshot: string; current: string[] }>;
  onSave: (jobId: string, review: CareerReview) => Promise<void>;
  onClose: () => void;
}) {
  const route = report.route!;
  const [title, setTitle] = useState(route.title);
  const [outcome, setOutcome] = useState(route.outcome);
  const [stages, setStages] = useState(() => route.stages.map(stage => ({ ...stage, selected: true })));
  const [action, setAction] = useState(route.nextAction);
  const [useAction, setUseAction] = useState(false);
  const [projectId, setProjectId] = useState(projects.some(project => project.id === initialProjectId) ? initialProjectId ?? "" : "");
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [current, setCurrent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialProjectId && !projects.some(project => project.id === initialProjectId) ? "原项目已不可用，请选择保存去向。" : "");
  const selected = projects.find(project => project.id === projectId);
  async function verify() {
    setBusy(true); setError("");
    try {
      const checked = await onSnapshot(projectId);
      setSnapshot(checked.snapshot);
      setCurrent(checked.current);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await onSave(jobId, { title, outcome, stages: stages.filter(stage => stage.selected)
        .map(({ title, done, sourceIds }) => ({ title, done, sourceIds })), action: useAction ? action : "", projectId: projectId || null, snapshot: projectId ? snapshot : null });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  const setStage = (index: number, patch: Partial<(typeof stages)[number]>) =>
    setStages(items => items.map((item, i) => i === index ? { ...item, ...patch } : item));
  return <div className="focus-recovery-backdrop"><section className="focus-recovery-dialog career-review-dialog" role="dialog" aria-modal="true" aria-label="确认求职路线">
    <h2>确认求职路线</h2>
    <CareerSources report={report.research} />
    {route.gaps.some(item => item.evidence) && <p>报告中引用的背景会随项目积累一起保存。</p>}
    {route.gaps.map((item, index) => <article key={index}>
      <strong>{item.requirement} [{item.sourceIds.join(" · ")}]</strong>
      {item.evidence && <p>已提供的能力依据 · {item.evidence}</p>}
      {item.unknown && <p>待验证 · {careerUnknown(item.unknown)}</p>}
    </article>)}
    <form onSubmit={event => void save(event)}>
      <SelectMenu label="保存去向" value={projectId} onChange={value => { setProjectId(value); setSnapshot(null); setCurrent([]); setError(""); }}
        options={[{ value: "", label: "新建求职项目" }, ...projects.map(project => ({ value: project.id, label: project.title }))]} />
      {selected && <div>
        <Button type="button" size="small" disabled={busy} onClick={() => void verify()}>核对当前项目</Button>
        {current.map((text, index) => <p key={index}>{text}</p>)}
        {selected.planningMode === "direct" && <p>选中的路线内容保存到项目积累。</p>}
      </div>}
      <label>{selected ? "报告名称" : "新项目名称"}<input value={title} onChange={event => setTitle(event.target.value)} maxLength={100} required /></label>
      <label>期望结果<textarea value={outcome} onChange={event => setOutcome(event.target.value)} maxLength={320} required /></label>
      {stages.map((stage, index) => <fieldset key={index}>
        <legend><label><input type="checkbox" checked={stage.selected} onChange={event => setStage(index, { selected: event.target.checked })} /> 采用阶段 {index + 1} · [{stage.sourceIds.join(" · ")}]</label></legend>
        {stage.selected && <>
          <label>阶段名称<input value={stage.title} onChange={event => setStage(index, { title: event.target.value })} maxLength={100} required /></label>
          <label>完成标准<textarea value={stage.done} onChange={event => setStage(index, { done: event.target.value })} maxLength={320} required /></label>
        </>}
      </fieldset>)}
      {route.nextAction && <label className="career-review-check"><input type="checkbox" checked={useAction} onChange={event => setUseAction(event.target.checked)} /> 追加一条行动</label>}
      {useAction && <label>行动名称<input value={action} onChange={event => setAction(event.target.value)} maxLength={200} required /></label>}
      {error && <p role="status">{error}</p>}
      <footer><Button type="button" disabled={busy} onClick={onClose}>返回</Button><Button type="submit" variant="primary" disabled={busy || Boolean(projectId && !snapshot)}>确认保存</Button></footer>
    </form>
  </section></div>;
}
