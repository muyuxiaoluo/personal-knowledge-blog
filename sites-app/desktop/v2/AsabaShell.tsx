import "../styles/asaba-shell.css";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import asabaAvatar from "../asaba.webp";
import { loadDeepSeekModelSettings, saveDeepSeekModelSettings } from "../../app/ai-model-settings";
import { rainVerdict } from "../../app/dashboard-helpers";
import type { AiBriefSnapshot, WeatherSnapshot } from "../../app/dashboard-types";
import type { DashboardRepository } from "../../app/data/dashboard-repository";
import type { FinanceRepository } from "../../app/data/finance-repository";
import type { HealthRepository } from "../../app/data/health-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import { localDate } from "../../app/date-helpers";
import type { ModelBalance } from "../../app/integration-types";
import type { ProjectDetail, ProjectSummary } from "../../app/project-types";
import type { StoredArticle } from "../../app/types";
import { inferQuickLinkCategory, type QuickLink, type ToolArea } from "../../app/workspace-preferences";
import { asabaAgentApi } from "../asabaAgentApi";
import { companionApi } from "../companionApi";
import { Button, SelectMenu, useConfirmDialog } from "../DesktopControls";
import { desktopApi, openQuickLink } from "../integrationApi";
import type { LifeView } from "./AsabaLifeView";
import { projectProgressPrompt, upcomingProjectActions } from "./asabaProjectList";
import { useAsabaPetVisibility } from "./useAsabaPetVisibility";
import { AsabaActionCardView } from "./AsabaActionCardView";
import { useAsabaAgent, type AgentMood } from "./useAsabaAgent";

const AiMarkdown = lazy(async () => ({ default: (await import("../AiMarkdown")).AiMarkdown }));

const AsabaNotesPane = lazy(() => import("./AsabaNotesPane"));
const AsabaProjectPanel = lazy(() => import("./AsabaProjectPanel"));
const AsabaLifeView = lazy(() => import("./AsabaLifeView"));

type ShellTab = "hub" | "projects" | "memory" | "sensors";
type ProjectViewMode = "active" | "archived";

export type AsabaShellProps = {
  articleRepository: SqliteArticleRepository;
  projectRepository: SqliteProjectRepository;
  dashboardRepository: DashboardRepository;
  healthRepository: HealthRepository;
  financeRepository: FinanceRepository;
  displayName: string;
  quickLinks: QuickLink[];
  dataRevision: number;
  backingUp: boolean;
  accountDock: ReactNode;
  onRepositoryChange?: () => void;
  onSaveQuickLinks: (links: QuickLink[]) => Promise<void>;
  onCreateBackup: () => void;
  onRestoreBackup: () => void;
  onOpenLegacyWorkbench: () => void;
};

type AmbientSummary = {
  weatherLine: string;
  sleepLine: string;
  aiBriefLead: string;
  aiBriefItems: Array<{ title: string; summary: string }>;
  onlineCount: number;
};

const MOOD_LABELS: Record<AgentMood | "happy", string> = {
  idle: "在线",
  thinking: "思考中",
  searching: "筛信息中",
  dispatching: "盯进度中",
  ready: "已回复",
  error: "稍有波折",
  happy: "开心",
};

const PAT_LINES = [
  "我在呢！有什么拿不准的事直接丢给我筛选就好。",
  "别太累啦，喝口水歇 3 分钟，后台任务我替你盯着。",
  "信息再多也不用慌，我来帮你挑出最值得看的那几条。",
];

const MODEL_OPTIONS = [
  { value: "deepseek-flash", label: "DeepSeek Flash（默认 · 高性价比）" },
  { value: "deepseek-chat", label: "DeepSeek Chat" },
  { value: "deepseek-reasoner", label: "DeepSeek Reasoner" },
];

const LINK_AREA_OPTIONS: Array<{ value: ToolArea; label: string }> = [
  { value: "entertainment", label: "娱乐窗口（内置捕获）" },
  { value: "ai", label: "AI 工具" },
  { value: "development", label: "开发常用" },
  { value: "web", label: "常用网页" },
];

const STARTER_PROMPTS = [
  { label: "🎯 明年求职做什么项目？", text: "结合我的个人档案和已有项目，帮我规划一个适合明年投简历求职的项目方向。" },
  { label: "◈ 查查手头项目卡在哪", text: "帮我看看我现在正在推进的项目做到哪一步了，下一步最该先做什么？" },
  { label: "🧦 寝室实用好物降噪筛选", text: "最近天气变冷，在寝室坐着脚有点冷，帮我筛选几个限功率又安静的靠谱方案。" },
];

