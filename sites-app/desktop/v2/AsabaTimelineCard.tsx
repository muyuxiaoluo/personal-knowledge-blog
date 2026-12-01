import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../DesktopControls";

type Timeline = {
  enabled: boolean;
  supported: boolean;
  day: string;
  applications: { application: string; seconds: number }[];
  recent: { application: string; windowTitle?: string; startedAt: string; endedAt: string }[];
};

function duration(seconds: number) {
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

const timeFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间未知" : timeFormat.format(date);
}

export default function AsabaTimelineCard() {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isTauri() || saving) return;
    let active = true;
    const refresh = () => void invoke<Timeline>("asaba_window_timeline").then((state) => {
      if (active) { setTimeline(state); setError(""); }
    }).catch((reason) => {
      if (active) setError(typeof reason === "string" ? reason : "无法读取窗口时间轴。");
    });
    refresh();
    const timer = expanded && timeline?.enabled ? window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000) : undefined;
    return () => {
      active = false;
      if (timer !== undefined) clearInterval(timer);
    };
  }, [expanded, saving, timeline?.enabled]);

  async function toggle() {
    if (!timeline?.supported || saving) return;
    setSaving(true);
    try {
      setTimeline(await invoke<Timeline>("asaba_set_window_timeline", { enabled: !timeline.enabled }));
      setError("");
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "无法切换窗口时间轴。");
    } finally { setSaving(false); }
  }

  return (
    <section className="asaba-v2-data-safety-settings asaba-v2-timeline" aria-label="窗口时间轴">
      <div className="asaba-v2-ambient-row">
        <strong>窗口时间轴</strong>
        {timeline?.supported && <Button size="small" variant="ghost" disabled={saving} aria-pressed={timeline.enabled}
          onClick={() => void toggle()}>{timeline.enabled ? "暂停记录" : "开启记录"}</Button>}
      </div>
      <p className="asaba-v2-card-meta">仅记录前台应用、窗口标题与停留时间。不截屏，不运行本地模型。</p>
      {error && <span className="asaba-v2-card-meta" role="status">{error}</span>}
      {timeline?.supported === false && <small>窗口时间轴目前支持 Windows。</small>}
      {timeline?.supported && (
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>查看今日记录 · {timeline.enabled ? "记录中" : "已暂停"}</summary>
          <div className="asaba-v2-timeline-body">
            {timeline.applications.map(({ application, seconds }) => (
              <div key={application} className="asaba-v2-timeline-total">
                <span>{application}</span><small>{duration(seconds)}</small>
                <progress aria-label={`${application} 停留时长`} value={seconds} max={Math.max(1, timeline.applications[0].seconds)} />
              </div>
            ))}
            {timeline.recent.length ? <ol>
              {timeline.recent.map((segment, index) => (
                <li key={`${segment.startedAt}-${index}`}>
                  <time dateTime={segment.startedAt}>{formatTime(segment.startedAt)}–{formatTime(segment.endedAt)}</time>
                  <span title={segment.application}>{segment.windowTitle || segment.application}</span>
                </li>
              ))}
            </ol> : <p className="asaba-v2-card-meta">今天还没有可显示的窗口记录。</p>}
          </div>
        </details>
      )}
    </section>
  );
}
