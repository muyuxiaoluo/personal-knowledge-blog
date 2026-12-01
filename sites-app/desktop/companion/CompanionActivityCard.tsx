import { Button } from "../DesktopControls";
import type { HubActivity, HubTask } from "./companionHubApi";

export function CompanionActivityCard({ activity, tasks, busy, asking, onSync, onComplete }: {
  activity: HubActivity;
  tasks: HubTask[];
  busy: boolean;
  asking: boolean;
  onSync: (prompt: string) => void;
  onComplete: (taskId: string) => Promise<void>;
}) {
  const application = activity.enabled ? activity.application?.replace(/\.exe$/i, "") : undefined;
  if (!application && !tasks.length) return null;
  return <section className="companion-activity" aria-label="此刻动态与顺手待办">
    {application && activity.minutes !== null && <div className="companion-activity-row">
      <span title={activity.recentWindowTitle ? `最近窗口：${activity.recentWindowTitle}` : undefined}>
        今日在 {application} 停留 {activity.minutes < 1 ? "不到 1 分钟" : `${activity.minutes} 分钟`}
      </span>
      <Button size="small" variant="ghost" disabled={asking} onClick={() => onSync(
        `请根据今天的本地窗口时间轴和活跃项目，核对与 ${JSON.stringify(application)} 有关的工作断点。窗口记录仅作线索。若能确定对应项目且有足够进展依据，请生成一张更新断点的轻确认卡；否则简短询问我需要补充什么。`,
      )}>同步断点</Button>
    </div>}
    {!!tasks.length && <ul className="companion-quick-tasks" aria-label="顺手待办">
      {tasks.slice(0, 2).map((task) => <li className="companion-activity-row" key={task.id}>
        <Button size="small" variant="ghost" iconOnly aria-label={`完成 ${task.title}`} disabled={busy}
          onClick={() => void onComplete(task.id)}>✓</Button>
        <span title={`${task.projectTitle} · ${task.title}`}>{task.title}</span>
      </li>)}
    </ul>}
  </section>;
}
