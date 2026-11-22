import { lazy, Suspense, useEffect, useState } from "react";
import { normalizeExternalSourceInput } from "../../app/dashboard-normalization";
import type { CalendarEvent, DashboardPreferences, ExternalSourceInput } from "../../app/dashboard-types";
import type { DashboardRepository } from "../../app/data/dashboard-repository";
import type { FinanceRepository } from "../../app/data/finance-repository";
import type { HealthRepository } from "../../app/data/health-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import { localDate } from "../../app/date-helpers";
import { projectCalendarEvents } from "../../app/project-selectors";
import type { ProjectSummary } from "../../app/project-types";
import { Button } from "../DesktopControls";
import { buildNoteDraft } from "./asabaNoteDraft";

const MorningOverview = lazy(async () => ({ default: (await import("../MorningDashboard")).MorningOverview }));
const MorningInformation = lazy(async () => ({ default: (await import("../MorningDashboard")).MorningInformation }));
const HealthPage = lazy(async () => ({ default: (await import("../HealthPage")).HealthPage }));
const WealthPage = lazy(async () => ({ default: (await import("../WealthPage")).WealthPage }));

export const lifeViews = { morning: "日历与早报", health: "健康", wealth: "财富" } as const;
export type LifeView = keyof typeof lifeViews;

type Props = {
  view: LifeView;
  projects: ProjectSummary[];
  dashboardRepository: DashboardRepository;
  healthRepository: HealthRepository;
  financeRepository: FinanceRepository;
  articleRepository: SqliteArticleRepository;
  projectRepository: SqliteProjectRepository;
  dataRevision: number;
  onOpenProject: (id: string) => void;
  onOpenSettings: () => void;
  onDataChange: () => void;
  onAmbientChange: () => void;
  onNotice: (message: string) => void;
  onBack: () => void;
};

function MorningView({ dashboardRepository, projectRepository, articleRepository, dataRevision, onOpenProject, onDataChange, onAmbientChange, onNotice }: Props) {
  const [preferences, setPreferences] = useState<DashboardPreferences | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [milestoneEvents, setMilestoneEvents] = useState<CalendarEvent[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void Promise.all([dashboardRepository.getPreferences(), dashboardRepository.listEvents(), projectRepository.listIndexDetails()])
      .then(([savedPreferences, dates, details]) => {
        if (!active) return;
        setPreferences(savedPreferences);
        setEvents(dates);
        setMilestoneEvents(projectCalendarEvents(details));
      })
      .catch(() => { if (active) setError("无法读取日历与早报设置。"); });
    return () => { active = false; };
  }, [dashboardRepository, projectRepository, dataRevision]);

  async function savePreferences(next: DashboardPreferences) {
    await dashboardRepository.savePreferences(next);
    setPreferences(next);
    onAmbientChange();
  }

  async function saveEvent(event: CalendarEvent) {
    const saved = await dashboardRepository.saveEvent(event);
    setEvents(await dashboardRepository.listEvents());
    return saved;
  }

  async function deleteEvent(id: string) {
    await dashboardRepository.deleteEvent(id);
    setEvents(await dashboardRepository.listEvents());
  }

  async function saveSource(input: ExternalSourceInput) {
    try {
      const source = normalizeExternalSourceInput(input, "外部链接");
      const body = source.summary ? `${source.summary}\n\n[打开原内容](<${source.url}>)` : `[打开原内容](<${source.url}>)`;
      await articleRepository.save({
        ...buildNoteDraft(null, { title: source.title, body, projectId: "", tags: "" }, []),
        collection: "sources", collectionLabel: "探索资料", type: "外部资料", category: "探索资料",
        source: [source.sourceLabel, source.url], branch: "收藏中", stage: "已收藏",
        summary: source.summary || `来自 ${source.sourceLabel} 的收藏`,
      });
      onDataChange();
      onNotice("链接已收进笔记与资料。");
      return true;
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : "无法保存链接。");
      return false;
    }
  }

  if (error) return <p role="alert">{error}</p>;
  if (!preferences) return <p role="status">正在读取日历与早报…</p>;
  if (!Object.values(preferences.modules).some(Boolean)) return <p>日历、天气和早报在设置中均已关闭。</p>;

  const shared = { today: localDate(), repository: dashboardRepository, preferences, onNotice, onSavePreferences: savePreferences };
  return <>
    <MorningOverview {...shared} events={[...events, ...milestoneEvents]} onOpenProject={onOpenProject} onSaveEvent={saveEvent} onDeleteEvent={deleteEvent} onWeatherCacheChange={onAmbientChange} />
    <MorningInformation {...shared} onSaveSource={saveSource} />
  </>;
}

export default function AsabaLifeView(props: Props) {
  const { view, projects, healthRepository, financeRepository, onAmbientChange, onOpenSettings, onNotice, onBack } = props;
  const today = localDate();
  return (
    <section className="asaba-v2-section asaba-v2-life-view">
      <header className="asaba-v2-page-head">
        <div>
          <Button variant="ghost" size="small" onClick={onBack}>← 返回</Button>
          {view !== "health" && <h1>{lifeViews[view]}</h1>}
        </div>
      </header>
      <div className="asaba-v2-life-content">
        <Suspense fallback={<p role="status">正在打开{lifeViews[view]}…</p>}>
          {view === "morning" && <MorningView {...props} />}
          {view === "health" && <HealthPage repository={healthRepository} today={today} onChanged={onAmbientChange} onNotice={onNotice} onOpenAiSettings={onOpenSettings} />}
          {view === "wealth" && <WealthPage repository={financeRepository} projects={projects} today={today} onNotice={onNotice} />}
        </Suspense>
      </div>
    </section>
  );
}
