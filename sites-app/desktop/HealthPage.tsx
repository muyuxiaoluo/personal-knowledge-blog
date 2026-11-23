import "./styles/health.css";
import { Button } from "./DesktopControls";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { resolveAvailableDeepSeekModel } from "../app/ai-model-settings";
import { saveHealthDay, type HealthRepository } from "../app/data/health-repository";
import {
  analyzeHealthDay,
  buildHealthAiInput,
  calculateSleepMinutes,
  calculateBmi,
  formatHealthAiAdviceMarkdown,
  formatSleepDuration,
  formatSleepDurationEntry,
  parseSleepDurationEntry,
  updateSleepClock,
  validateHealthAiAdviceContent,
} from "../app/health-helpers";
import {
  emptyHealthDailyLog,
  emptyHealthProfile,
  healthFeelingTags,
  type HealthAiReport,
  type HealthDailyLog,
  type HealthMeal,
  type HealthProfile,
} from "../app/health-types";
import { MarkdownDocument } from "./MarkdownDocument";
import { ThemeSticker } from "./DesktopThemes";
import { SelectMenu } from "./DesktopControls";
import { desktopApi } from "./integrationApi";
import { XiaomiHealthPanel } from "./XiaomiHealthPanel";
import { MealPhotoPanel } from "./MealPhotoPanel";
import { HealthMealEntry, draftsToMeals, mealsToDrafts, type MealDrafts } from "./HealthMealEntry";
import { HealthTrends } from "./HealthWeeklySummaryCard";
import { healthDaysAgo } from "../app/health-diet-structure";
import { errorMessage } from "../app/data/error-message";
import { pauseXiaomiForEditing, XIAOMI_BUSY_EVENT, XIAOMI_SYNC_EVENT, xiaomiSyncBusy } from "./xiaomi-sync";
import type { XiaomiDayState } from "../app/xiaomi-health";

type HealthTab = "today" | "trends" | "profile";

