import { useEffect, useMemo, useState } from "react";
import type { FocusSession } from "../../app/work-types";
import { Button, SelectMenu } from "../DesktopControls";
import type { HubProject } from "./companionHubApi";

function FocusClock({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const start = Date.parse(startedAt);
  const elapsed = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  return <time dateTime={`PT${elapsed}S`}>{minutes}:{seconds}</time>;
}

export function CompanionFocusBadge({ focus }: { focus: FocusSession }) {
  return <span className="companion-focus-badge" aria-label="正在投入">
    <span aria-hidden="true">⏱</span> <FocusClock startedAt={focus.startedAt} />
  </span>;
}

export function CompanionFocusBar({ projects, focus, busy, loaded, onStart, onStop }: {
  projects: HubProject[];
  focus: FocusSession | null;
  busy: boolean;
  loaded: boolean;
  onStart: (projectId: string | null) => Promise<void>;
  onStop: (sessionId: string) => Promise<void>;
}) {
  const [projectId, setProjectId] = useState("");
  const options = useMemo(() => [
    { value: "", label: "自由专注" },
    ...projects.map(({ id, title }) => ({ value: id, label: title })),
  ], [projects]);
  const selected = projects.some(({ id }) => id === projectId) ? projectId : "";
  return <section className="companion-focus-bar" aria-label="投入计时">
    {focus
      ? <>
        <strong className="companion-focus-label" title={focus.label}>{focus.label}</strong>
        <FocusClock startedAt={focus.startedAt} />
        <Button size="small" variant="secondary" disabled={busy} onClick={() => void onStop(focus.id)}>结束记录</Button>
      </>
      : <>
        <SelectMenu inline className="companion-focus-select" label="投入项目" value={selected} options={options}
          disabled={!loaded || busy} onChange={setProjectId} />
        <Button size="small" variant="primary" disabled={!loaded || busy} onClick={() => void onStart(selected || null)}>开始投入</Button>
      </>}
  </section>;
}
