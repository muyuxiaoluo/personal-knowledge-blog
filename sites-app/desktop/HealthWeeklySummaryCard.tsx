import { dietStructureForMeal, summarizeHealthWeek } from "../app/health-diet-structure";
import { formatSleepDuration, resolveSleepMinutes } from "../app/health-helpers";
import type { HealthDailyLog, HealthMeal } from "../app/health-types";
import { Button } from "./DesktopControls";

export function HealthWeeklySummaryCard({ logs, meals, today }: {
  logs: HealthDailyLog[]; meals: HealthMeal[]; today: string;
}) {
  const week = summarizeHealthWeek(logs, meals, today);
  return <section className="health-card health-weekly" aria-label="近 7 天作息与饮食">
    <header><h2>近 7 天作息与饮食</h2><p>按已保存记录统计，缺记的日期不计入平均。</p></header>
    <dl>
      <div><dt>平均睡眠</dt><dd>{formatSleepDuration(week.averageSleep)}</dd></div>
      <div><dt>平均步数</dt><dd>{week.averageSteps === null ? "未记录" : `${week.averageSteps.toLocaleString("zh-CN")} 步`}</dd></div>
      <div><dt>记录餐食</dt><dd>{week.mealCount} 餐</dd></div>
      <div><dt>未见蔬菜</dt><dd>{week.mealsWithoutVegetables} 餐</dd></div>
      <div><dt>晚餐偏晚</dt><dd>{week.lateDinnerDays} 天</dd></div>
    </dl>
    {week.feelings.length > 0 && <ul className="health-week-feelings" aria-label="体感与对应睡眠">
      {week.feelings.map(({ date, tags, sleepMinutes }) => <li key={date}>
        <time dateTime={date}>{date.slice(5)}</time><span>{tags.join(" · ")}</span><span>睡眠 {formatSleepDuration(sleepMinutes)}</span>
      </li>)}
    </ul>}
  </section>;
}

export function HealthTrends({ today, logs, meals, onDate }: {
  today: string; logs: HealthDailyLog[]; meals: HealthMeal[]; onDate: (date: string) => void;
}) {
  const daily = new Map(logs.map((log) => [log.date, log]));
  const mealsByDay = new Map<string, HealthMeal[]>();
  for (const meal of meals) {
    if (!meal.description.trim()) continue;
    const rows = mealsByDay.get(meal.date) ?? [];
    rows.push(meal);
    mealsByDay.set(meal.date, rows);
  }
  const dates = Array.from(new Set([...daily.keys(), ...mealsByDay.keys()])).filter((date) => date <= today).sort().reverse();
  return <div className="health-trends">
    <HealthWeeklySummaryCard logs={logs} meals={meals} today={today} />
    <section className="health-card health-history-card">
      <header className="health-weekly"><h2>近 28 天记录</h2></header>
      {dates.length > 0 ? <div className="health-history-table">
        <header className="health-history-grid"><span>日期</span><span>睡眠</span><span>步数</span><span>体感</span><span>饮食结构</span></header>
        {dates.map((date) => {
          const log = daily.get(date);
          const recorded = mealsByDay.get(date) ?? [];
          const tags = Array.from(new Set(recorded.flatMap(dietStructureForMeal)));
          return <Button key={date} variant="quiet" onClick={() => onDate(date)}>
            <span className="health-history-grid">
              <strong>{date}</strong>
              <span>{log ? formatSleepDuration(resolveSleepMinutes(log)) : "—"}</span>
              <span>{log?.steps?.toLocaleString("zh-CN") ?? "—"}</span>
              <span>{log?.feelingTags.join(" · ") || "—"}</span>
              <span>{recorded.length ? `${recorded.length} 餐${tags.length ? ` · ${tags.join(" · ")}` : ""}` : "—"}</span>
            </span>
          </Button>;
        })}
      </div> : <div className="health-empty">保存睡眠、步数或餐食后，可在这里回看。</div>}
    </section>
  </div>;
}