export function HealthPage({
  repository,
  today,
  onChanged,
  onNotice,
  onOpenAiSettings,
}: {
  repository: HealthRepository;
  today: string;
  onChanged: () => void;
  onNotice: (message: string) => void;
  onOpenAiSettings: () => void;
}) {
  const [tab, setTab] = useState<HealthTab>("today");
  const [selectedDate, setSelectedDate] = useState(today);
  const [profile, setProfile] = useState<HealthProfile>(() => structuredClone(emptyHealthProfile));
  const [daily, setDaily] = useState<HealthDailyLog>(() => emptyHealthDailyLog(today));
  const [mealDrafts, setMealDrafts] = useState(() => mealsToDrafts([]));
  const [recentLogs, setRecentLogs] = useState<HealthDailyLog[]>([]);
  const [recentMeals, setRecentMeals] = useState<HealthMeal[]>([]);
  const historyStart = healthDaysAgo(today, 27);
  const [report, setReport] = useState<HealthAiReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<{ daily: HealthDailyLog; meals: MealDrafts } | null>(null);
  const [syncRevision, setSyncRevision] = useState(0);
  const [xiaomiDay, setXiaomiDay] = useState<XiaomiDayState | null>(null);
  const [sourceBusy, setSourceBusy] = useState(xiaomiSyncBusy);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = !loading && saved !== null &&
    (JSON.stringify(saved.daily) !== JSON.stringify(daily) || JSON.stringify(saved.meals) !== JSON.stringify(mealDrafts));
  useEffect(() => {
    pauseXiaomiForEditing(dirty || photoSaving || saving);
    return () => pauseXiaomiForEditing(false);
  }, [dirty, photoSaving, saving]);
  useEffect(() => {
    const reload = () => setSyncRevision(value => value + 1);
    const updateBusy = () => setSourceBusy(xiaomiSyncBusy());
    window.addEventListener(XIAOMI_SYNC_EVENT, reload);
    window.addEventListener(XIAOMI_BUSY_EVENT, updateBusy);
    return () => { window.removeEventListener(XIAOMI_SYNC_EVENT, reload); window.removeEventListener(XIAOMI_BUSY_EVENT, updateBusy); };
  }, []);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiStage, setAiStage] = useState("");
  const [mealAdviceOpen, setMealAdviceOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [hasDeepSeekKey, setHasDeepSeekKey] = useState(false);
  const selectedDateRef = useRef(selectedDate);
  const aiRequestRef = useRef(0);
  selectedDateRef.current = selectedDate;

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      repository.getProfile(),
      repository.getDaily(selectedDate),
      repository.listMeals(selectedDate),
      repository.listDaily(historyStart, 28),
      repository.listMealsBetween(historyStart, today),
      repository.getReport(selectedDate),
      desktopApi.secrets.status("deepseek_api_key").catch(() => false),
      repository.getXiaomiDay(selectedDate),
    ]).then(([nextProfile, nextDaily, meals, logs, historyMeals, nextReport, keyAvailable, source]) => {
      if (!active) return;
      setProfile(nextProfile);
      setDaily(nextDaily);
      const drafts = mealsToDrafts(meals);
      setMealDrafts(drafts);
      setSaved({ daily: nextDaily, meals: drafts });
      setRecentMeals(historyMeals);
      setXiaomiDay(source);
      setRecentLogs(logs);
      setReport(nextReport);
      setHasDeepSeekKey(keyAvailable);
    }).catch((error) => {
      if (active) onNotice(error instanceof Error ? error.message : "无法读取健康记录");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [historyStart, onNotice, repository, selectedDate, syncRevision, today]);

  const meals = useMemo(() => draftsToMeals(selectedDate, mealDrafts), [mealDrafts, selectedDate]);
  const analysis = useMemo(() => analyzeHealthDay(profile, daily, meals), [daily, meals, profile]);
  const sleepEstimate = calculateSleepMinutes(daily.sleepStart, daily.sleepEnd, daily.awakeMinutes);
  const profileBmi = calculateBmi(profile.currentWeightKg, profile.heightCm);
  const targetBmi = calculateBmi(profile.targetWeightKg, profile.heightCm);

  async function saveDay(event?: FormEvent) {
    event?.preventDefault();
    setSaving(true);
    try {
      const { daily: savedDaily, meals: savedMeals } = await saveHealthDay(repository, daily, meals);
      const drafts = mealsToDrafts(savedMeals);
      setDaily(savedDaily);
      setMealDrafts(drafts);
      setSaved({ daily: savedDaily, meals: drafts });
      if (savedDaily.date >= historyStart && savedDaily.date <= today) {
        setRecentLogs((logs) => [savedDaily, ...logs.filter((log) => log.date !== savedDaily.date)]
          .sort((a, b) => b.date.localeCompare(a.date)));
      }
      updateMealHistory(savedDaily.date, savedMeals);
      onChanged();
      onNotice(`${selectedDate} 的健康记录已保存。`);
      return savedDaily;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "健康记录保存失败");
      return null;
    } finally {
      setSaving(false);
    }
  }

  function updateMealHistory(date: string, entries: HealthMeal[]) {
    if (date < historyStart || date > today) return;
    setRecentMeals((history) => [...history.filter((meal) => meal.date !== date), ...entries]);
  }

  async function recordMeal(entry: HealthMeal) {
    setPhotoSaving(true);
    try {
      const current = mealDrafts[entry.slot];
      const description = current.description.trim();
      const text = description.split("\n").includes(entry.description) ? description :
        [description, entry.description].filter(Boolean).join("\n");
      if (text.length > 4000) throw new Error("这餐已记录较多内容，请先精简后再追加。");
      const stored = await repository.saveMeal({
        ...entry, description: text, eatenAt: current.eatenAt || entry.eatenAt, structureTags: current.structureTags,
      });
      const draft = mealsToDrafts([stored])[entry.slot];
      setMealDrafts((value) => ({ ...value, [entry.slot]: draft }));
      setSaved((value) => value && { ...value, meals: { ...value.meals, [entry.slot]: draft } });
      if (entry.date >= historyStart && entry.date <= today) {
        setRecentMeals((history) => [...history.filter((meal) => meal.date !== entry.date || meal.slot !== entry.slot), stored]);
      }
      onChanged();
      onNotice("这餐已记下。");
      return true;
    } catch (error) {
      onNotice(errorMessage(error, "餐食保存失败"));
      return false;
    } finally {
      setPhotoSaving(false);
    }
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const saved = await repository.saveProfile(profile);
      setProfile(saved);
      onChanged();
      onNotice("健康档案已保存在本机。 ");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "健康档案保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function generateAiAdvice() {
    if (aiBusy) return;
    const requestId = ++aiRequestRef.current;
    const requestDate = selectedDate;
    setAiPanelOpen(true);
    setAiBusy(true);
    setAiStage("先保存并整理今天的记录…");
    try {
      const savedDaily = await saveDay();
      if (!savedDaily) {
        if (requestId === aiRequestRef.current) setAiStage("");
        return;
      }
      if (!hasDeepSeekKey) throw new Error("尚未配置 DeepSeek API Key，请前往“设置 → AI 与模型”后重试。 ");
      const model = await resolveAvailableDeepSeekModel(
        "healthAdvice",
        desktopApi.deepseek.apiModels,
        () => setAiStage("正在读取 DeepSeek 可用模型…"),
      );
      const input = buildHealthAiInput({
        date: requestDate,
        profile,
        daily: savedDaily,
        meals,
        recentLogs: [savedDaily, ...recentLogs.filter((item) => item.date !== savedDaily.date)],
      });
      setAiStage("正在通过 DeepSeek API 生成健康建议…");
      const response = await desktopApi.deepseek.healthAdvice({ model, input });
      const answer = formatHealthAiAdviceMarkdown(validateHealthAiAdviceContent(response.content));
      const savedReport = await repository.saveReport({ date: requestDate, content: answer, generatedAt: "" });
      if (requestId !== aiRequestRef.current || selectedDateRef.current !== requestDate) return;
      setReport(savedReport);
      setReportOpen(true);
      setAiStage("");
      onChanged();
      onNotice(`AI 健康建议已通过 ${response.model} 生成并保存。`);
    } catch (error) {
      if (requestId === aiRequestRef.current) {
        setAiStage(error instanceof Error ? error.message : "AI 建议生成失败");
      }
    } finally {
      if (requestId === aiRequestRef.current) setAiBusy(false);
    }
  }

  function selectDate(date: string) {
    if (!date || date === selectedDate || aiBusy || saving || sourceBusy || photoSaving) return;
    selectedDateRef.current = date;
    setReport(null);
    setMealAdviceOpen(false);
    setAiPanelOpen(false);
    setReportOpen(false);
    setLoading(true);
    setSelectedDate(date);
  }

  if (loading) {
    return <section className="health-page workspace-scroll"><div className="health-loading">正在读取本机健康记录…</div></section>;
  }

  return (
    <section className="health-page workspace-scroll">
      <header className="health-hero">
        <div>
          <span>生活方式记录</span>
          <h1>健康</h1>
          <p>手环记录睡眠和步数。想补充体感或餐食时，留一句就好。</p>
        </div>
        <ThemeSticker section="health" placement="health-hero" />
        <nav aria-label="健康页面">
          <button className={tab === "today" ? "active" : ""} onClick={() => setTab("today")}>今日记录</button>
          <button className={tab === "trends" ? "active" : ""} onClick={() => setTab("trends")}>近期趋势</button>
          <button className={tab === "profile" ? "active" : ""} onClick={() => setTab("profile")}>个人档案</button>
        </nav>
      </header>

      <XiaomiHealthPanel repository={repository} date={selectedDate} daily={daily} dirty={dirty || saving || photoSaving} onChanged={onChanged} onNotice={onNotice} />

      {tab === "today" && <>
        <div className="health-date-row">
          <label><span>记录日期</span><input type="date" max={today} value={selectedDate} disabled={aiBusy || saving || sourceBusy || photoSaving} onChange={(event) => selectDate(event.target.value)} /></label>
          <span>{selectedDate === today ? "今天" : "历史记录"} · 可手动记录或从小米同步</span>
        </div>

        <form className="health-layout" inert={sourceBusy || photoSaving || saving} aria-busy={sourceBusy || photoSaving || saving} onSubmit={(event) => void saveDay(event)}>
          <div className="health-entry-column">
            <section className="health-card">
              <CardTitle eyebrow="01" title="睡眠与步数" subtitle="连接小米后自动填入，需要时可手动修正" />
              <div className="health-field-grid four">
                <SleepDurationField value={daily.sleepMinutes} onChange={(value) => setDaily({ ...daily, sleepMinutes: value })} />
                <NumberOrTimeField label="入睡" type="time" value={daily.sleepStart} onChange={(value) => setDaily((current) => updateSleepClock(current, "sleepStart", value))} />
                <NumberOrTimeField label="起床" type="time" value={daily.sleepEnd} onChange={(value) => setDaily((current) => updateSleepClock(current, "sleepEnd", value))} />
                <NumberField label="步数" suffix="步" value={daily.steps} min={0} max={200000} onChange={(value) => setDaily({ ...daily, steps: value })} />
              </div>
              <p className="health-inline-result">当前采用：<strong>{formatSleepDuration(analysis.sleepMinutes)}</strong><span>{xiaomiDay?.latest.sleep && !xiaomiDay.sleepLocked && daily.sleepMinutes !== null && daily.sleepMinutes === xiaomiDay.latest.sleep.sleepMinutes ? "小米报告的睡眠时长" : sleepEstimate !== null && daily.sleepMinutes === sleepEstimate ? "由起止时间估算；夜间清醒不一定能反映在内" : daily.sleepMinutes !== null ? "手动修正的时长" : sleepEstimate !== null ? "由起止时间估算" : ""}</span></p>
            </section>

            <section className="health-card">
              <CardTitle eyebrow="02" title="今天感觉如何" subtitle="体感与备注都可留空" />
              <div className="health-tags" role="group" aria-label="可选体感标签">
                {healthFeelingTags.map((tag) => <Button key={tag} type="button" size="small"
                  variant={daily.feelingTags.includes(tag) ? "primary" : "quiet"} aria-pressed={daily.feelingTags.includes(tag)} onClick={() => setDaily((current) => ({
                    ...current, feelingTags: current.feelingTags.includes(tag)
                      ? current.feelingTags.filter((item) => item !== tag) : [...current.feelingTags, tag],
                  }))}>{tag}</Button>)}
              </div>
              <label className="health-wide-field"><span>随手备注</span>
                <textarea className="health-note" rows={2} value={daily.note}
                  onChange={(event) => setDaily({ ...daily, note: event.target.value })} placeholder="例如：昨晚赶工，早上有点困" />
              </label>
            </section>

            <section className="health-card">
              <CardTitle eyebrow="03" title="今天吃了什么" subtitle="一句话就能记下。结构标签按食物线索粗估，可随手修正。" />
              <HealthMealEntry key={selectedDate} date={selectedDate} meals={meals} setDrafts={setMealDrafts} onRecord={recordMeal} />
              <MealPhotoPanel repository={repository.mealPhotos} date={selectedDate} dirty={dirty} hasKey={hasDeepSeekKey}
                onSaving={setPhotoSaving} onConfirmed={async () => {
                  const entries = await repository.listMeals(selectedDate);
                  updateMealHistory(selectedDate, entries);
                  if (selectedDateRef.current === selectedDate) {
                    const drafts = mealsToDrafts(entries);
                    setMealDrafts(drafts);
                    setSaved({ daily, meals: drafts });
                  }
                  onChanged();
                }} />
            </section>

            <Button variant="primary" className="health-save" type="submit" disabled={saving}>{saving ? "正在保存…" : "保存当天记录"}</Button>
          </div>

          <aside className="health-analysis-column">
            <section className="health-card health-summary-card">
              <CardTitle eyebrow="本地分析" title="今天的节奏" subtitle="无需联网，随填写即时更新" />
              <div className="health-metrics">
                <Metric label="睡眠" value={formatSleepDuration(analysis.sleepMinutes)} />
                <Metric label="步数" value={daily.steps === null ? "未记录" : daily.steps.toLocaleString("zh-CN")} />
                <Metric label="餐食" value={`${analysis.recordedMealCount} 项`} />
              </div>
              <ul className="health-observations">{analysis.observations.map((item) => <li key={item}>{item}</li>)}</ul>
              <div className="health-advice-disclosure">
                <div><strong>下一餐建议</strong><small>{analysis.nextMealBasis}{analysis.dietaryPreferencesApplied ? " · 已应用饮食偏好" : ""}</small></div>
                <Button variant="secondary" size="small" type="button" aria-expanded={mealAdviceOpen} onClick={() => setMealAdviceOpen((value) => !value)}>{mealAdviceOpen ? "收起" : "查看"}</Button>
              </div>
              {mealAdviceOpen && <div className="health-next-meal">{analysis.nextMealSuggestions.map((item) => <p key={item}>{item}</p>)}</div>}
            </section>

            <section className="health-card health-ai-launcher">
              <div className="health-ai-launcher-copy"><span aria-hidden="true">✨</span><div><strong>AI 健康建议</strong><small>{report ? `${formatReportTime(report.generatedAt)} 已生成` : "按需生成，不会自动上传"}</small></div></div>
              <div className="health-ai-launcher-actions">
                {report && <Button variant="primary" size="small" type="button" aria-haspopup="dialog" onClick={() => setReportOpen(true)}>查看建议</Button>}
                <Button variant="secondary" size="small" type="button" aria-expanded={aiPanelOpen} onClick={() => setAiPanelOpen((value) => !value)}>{aiPanelOpen ? "收起" : report ? "生成选项" : "了解更多"}</Button>
              </div>
            </section>
            {aiPanelOpen && <section className="health-card health-ai-card">
                <CardTitle eyebrow="AI 建议" title="结合档案和近 7 天记录" subtitle="由你决定何时调用，不会自动上传" />
                <p className="health-local-note">只有点击生成后，才会把本页档案、当天记录与近 7 天趋势通过 DeepSeek API 发送；调用会消耗 API 额度。</p>
                {!hasDeepSeekKey && <div className="health-ai-stage warning">尚未配置 DeepSeek API Key。<Button variant="secondary" type="button" onClick={onOpenAiSettings}>前往 AI 与模型设置</Button></div>}
                <Button variant="primary" type="button" className="health-ai-button" disabled={aiBusy || !hasDeepSeekKey} onClick={() => void generateAiAdvice()}>{aiBusy ? "正在生成…" : report ? "重新生成 AI 建议" : "生成 AI 健康建议"}</Button>
                {aiStage && <div className="health-ai-stage">{aiStage}</div>}
              </section>}
          </aside>
        </form>
      </>}

      {tab === "trends" && <HealthTrends today={today} logs={recentLogs} meals={recentMeals} onDate={(date) => {
        selectDate(date);
        setTab("today");
      }} />}

      {tab === "profile" && <form className="health-profile" onSubmit={(event) => void saveProfile(event)}>
        <section className="health-card">
          <CardTitle eyebrow="基础信息" title="身体与目标" subtitle="用于 BMI 和长期建议，可留空不想提供的项目" />
          <div className="health-field-grid three">
            <NumberField label="年龄（仅限成人）" suffix="岁" value={profile.age} min={18} max={120} onChange={(value) => setProfile({ ...profile, age: value })} />
            <label><span>性别（可选）</span><SelectMenu label="性别" value={profile.sex} onChange={(value) => setProfile({ ...profile, sex: value as HealthProfile["sex"] })} options={[{ value: "unspecified", label: "不提供" }, { value: "female", label: "女" }, { value: "male", label: "男" }]} /></label>
            <NumberField label="身高" suffix="cm" value={profile.heightCm} min={100} max={250} step={0.1} onChange={(value) => setProfile({ ...profile, heightCm: value })} />
            <NumberField label="当前体重" suffix="kg" value={profile.currentWeightKg} min={25} max={400} step={0.1} onChange={(value) => setProfile({ ...profile, currentWeightKg: value })} />
            <NumberField label="目标体重" suffix="kg" value={profile.targetWeightKg} min={25} max={400} step={0.1} onChange={(value) => setProfile({ ...profile, targetWeightKg: value })} />
            <label><span>希望达到日期</span><input type="date" value={profile.targetDate} onChange={(event) => setProfile({ ...profile, targetDate: event.target.value })} /></label>
          </div>
          <div className="health-bmi-row"><Metric label="当前 BMI" value={profileBmi === null ? "待补充身高体重" : String(profileBmi)} /><Metric label="目标 BMI" value={targetBmi === null ? "待补充目标" : String(targetBmi)} /></div>
          {targetBmi !== null && targetBmi < 18.5 && <p className="health-profile-warning">目标 BMI 低于成人常用参考范围，建议先与医生或注册营养师确认目标。</p>}
        </section>

        <section className="health-card">
          <CardTitle eyebrow="饮食边界" title="偏好、忌口与需要留意的事" subtitle="AI 生成建议时会优先遵守这些信息" />
          <div className="health-text-grid">
            <label><span>饮食偏好</span><textarea rows={3} value={profile.dietPreferences} onChange={(event) => setProfile({ ...profile, dietPreferences: event.target.value })} placeholder="例如：偏家常菜、少油、做饭时间不超过 20 分钟" /></label>
            <label><span>不喜欢或主动避免</span><textarea rows={3} value={profile.avoidFoods} onChange={(event) => setProfile({ ...profile, avoidFoods: event.target.value })} placeholder="例如：不吃香菜、不喜欢太辣" /></label>
            <label><span>食物过敏</span><textarea rows={3} value={profile.allergies} onChange={(event) => setProfile({ ...profile, allergies: event.target.value })} placeholder="只填写已知过敏；没有可以留空" /></label>
            <label><span>健康相关备注</span><textarea rows={3} value={profile.healthNotes} onChange={(event) => setProfile({ ...profile, healthNotes: event.target.value })} placeholder="例如：医生交代的饮食限制、影响活动的身体情况" /></label>
          </div>
          <p className="health-local-note">档案默认只保存在当前设备；只有你主动点击“生成 AI 健康建议”时，相关内容才会通过 API 发送给 DeepSeek。</p>
        </section>
        <Button variant="primary" type="submit" className="health-save" disabled={saving}>{saving ? "正在保存…" : "保存我的档案"}</Button>
      </form>}
      {reportOpen && report && <HealthAdviceDialog report={report} onClose={() => setReportOpen(false)} />}
    </section>
  );
}