function fileNameOf(filePath: string) {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function formatBalanceAmount(balance: ModelBalance | null) {
  if (!balance) return "未读取";
  if (!balance.available) return balance.message || "暂不可用";
  const prefix = balance.currency === "CNY" ? "¥" : balance.currency === "USD" ? "$" : `${balance.currency} `;
  return `${prefix}${balance.amount}`;
}

export function AsabaShell({
  articleRepository,
  projectRepository,
  dashboardRepository,
  healthRepository,
  financeRepository,
  displayName,
  quickLinks,
  dataRevision,
  backingUp,
  accountDock,
  onRepositoryChange,
  onSaveQuickLinks,
  onCreateBackup,
  onRestoreBackup,
  onOpenLegacyWorkbench,
}: AsabaShellProps) {
  const confirmDialog = useConfirmDialog();
  const [tab, setActiveTab] = useState<ShellTab>("hub");
  const [lifeView, setLifeView] = useState<LifeView | null>(null);
  const activeNavTab = lifeView ? null : tab;

  function setTab(next: ShellTab) {
    setLifeView(null);
    setActiveTab(next);
  }
  const [notice, setNotice] = useState("");
  const [patBounce, setPatBounce] = useState(0);
  const [patLine, setPatLine] = useState("");

  // Hub composer state
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [listening, setListening] = useState(false);

  // Projects view state
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectView, setProjectView] = useState<ProjectViewMode>("active");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedProject, setSelectedProject] = useState<ProjectDetail | null>(null);
  const [projectRevision, setProjectRevision] = useState(0);
  const [folders, setFolders] = useState<Map<string, string | null>>(new Map());
  const locallyChangedFolders = useRef(new Set<string>());

  // Notes & Profile modal state
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileText, setProfileText] = useState("");
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [noteQuery, setNoteQuery] = useState("");
  const [notes, setNotes] = useState<StoredArticle[]>([]);
  const noteRequest = useRef(0);

  // Sensors, DeepSeek Balance & Quick Links state
  const [ambient, setAmbient] = useState<AmbientSummary>({
    weatherLine: "未缓存天气",
    sleepLine: "暂无近期睡眠",
    aiBriefLead: "",
    aiBriefItems: [],
    onlineCount: 0,
  });
  const [hasDeepSeekKey, setHasDeepSeekKey] = useState<boolean | null>(null);
  const [balance, setBalance] = useState<ModelBalance | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [keySaving, setKeySaving] = useState(false);
  const [defaultModel, setDefaultModel] = useState(() => loadDeepSeekModelSettings().defaultModel);
  const pet = useAsabaPetVisibility(setNotice);

  // Add quick link mini-form state
  const [newLinkTitle, setNewLinkTitle] = useState("");
  const [newLinkUrl, setNewLinkUrl] = useState("");
  const [newLinkArea, setNewLinkArea] = useState<ToolArea>("web");

  const streamEndRef = useRef<HTMLDivElement>(null);
  const prevBusyRef = useRef(false);
  const repositories = useMemo(
    () => ({ projects: projectRepository, articles: articleRepository }),
    [projectRepository, articleRepository],
  );

  const loadProjects = useCallback(async () => {
    try {
      const list = await projectRepository.list();
      setProjects(list.filter((item) => !item.isDraft));
    } catch {
      setNotice("无法读取本地项目。");
    }
  }, [projectRepository]);

  const loadNotes = useCallback(async (query: string) => {
    const request = ++noteRequest.current;
    try {
      const list = await articleRepository.listSummaries(40, 0, query.trim() || undefined);
      if (request === noteRequest.current) setNotes(list);
    } catch {
      if (request === noteRequest.current) setNotice("无法读取本地笔记。");
    }
  }, [articleRepository]);

  useEffect(() => { void loadNotes(noteQuery); }, [loadNotes, noteQuery, dataRevision]);

  useEffect(() => {
    if (tab !== "projects" || lifeView || !isTauri()) return;
    let active = true;
    locallyChangedFolders.current.clear();
    for (const { id } of projects) {
      void companionApi.repository(id).then((folder) => {
        if (!active || locallyChangedFolders.current.has(id)) return;
        setFolders((current) => new Map(current).set(id, folder));
      }).catch(() => {
        if (active) setNotice("部分项目的文件夹绑定暂时无法读取。");
      });
    }
    return () => { active = false; };
  }, [tab, lifeView, projects, dataRevision]);

  function updateFolder(id: string, folder: string | null) {
    locallyChangedFolders.current.add(id);
    setFolders((current) => new Map(current).set(id, folder));
  }

  function projectsChanged() {
    void loadProjects();
    setProjectRevision((current) => current + 1);
    onRepositoryChange?.();
  }

  function notesChanged(created = false) {
    if (created && noteQuery) setNoteQuery("");
    else void loadNotes(noteQuery);
    onRepositoryChange?.();
  }

  const refreshBalance = useCallback(async (silent = false) => {
    setBalanceLoading(true);
    try {
      const next = await desktopApi.balances.deepseek();
      setBalance(next);
    } catch (err) {
      if (!silent) {
        setNotice(err instanceof Error ? err.message : "无法读取 DeepSeek 余额");
      }
    } finally {
      setBalanceLoading(false);
    }
  }, []);

  const ambientRequest = useRef(0);
  const loadAmbient = useCallback(async () => {
    const request = ++ambientRequest.current;
    const today = localDate();
    let onlineCount = 0;
    let weatherLine = "未配置城市或待刷新";
    let aiBriefLead = "";
    let aiBriefItems: Array<{ title: string; summary: string }> = [];
    let sleepLine = "暂无近期睡眠";

    try {
      const prefs = await dashboardRepository.getPreferences();
      if (prefs.modules.weather && prefs.location) {
        weatherLine = `${prefs.location.name} · 待刷新`;
        const key = `weather:${prefs.location.latitude.toFixed(4)}:${prefs.location.longitude.toFixed(4)}`;
        const cached = await dashboardRepository.getCache<WeatherSnapshot>(key);
        if (cached?.value) {
          onlineCount += 1;
          const todayForecast = cached.value.daily?.find((d) => d.date === today);
          const temp = cached.value.current?.temperature;
          const verdict = rainVerdict(cached.value);
          const rain = todayForecast?.precipitationProbabilityMax;
          weatherLine = [
            temp !== undefined ? `${Math.round(temp)}°C` : "",
            verdict.tone !== "unlikely" ? verdict.label : "",
            rain && rain >= 40 ? `降水 ${rain}%` : "",
          ].filter(Boolean).join(" · ") || "已缓存";
        }
      }
      const briefCache = await dashboardRepository.getCache<AiBriefSnapshot>("aihot:brief");
      if (briefCache?.value) {
        onlineCount += 1;
        aiBriefLead = briefCache.value.daily?.lead || "";
        aiBriefItems = (briefCache.value.items ?? []).slice(0, 3).map((item) => ({
          title: item.title,
          summary: item.summary,
        }));
      }
    } catch {
      // Non-fatal ambient cache read.
    }

    try {
      const logs = await healthRepository.listDaily("", 7);
      const latestSleep = logs.find((item) => item.sleepMinutes && item.sleepMinutes > 0);
      if (latestSleep?.sleepMinutes) {
        onlineCount += 1;
        sleepLine = `最近睡眠 ${(latestSleep.sleepMinutes / 60).toFixed(1)}h`;
      } else if (logs.some((item) => item.steps && item.steps > 0)) {
        onlineCount += 1;
        sleepLine = `最近步数 ${logs.find((item) => item.steps)?.steps ?? 0}`;
      }
    } catch {
      // Non-fatal health summary read.
    }

    if (request === ambientRequest.current) {
      setAmbient({ weatherLine, sleepLine, aiBriefLead, aiBriefItems, onlineCount });
    }
  }, [dashboardRepository, healthRepository]);

  const agent = useAsabaAgent({
    repositories,
    onDataCommitted: () => {
      void loadProjects();
      void loadNotes(noteQuery);
      setProjectRevision((current) => current + 1);
      onRepositoryChange?.();
    },
    onNotice: (message) => setNotice(message),
  });

  // Auto-refresh DeepSeek balance silently whenever a run finishes.
  useEffect(() => {
    if (prevBusyRef.current && !agent.busy && hasDeepSeekKey) {
      void refreshBalance(true);
    }
    prevBusyRef.current = agent.busy;
  }, [agent.busy, hasDeepSeekKey, refreshBalance]);

  // Listen for companion-pet handoff to commit repository writes cleanly inside main window.
  useEffect(() => {
    const stopPromise = listen<{ actionId: string }>("asaba-v2-commit-action", ({ payload }) => {
      if (!payload?.actionId) return;
      setTab("hub");
      void agent.confirmCard(payload.actionId);
    });
    return () => {
      void stopPromise.then((stop) => stop());
    };
  }, [agent]);

  useEffect(() => {
    void loadProjects();
    void loadAmbient();
    void asabaAgentApi.readProfile().then((text) => {
      setProfileText(text);
      setProfileLoaded(true);
    }).catch(() => setProfileLoaded(true));
    void desktopApi.secrets.status("deepseek_api_key").then((ready) => {
      setHasDeepSeekKey(ready);
      if (ready) void refreshBalance(true);
    }).catch(() => setHasDeepSeekKey(null));
  }, [loadAmbient, loadProjects, refreshBalance, dataRevision]);

  useEffect(() => {
    if (!selectedProjectId) {
      setSelectedProject(null);
      return;
    }
    let active = true;
    void projectRepository.get(selectedProjectId).then((detail) => {
      if (active) setSelectedProject(detail);
    }).catch(() => {
      if (active) {
        setSelectedProject(null);
        setNotice("无法读取项目详情。");
      }
    });
    return () => { active = false; };
  }, [projectRepository, selectedProjectId, dataRevision, projectRevision]);

  useEffect(() => {
    if (tab === "hub") {
      streamEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [agent.runs.length, agent.toolActivities.length, tab]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const activeProjects = useMemo(
    () => projects.filter((item) => item.status !== "completed"),
    [projects],
  );
  const archivedProjects = useMemo(
    () => projects.filter((item) => item.status === "completed"),
    [projects],
  );
  const visibleProjects = projectView === "active" ? activeProjects : archivedProjects;
  const pendingActions = useMemo(() => upcomingProjectActions(projects, localDate()), [projects]);

  const pinnedQuickLinks = useMemo(
    () => [...quickLinks].sort((a, b) => a.order - b.order).filter((item) => item.pinned).slice(0, 6),
    [quickLinks],
  );

  function handlePatAsaba() {
    setPatBounce((n) => n + 1);
    const next = PAT_LINES[Math.floor(Math.random() * PAT_LINES.length)];
    setPatLine(next);
  }

  async function handleSend(customText?: string) {
    const text = (customText ?? input).trim();
    if (!text || agent.busy) return;
    if (!customText) setInput("");
    const filesToSend = customText ? [] : attachments;
    if (!customText) setAttachments([]);
    setTab("hub");
    setPatLine("");
    const ok = await agent.send(text, filesToSend);
    if (!ok && !customText) {
      setInput(text);
      setAttachments(filesToSend);
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  }

  async function handlePickAttachment() {
    try {
      const picked = await openDialog({
        multiple: true,
        title: "选择要给浅羽阅读的文档或代码文件",
        filters: [
          { name: "文档与代码", extensions: ["md", "txt", "docx", "json", "ts", "tsx", "rs", "py", "js", "log", "csv"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      setAttachments((current) => Array.from(new Set([...current, ...list])).slice(0, 5));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "无法打开文件选择器");
    }
  }

  async function handleVoiceToggle() {
    if (listening) {
      setListening(false);
      await companionApi.dictation("stop").catch(() => {});
      return;
    }
    setListening(true);
    try {
      const text = (await companionApi.dictation("listen", crypto.randomUUID())).trim();
      if (text) {
        setInput((current) => [current.trim(), text].filter(Boolean).join("\n"));
      } else {
        setNotice("没听清，可以再说一次。");
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "本机语音暂不可用");
    } finally {
      setListening(false);
    }
  }

  async function handleSaveProfile() {
    setProfileSaving(true);
    try {
      await asabaAgentApi.writeProfile(profileText);
      setProfileOpen(false);
      setNotice("个人档案已保存，浅羽下次思考会自动参考。");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "保存档案失败");
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleArchiveProject(item: ProjectSummary) {
    try {
      await projectRepository.updateProjectStatus(item.id, "completed", "在浅羽中枢归档完成");
      if (selectedProjectId === item.id) setSelectedProjectId(null);
      await loadProjects();
      onRepositoryChange?.();
      setNotice(`「${item.title}」已移入已结束归档区。`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "归档项目失败");
    }
  }

  async function handleRestoreProject(item: ProjectSummary) {
    try {
      await projectRepository.updateProjectStatus(item.id, "active", "从归档区重新激活");
      await loadProjects();
      onRepositoryChange?.();
      setNotice(`「${item.title}」已重新回到进行中列表。`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "恢复项目失败");
    }
  }

  async function handleDeleteProject(item: ProjectSummary) {
    const ok = await confirmDialog({
      title: `删除项目「${item.title}」？`,
      description: "删除后该项目及其下的里程碑与行动记录将被移除，无法直接撤销。如果只是做完了，建议优先使用「归档」。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await projectRepository.removeProject(item.id);
      if (selectedProjectId === item.id) setSelectedProjectId(null);
      await loadProjects();
      onRepositoryChange?.();
      setNotice(`已删除项目「${item.title}」。`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "删除项目失败");
    }
  }

  async function handleOpenLink(link: QuickLink) {
    try {
      await openQuickLink(link);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : `无法打开 ${link.title}`);
    }
  }

  async function handleAddQuickLink() {
    const title = newLinkTitle.trim();
    let url = newLinkUrl.trim();
    if (!title || !url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    try {
      new URL(url);
    } catch {
      setNotice("请输入有效的网址链接。");
      return;
    }
    const next: QuickLink = {
      id: `link-${crypto.randomUUID()}`,
      title,
      url,
      category: inferQuickLinkCategory(url),
      area: newLinkArea,
      openMode: newLinkArea === "entertainment" ? "internal" : "external",
      allowInsecureHttp: url.startsWith("http://"),
      pinned: true,
      order: quickLinks.reduce((max, item) => Math.max(max, item.order), -1) + 1,
    };
    await onSaveQuickLinks([...quickLinks, next]);
    setNewLinkTitle("");
    setNewLinkUrl("");
    setNotice(`已添加常用入口「${title}」。`);
  }

  async function handleTogglePinLink(id: string) {
    await onSaveQuickLinks(
      quickLinks.map((item) => (item.id === id ? { ...item, pinned: !item.pinned } : item)),
    );
  }

  async function handleDeleteQuickLink(link: QuickLink) {
    await onSaveQuickLinks(quickLinks.filter((item) => item.id !== link.id));
    setNotice(`已移除「${link.title}」。`);
  }

  async function handleSaveApiKey() {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    setKeySaving(true);
    try {
      await desktopApi.secrets.set("deepseek_api_key", trimmed);
      setHasDeepSeekKey(true);
      setKeyDraft("");
      setNotice("DeepSeek API Key 已安全存入系统凭据管理器。");
      void refreshBalance(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "保存 API Key 失败");
    } finally {
      setKeySaving(false);
    }
  }

  function handleModelChange(model: string) {
    const current = loadDeepSeekModelSettings();
    const saved = saveDeepSeekModelSettings({ ...current, defaultModel: model });
    setDefaultModel(saved.defaultModel);
    setNotice(`浅羽默认大脑已切换为 ${saved.defaultModel}`);
  }

  const displayMood: AgentMood | "happy" = patLine && agent.mood === "idle" ? "happy" : agent.mood;
  const stageSpeech = agent.statusText
    ? agent.statusText
    : patLine
      ? patLine
      : hasDeepSeekKey === false
        ? "去「快捷与工具」填一下 DeepSeek Key，我就能开动啦~"
        : `${displayName ? `${displayName}，` : ""}${ambient.weatherLine}。丢一句想法给我，我去帮你筛和安排。`;

  return (
    <div className="asaba-v2-shell">
      {/* Left Slim Editorial Sidebar */}
      <aside className="asaba-v2-sidebar" aria-label="浅羽导航">
        <div className="asaba-v2-sidebar-top">
          {/* Free-Floating Borderless Asaba Presence */}
          <section className="asaba-v2-free-stage" aria-label="浅羽状态">
            <button
              type="button"
              className="asaba-v2-free-trigger"
              onClick={handlePatAsaba}
              title="点一下摸摸浅羽"
            >
              <span className="asaba-v2-free-aura" aria-hidden="true" />
              <span key={patBounce} className={`asaba-v2-free-figure${patBounce > 0 ? " is-patted" : ""}`}>
                <img src={asabaAvatar} alt="浅羽" className="asaba-v2-free-img" />
              </span>
              <span className="asaba-v2-mood-pill" data-mood={displayMood}>
                {MOOD_LABELS[displayMood]}
              </span>
              {patBounce > 0 && (
                <span key={`sp-${patBounce}`} className="asaba-v2-sparkle" aria-hidden="true">♡ ✦</span>
              )}
            </button>
            <div className="asaba-v2-free-speech">
              <p>{stageSpeech}</p>
            </div>
            {agent.workerTicker && agent.workerTicker.state === "running" && (
              <div className="asaba-v2-worker-ticker" role="status">
                <span className="asaba-v2-pulse-dot" aria-hidden="true" />
                <span className="asaba-v2-ticker-text">{agent.workerTicker.summary}</span>
              </div>
            )}
          </section>

          {/* 4 Core Nav Views */}
          <nav className="asaba-v2-nav" aria-label="主导航">
            <Button
              variant={activeNavTab === "hub" ? "primary" : "ghost"}
              className={`asaba-v2-nav-item${activeNavTab === "hub" ? " is-active" : ""}`}
              onClick={() => setTab("hub")}
            >
              <span>✦ 浅羽对话中枢</span>
              <small>主页</small>
            </Button>
            <Button
              variant={activeNavTab === "projects" ? "primary" : "ghost"}
              className={`asaba-v2-nav-item${activeNavTab === "projects" ? " is-active" : ""}`}
              onClick={() => setTab("projects")}
            >
              <span>◈ 项目与行动</span>
              <small className="asaba-v2-nav-count">{activeProjects.length}</small>
            </Button>
            <Button
              variant={activeNavTab === "memory" ? "primary" : "ghost"}
              className={`asaba-v2-nav-item${activeNavTab === "memory" ? " is-active" : ""}`}
              onClick={() => setTab("memory")}
            >
              <span>▤ 笔记与资料</span>
              <small>{notes.length}</small>
            </Button>
            <Button
              variant={activeNavTab === "sensors" ? "primary" : "ghost"}
              className={`asaba-v2-nav-item${activeNavTab === "sensors" ? " is-active" : ""}`}
              onClick={() => setTab("sensors")}
            >
              <span>◌ 快捷入口与工具</span>
              <small>设置</small>
            </Button>
          </nav>

          {/* Pinned Quick Links & Entertainment Shelf */}
          {pinnedQuickLinks.length > 0 && (
            <section className="asaba-v2-quick-shelf" aria-label="常用网址与娱乐窗口">
              <div className="asaba-v2-shelf-head">
                <span className="asaba-v2-soft-label">常用与娱乐</span>
                <Button size="small" variant="ghost" onClick={() => setTab("sensors")}>管理</Button>
              </div>
              <div className="asaba-v2-quick-pills">
                {pinnedQuickLinks.map((link) => (
                  <Button
                    key={link.id}
                    size="small"
                    variant="secondary"
                    className="asaba-v2-quick-pill"
                    onClick={() => void handleOpenLink(link)}
                    title={link.area === "entertainment" ? `在娱乐窗口打开 ${link.title}` : link.url}
                  >
                    {link.area === "entertainment" ? "▶ " : ""}{link.title}
                  </Button>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Quiet Ambient Footer: Weather + DeepSeek Balance (No Focus Rhythm!) */}
        <footer className="asaba-v2-sidebar-foot">
          <div className="asaba-v2-ambient-box">
            <nav className="asaba-v2-life-links" aria-label="生活模块">
              <Button size="small" variant="ghost" aria-pressed={lifeView === "morning"} onClick={() => setLifeView("morning")}>
                <span>日历与早报</span><span className="asaba-v2-life-weather" title={ambient.weatherLine}>{ambient.weatherLine}</span>
              </Button>
              <div>
                <Button size="small" variant="ghost" aria-pressed={lifeView === "health"} onClick={() => setLifeView("health")}>健康</Button>
                <Button size="small" variant="ghost" aria-pressed={lifeView === "wealth"} onClick={() => setLifeView("wealth")}>财富</Button>
              </div>
            </nav>
            <div className="asaba-v2-ambient-row asaba-v2-balance-row">
              <span>DeepSeek 余额</span>
              <div className="asaba-v2-balance-val">
                <strong title={balance?.available ? `现金 ${balance.cashAmount} · 赠金 ${balance.grantedAmount}` : undefined}>
                  {balanceLoading ? "刷新中…" : hasDeepSeekKey === false ? "未配置" : formatBalanceAmount(balance)}
                </strong>
                <Button
                  size="small"
                  variant="ghost"
                  iconOnly
                  aria-label="刷新 DeepSeek 余额"
                  disabled={balanceLoading || hasDeepSeekKey === false}
                  onClick={() => void refreshBalance(false)}
                >
                  ↻
                </Button>
              </div>
            </div>
          </div>
          <div className="asaba-v2-account-wrap">{accountDock}</div>
        </footer>
      </aside>

      {/* Right Main Editorial Canvas */}
      <main className="asaba-v2-main">
        {notice && (
          <div className="asaba-v2-toast" role="status">
            <span>{notice}</span>
            <Button size="small" variant="ghost" iconOnly aria-label="关闭通知" onClick={() => setNotice("")}>×</Button>
          </div>
        )}

        {lifeView && (
          <Suspense fallback={<p role="status">正在打开生活模块…</p>}>
            <AsabaLifeView
              view={lifeView} projects={projects} dashboardRepository={dashboardRepository}
              healthRepository={healthRepository} financeRepository={financeRepository}
              articleRepository={articleRepository} projectRepository={projectRepository}
              dataRevision={dataRevision} onOpenProject={(id) => {
                setProjectView("active");
                setSelectedProjectId(id);
                setTab("projects");
              }}
              onDataChange={notesChanged} onAmbientChange={loadAmbient}
              onOpenSettings={() => setTab("sensors")} onNotice={setNotice} onBack={() => setLifeView(null)}
            />
          </Suspense>
        )}

        {/* TAB 1: CONVERSATION HUB */}
        {!lifeView && tab === "hub" && (
          <section className="asaba-v2-hub">
            <header className="asaba-v2-page-head">
              <div>
                <h1>今天想让我帮你过滤或推进什么？</h1>
                <p>读档案、查项目、联网筛选全部自动完成；只有写入项目、存笔记或派单改代码时才需一键确认。</p>
              </div>
              <div className="asaba-v2-head-actions">
                <Button size="small" variant="ghost" onClick={() => setProfileOpen(true)}>
                  个人档案
                </Button>
                <Button size="small" variant="ghost" disabled={pet.disabled} onClick={() => void pet.toggle()}>
                  {pet.visible ? "收起桌宠" : "呼出桌宠"}
                </Button>
                <Button size="small" variant="secondary" disabled={agent.busy} onClick={agent.newSession}>
                  新对话
                </Button>
              </div>
            </header>

            <div className="asaba-v2-stream">
              {agent.runs.length === 0 ? (
                <div className="asaba-v2-welcome">
                  <article className="asaba-v2-card asaba-v2-brief-card">
                    <div className="asaba-v2-card-head">
                      <span className="asaba-v2-pill">今日静默速览</span>
                      <span className="asaba-v2-card-meta">无需逐个打开旧模块</span>
                    </div>
                    <div className="asaba-v2-brief-grid">
                      <div className="asaba-v2-soft-box">
                        <span className="asaba-v2-soft-label">正在推进的项目</span>
                        <p>{activeProjects.length > 0 ? activeProjects.slice(0, 2).map((p) => p.title).join(" · ") : "目前暂无进行中项目，随时让我帮你立项"}</p>
                      </div>
                      <div className="asaba-v2-soft-box">
                        <span className="asaba-v2-soft-label">AI 资讯过滤</span>
                        <p>{ambient.aiBriefLead || ambient.aiBriefItems[0]?.title || "暂未拉取今日早报，需要时直接问我就行"}</p>
                      </div>
                      <div className="asaba-v2-soft-box">
                        <span className="asaba-v2-soft-label">天气与健康</span>
                        <p>{ambient.weatherLine} · {ambient.sleepLine}</p>
                      </div>
                    </div>
                  </article>

                  <div className="asaba-v2-starters">
                    <span className="asaba-v2-soft-label">直接试试这些真实场景</span>
                    <div className="asaba-v2-starter-row">
                      {STARTER_PROMPTS.map((item) => (
                        <Button key={item.label} variant="secondary" size="small" onClick={() => void handleSend(item.text)}>
                          {item.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                agent.runs.map((run) => {
                  const isCurrent = run.runId === agent.activeRunId;
                  return (
                    <div key={run.runId} className="asaba-v2-turn">
                      <div className="asaba-v2-user-row">
                        <div className="asaba-v2-user-bubble">{run.input}</div>
                      </div>

                      <div className="asaba-v2-reply-block">
                        {isCurrent && agent.toolActivities.length > 0 && (
                          <div className="asaba-v2-tool-pills">
                            {agent.toolActivities.map((item, idx) => (
                              <span key={`${item.tool}-${idx}`} className={`asaba-v2-tool-pill${item.done ? " is-done" : ""}`}>
                                {item.done ? "✓" : "◌"} {item.label}
                              </span>
                            ))}
                          </div>
                        )}

                        {(run.assistantText || isCurrent || run.error) && (
                          <article className="asaba-v2-card asaba-v2-assistant-card">
                            {run.assistantText ? (
                              <Suspense fallback={<p className="asaba-v2-prewrap">{run.assistantText}</p>}>
                                <div className="asaba-v2-markdown">
                                  <AiMarkdown>{run.assistantText}</AiMarkdown>
                                </div>
                              </Suspense>
                            ) : isCurrent ? (
                              <p className="asaba-v2-thinking-line">{agent.statusText || "浅羽正在思考与调用工具…"}</p>
                            ) : null}
                            {run.error && <p className="asaba-v2-error-line">{run.error}</p>}
                          </article>
                        )}

                        {run.cards.map((card) => {
                          const key = card.type === "worker_result" ? card.jobId : card.id;
                          return (
                            <AsabaActionCardView
                              key={key}
                              card={card}
                              confirming={agent.confirmingId === key}
                              onConfirm={agent.confirmCard}
                              onOpenProjects={() => setTab("projects")}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}

              {agent.error && (
                <div className="asaba-v2-error-banner" role="alert">
                  <span>{agent.error}</span>
                  <Button size="small" variant="ghost" onClick={() => agent.setError("")}>知道了</Button>
                </div>
              )}
              <div ref={streamEndRef} />
            </div>

            {/* Unified Multimodal Composer */}
            <div className="asaba-v2-composer-wrap">
              {attachments.length > 0 && (
                <div className="asaba-v2-attachment-bar">
                  {attachments.map((filePath) => (
                    <span key={filePath} className="asaba-v2-attachment-chip">
                      <span>📄 {fileNameOf(filePath)}</span>
                      <Button
                        size="small"
                        variant="ghost"
                        iconOnly
                        aria-label={`移除 ${fileNameOf(filePath)}`}
                        onClick={() => setAttachments((cur) => cur.filter((item) => item !== filePath))}
                      >
                        ×
                      </Button>
                    </span>
                  ))}
                </div>
              )}
              <div className="asaba-v2-composer">
                <Button size="small" variant="ghost" disabled={agent.busy} onClick={() => void handlePickAttachment()}>
                  📎 附件
                </Button>
                <textarea
                  rows={1}
                  className="asaba-v2-input"
                  value={input}
                  disabled={agent.busy}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleComposerKeyDown}
                  placeholder="丢一句模糊想法、附一份论文或报错日志给浅羽…（Enter 发送，Shift+Enter 换行）"
                />
                <Button size="small" variant={listening ? "primary" : "ghost"} disabled={agent.busy} onClick={() => void handleVoiceToggle()}>
                  {listening ? "⏹ 停止听写" : "🎙 语音"}
                </Button>
                {agent.busy ? (
                  <Button size="small" variant="secondary" onClick={() => void agent.cancel()}>
                    停止
                  </Button>
                ) : (
                  <Button size="small" variant="primary" disabled={!input.trim()} onClick={() => void handleSend()}>
                    发送
                  </Button>
                )}
              </div>
            </div>
          </section>
        )}

        {/* TAB 2: PROJECTS & ACTIONS (Active Only + Dedicated Archive & Delete) */}
        {!lifeView && tab === "projects" && (
          <section className="asaba-v2-section">
            <header className="asaba-v2-page-head">
              <div>
                <h1>项目与行动</h1>
                <p>默认只展示还在推进的项目；已结束项目收纳在归档区，支持随时重新激活或安全删除。</p>
              </div>
              <div className="asaba-v2-head-actions">
                <div className="asaba-v2-segment">
                  <Button
                    size="small"
                    variant={projectView === "active" ? "primary" : "ghost"}
                    onClick={() => {
                      setProjectView("active");
                      setSelectedProjectId(null);
                    }}
                  >
                    进行中 ({activeProjects.length})
                  </Button>
                  <Button
                    size="small"
                    variant={projectView === "archived" ? "primary" : "ghost"}
                    onClick={() => {
                      setProjectView("archived");
                      setSelectedProjectId(null);
                    }}
                  >
                    已结束归档 ({archivedProjects.length})
                  </Button>
                </div>
                <Button
                  size="small"
                  variant="primary"
                  onClick={() => {
                    setTab("hub");
                    setInput("我想新建一个项目，目标大概是：");
                  }}
                >
                  让浅羽立项
                </Button>
              </div>
            </header>

            {projectView === "active" && pendingActions.length > 0 && (
              <details className="asaba-v2-card asaba-v2-project-queue">
                <summary>待推进 / 今日行动 · {pendingActions.length} 个项目</summary>
                <ul>
                  {pendingActions.map(({ project, task, dueToday }) => (
                    <li key={task.id} className="asaba-v2-task-row">
                      <div><strong>{task.title}</strong><small>{project.title}{task.dueDate ? ` · ${dueToday ? "到期" : "日期"} ${task.dueDate}` : ""}</small></div>
                      <Button size="small" variant="ghost" onClick={() => setSelectedProjectId(project.id)}>查看项目</Button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="asaba-v2-projects-layout">
              <div className="asaba-v2-project-grid">
                {visibleProjects.length === 0 ? (
                  <article className="asaba-v2-card asaba-v2-empty-card">
                    <p>
                      {projectView === "active"
                        ? "目前没有进行中的项目。去「浅羽对话中枢」聊一个模糊想法，她会帮你整理成清晰路线。"
                        : "归档区目前是空的。已完成的项目点击「归档」后会收纳到这里。"}
                    </p>
                  </article>
                ) : (
                  visibleProjects.map((item) => (
                    <article
                      key={item.id}
                      className={`asaba-v2-card asaba-v2-project-card${selectedProjectId === item.id ? " is-selected" : ""}`}
                    >
                      <div className="asaba-v2-card-head">
                        <span className="asaba-v2-pill">
                          {item.status === "active" ? "推进中" : item.status === "paused" ? "暂停" : "已归档"}
                        </span>
                        <span className="asaba-v2-card-meta">
                          {item.openTaskCount + item.completedTaskCount > 0
                            ? `${item.completedTaskCount}/${item.openTaskCount + item.completedTaskCount} 行动`
                            : "待拆分行动"}
                        </span>
                      </div>
                      <h3 className="asaba-v2-card-title">{item.title}</h3>
                      <p className="asaba-v2-card-summary">{item.outcome || "暂无目标说明"}</p>
                      {folders.has(item.id) && (
                        <p className="asaba-v2-card-meta asaba-v2-folder-path" title={folders.get(item.id) || undefined}>
                          {folders.get(item.id) || "未绑定本地文件夹"}
                        </p>
                      )}
                      {projectView === "active" && (
                        <div className="asaba-v2-soft-box">
                          <span className="asaba-v2-soft-label">下一步</span>
                          <p>{item.nextTask?.title || "暂无明确下一步，可以问浅羽"}</p>
                        </div>
                      )}
                      <div className="asaba-v2-card-actions">
                        <Button size="small" variant="secondary" onClick={() => setSelectedProjectId(item.id)}>
                          查看详情
                        </Button>
                        {projectView === "active" ? (
                          <>
                            <Button
                              size="small"
                              variant="ghost"
                              disabled={agent.busy}
                              onClick={() => void handleSend(projectProgressPrompt(item))}
                            >
                              问浅羽
                            </Button>
                            <Button size="small" variant="ghost" onClick={() => void handleArchiveProject(item)}>
                              归档
                            </Button>
                          </>
                        ) : (
                          <Button size="small" variant="ghost" onClick={() => void handleRestoreProject(item)}>
                            重新激活
                          </Button>
                        )}
                        <Button size="small" variant="danger" onClick={() => void handleDeleteProject(item)}>
                          删除
                        </Button>
                      </div>
                    </article>
                  ))
                )}
              </div>

              {selectedProject && selectedProject.project.id === selectedProjectId && (
                <Suspense fallback={<p role="status">正在打开项目详情…</p>}>
                  <AsabaProjectPanel
                    key={selectedProjectId} detail={selectedProject} repository={projectRepository}
                    folder={folders.get(selectedProjectId)} agentBusy={agent.busy}
                    onChange={projectsChanged} onNotice={setNotice} onClose={() => setSelectedProjectId(null)}
                    onFolderChange={(folder) => updateFolder(selectedProjectId, folder)}
                    onAnalyze={() => void handleSend(projectProgressPrompt(selectedProject.project, true))}
                  />
                </Suspense>
              )}
            </div>
          </section>
        )}

        {!lifeView && tab === "memory" && (
          <Suspense fallback={<p role="status">正在打开笔记与资料…</p>}>
            <AsabaNotesPane repository={articleRepository} notes={notes} projects={projects} query={noteQuery}
              onSearch={setNoteQuery} onChanged={notesChanged} onNotice={setNotice} onOpenProfile={() => setProfileOpen(true)} />
          </Suspense>
        )}

        {/* TAB 4: QUICK LINKS, ENTERTAINMENT, BALANCE & SETTINGS */}
        {!lifeView && tab === "sensors" && (
          <section className="asaba-v2-section">
            <header className="asaba-v2-page-head">
              <div>
                <h1>快捷入口与工具</h1>
                <p>保留你的娱乐窗口与常用网址，集中查看 DeepSeek 余额、模型设置与数据备份。</p>
              </div>
              <div className="asaba-v2-head-actions">
                <Button size="small" variant="secondary" onClick={() => setProfileOpen(true)}>
                  ✦ 编辑个人档案
                </Button>
              </div>
            </header>

            <div className="asaba-v2-sensors-scroll">
              {/* Quick Links & Entertainment Manager */}
              <article className="asaba-v2-card asaba-v2-sensor-card">
                <div className="asaba-v2-card-head">
                  <span className="asaba-v2-pill">娱乐窗口与常用网址</span>
                  <span className="asaba-v2-card-meta">置顶的入口会直接显示在左侧栏</span>
                </div>

                <div className="asaba-v2-links-grid">
                  {[...quickLinks].sort((a, b) => a.order - b.order).map((link) => (
                    <div key={link.id} className="asaba-v2-link-tile">
                      <div className="asaba-v2-link-info">
                        <strong>{link.area === "entertainment" ? "▶ " : ""}{link.title}</strong>
                        <small>{link.area === "entertainment" ? "娱乐窗口" : link.openMode === "internal" ? "内置窗口" : "浏览器打开"}</small>
                      </div>
                      <div className="asaba-v2-link-ops">
                        <Button size="small" variant="secondary" onClick={() => void handleOpenLink(link)}>打开</Button>
                        <Button size="small" variant="ghost" onClick={() => void handleTogglePinLink(link.id)}>
                          {link.pinned ? "取消置顶" : "置顶"}
                        </Button>
                        <Button size="small" variant="ghost" iconOnly aria-label={`删除 ${link.title}`} onClick={() => void handleDeleteQuickLink(link)}>×</Button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="asaba-v2-add-link-row">
                  <input
                    value={newLinkTitle}
                    placeholder="名称（如 B站 / 论文库）"
                    onChange={(e) => setNewLinkTitle(e.target.value)}
                  />
                  <input
                    value={newLinkUrl}
                    placeholder="网址（https://...）"
                    onChange={(e) => setNewLinkUrl(e.target.value)}
                  />
                  <SelectMenu
                    label="打开方式"
                    value={newLinkArea}
                    options={LINK_AREA_OPTIONS}
                    onChange={(value) => setNewLinkArea(value as ToolArea)}
                  />
                  <Button size="small" variant="primary" disabled={!newLinkTitle.trim() || !newLinkUrl.trim()} onClick={() => void handleAddQuickLink()}>
                    添加入口
                  </Button>
                </div>
              </article>

              <div className="asaba-v2-sensors-grid">
                {/* DeepSeek Brain & Balance Card */}
                <article className="asaba-v2-card asaba-v2-sensor-card">
                  <div className="asaba-v2-card-head">
                    <span className="asaba-v2-pill">DeepSeek 大脑与余额</span>
                    <Button size="small" variant="ghost" disabled={balanceLoading || hasDeepSeekKey === false} onClick={() => void refreshBalance(false)}>
                      {balanceLoading ? "刷新中…" : "↻ 刷新余额"}
                    </Button>
                  </div>

                  <div className="asaba-v2-sensor-rows">
                    <div className="asaba-v2-ambient-row">
                      <span>当前可用余额</span>
                      <strong className="asaba-v2-balance-big">
                        {hasDeepSeekKey === false ? "尚未配置 Key" : formatBalanceAmount(balance)}
                      </strong>
                    </div>
                    {balance?.available && (
                      <div className="asaba-v2-ambient-row">
                        <span>余额构成</span>
                        <strong>充值 {balance.cashAmount} · 赠金 {balance.grantedAmount}</strong>
                      </div>
                    )}
                  </div>

                  <div className="asaba-v2-field">
                    <span>默认思考模型</span>
                    <SelectMenu
                      label="默认思考模型"
                      value={defaultModel}
                      options={MODEL_OPTIONS}
                      onChange={handleModelChange}
                    />
                  </div>
                  <div className="asaba-v2-field">
                    <span>{hasDeepSeekKey ? "更新 DeepSeek API Key" : "填写 DeepSeek API Key"}</span>
                    <div className="asaba-v2-quick-add">
                      <input
                        type="password"
                        value={keyDraft}
                        placeholder="sk-..."
                        onChange={(e) => setKeyDraft(e.target.value)}
                      />
                      <Button size="small" variant="primary" disabled={keySaving || !keyDraft.trim()} onClick={() => void handleSaveApiKey()}>
                        {keySaving ? "保存中…" : "保存 Key"}
                      </Button>
                    </div>
                  </div>
                </article>

                {/* Ambient Sensors & Legacy Fallback */}
                <article className="asaba-v2-card asaba-v2-sensor-card">
                  <div className="asaba-v2-card-head">
                    <span className="asaba-v2-pill">后台传感器与数据安全</span>
                    <span className="asaba-v2-card-meta">原有数据 100% 保留</span>
                  </div>
                  <div className="asaba-v2-sensor-rows">
                    <div className="asaba-v2-ambient-row"><span>本地天气缓存</span><strong>{ambient.weatherLine}</strong></div>
                    <div className="asaba-v2-ambient-row"><span>健康与小米手环</span><strong>{ambient.sleepLine}</strong></div>
                    <div className="asaba-v2-ambient-row"><span>AI 资讯早报</span><strong>{ambient.aiBriefItems.length > 0 ? `已缓存 ${ambient.aiBriefItems.length} 条` : "待刷新"}</strong></div>
                  </div>
                  <div className="asaba-v2-card-actions">
                    <Button size="small" variant="secondary" onClick={() => void loadAmbient()}>刷新传感器</Button>
                    <Button size="small" variant="ghost" disabled={pet.disabled} onClick={() => void pet.toggle()}>
                      {pet.visible ? "隐藏桌面浅羽" : "显示桌面浅羽"}
                    </Button>
                    <Button size="small" variant="secondary" disabled={backingUp} onClick={onCreateBackup}>
                      {backingUp ? "备份中…" : "立即本地备份"}
                    </Button>
                    <Button size="small" variant="ghost" disabled={backingUp} onClick={onRestoreBackup}>
                      恢复备份
                    </Button>
                    <Button size="small" variant="ghost" onClick={onOpenLegacyWorkbench}>
                      临时打开传统工作台 ↗
                    </Button>
                  </div>
                </article>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* On-Demand Personal Profile Modal */}
      {profileOpen && (
        <div className="asaba-v2-modal-backdrop" role="presentation" onClick={() => setProfileOpen(false)}>
          <section
            className="asaba-v2-card asaba-v2-modal"
            role="dialog"
            aria-modal="true"
            aria-label="编辑个人档案"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="asaba-v2-card-head">
              <div>
                <span className="asaba-v2-pill">关于我 · profile.md</span>
                <p className="asaba-v2-card-meta" style={{ marginTop: 4 }}>
                  不用频繁改动；填好学历、技术栈、求职方向和生活偏好，浅羽每次对话都会自动参考。
                </p>
              </div>
              <Button size="small" variant="ghost" iconOnly aria-label="关闭档案弹窗" onClick={() => setProfileOpen(false)}>×</Button>
            </header>
            <textarea
              className="asaba-v2-profile-editor"
              rows={13}
              value={profileText}
              onChange={(e) => setProfileText(e.target.value)}
              placeholder="# 个人档案&#10;&#10;## 背景&#10;- 在读专业与核心技术栈&#10;&#10;## 近期目标&#10;- 毕业论文、明年求职方向&#10;&#10;## 偏好&#10;- 回答简短直接，调研给 Top 3 精选和理由"
            />
            <footer className="asaba-v2-card-actions" style={{ justifyContent: "flex-end" }}>
              <Button size="small" variant="ghost" onClick={() => setProfileOpen(false)}>取消</Button>
              <Button size="small" variant="primary" disabled={profileSaving || !profileLoaded} onClick={() => void handleSaveProfile()}>
                {profileSaving ? "保存中…" : "保存个人档案"}
              </Button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