function HealthAdviceDialog({ report, onClose }: { report: HealthAiReport; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return <dialog ref={dialogRef} className="health-advice-dialog" aria-labelledby="health-advice-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className="health-advice-header">
      <div><span>AI 健康建议 · {formatReportTime(report.generatedAt)}</span><h2 id="health-advice-title">{report.date} 的建议</h2><p>DeepSeek API · 基于生成时已保存的数据</p></div>
      <Button variant="ghost" iconOnly autoFocus aria-label="关闭健康建议" onClick={onClose}>×</Button>
    </header>
    <div className="health-advice-body" tabIndex={0} role="region" aria-label="健康建议正文"><MarkdownDocument body={report.content} /></div>
  </dialog>;
}

function CardTitle({ eyebrow, title, subtitle }: { eyebrow: string; title: string; subtitle: string }) {
  return <header className="health-card-title"><span>{eyebrow}</span><div><h2>{title}</h2><p>{subtitle}</p></div></header>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="health-metric"><span>{label}</span><strong>{value}</strong></div>;
}

function NumberField({ label, suffix, value, min, max, step = 1, onChange }: {
  label: string;
  suffix: string;
  value: number | null;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number | null) => void;
}) {
  return <label><span>{label}</span><div className="health-number-input"><input type="number" min={min} max={max} step={step} value={value ?? ""} onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))} /><small>{suffix}</small></div></label>;
}

function SleepDurationField({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
  const canonicalValue = formatSleepDurationEntry(value);
  const [draft, setDraft] = useState(canonicalValue);
  useEffect(() => setDraft(canonicalValue), [canonicalValue]);

  function commit(nextDraft: string) {
    const parsed = parseSleepDurationEntry(nextDraft);
    if (parsed === null) {
      setDraft(canonicalValue);
      return;
    }
    setDraft(formatSleepDurationEntry(parsed));
    onChange(parsed === 0 ? null : parsed);
  }

  return <label><span>实际睡眠</span><div className="health-duration-input"><input
    type="text"
    inputMode="numeric"
    maxLength={5}
    aria-label="实际睡眠时长（时:分）"
    value={draft}
    placeholder="00:00"
    onFocus={(event) => event.currentTarget.select()}
    onChange={(event) => setDraft(event.target.value.replace(/[^\d:]/g, ""))}
    onBlur={() => commit(draft)}
    onKeyDown={(event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      commit(event.currentTarget.value);
      event.currentTarget.blur();
    }}
  /><small>时 : 分</small></div></label>;
}

function NumberOrTimeField({ label, type, value, onChange }: { label: string; type: "time"; value: string; onChange: (value: string) => void }) {
  return <label><span>{label}</span><input type={type} value={value} onChange={(event) => onChange(event.currentTarget.value)} /></label>;
}

function formatReportTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "已保存";
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
