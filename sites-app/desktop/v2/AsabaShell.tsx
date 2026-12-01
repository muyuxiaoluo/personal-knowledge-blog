import "../styles/asaba-shell.css";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import asabaAvatar from "../asaba.webp";
import type { DashboardRepository } from "../../app/data/dashboard-repository";
import type { FinanceRepository } from "../../app/data/finance-repository";
import type { HealthRepository } from "../../app/data/health-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import type { ProjectSummary } from "../../app/project-types";
import type { AttachmentRepository } from "../../app/data/attachment-repository";
import type { AsabaActionEdits } from "../../app/asaba-agent-types";
import type { QuickLink } from "../../app/workspace-preferences";
import type { AsabaHeartbeatItem, AsabaHeartbeatOpen } from "../asabaHeartbeatApi";
import { companionApi } from "../companionApi";
import { Button } from "../DesktopControls";
import { openQuickLink } from "../integrationApi";
import type { LifeView } from "./AsabaLifeView";
import { projectProgressPrompt, type ProjectQuestion } from "./asabaProjectList";
import { AsabaQuickLinkIcon } from "./AsabaQuickLinkIcon";
import { orderedQuickLinks } from "./asabaQuickLinks";
import { formatBalanceAmount, useAsabaProvider } from "./useAsabaProvider";
import { useAsabaPetVisibility } from "./useAsabaPetVisibility";
import { useAsabaAmbientRefresh } from "./useAsabaAmbientRefresh";
import { AsabaConversationHub } from "./AsabaConversationHub";
import { AsabaHeartbeatSetting } from "./AsabaHeartbeatSetting";
import { AsabaProfileModal } from "./AsabaProfileModal";
import { projectSessionId } from "./asabaSessionFeed";
import { useAsabaAgent, type AgentMood } from "./useAsabaAgent";
import { useAsabaHeartbeat } from "./useAsabaHeartbeat";
import { useAsabaMobileInbox } from "./useAsabaMobileInbox";
import { useAsabaComposerInput } from "./useAsabaComposerInput";
import { useAsabaComposerMedia, type ScreenDraft } from "./useAsabaComposerMedia";
const AsabaTimelineCard = lazy(() => import("./AsabaTimelineCard"));

const AsabaNotesPane = lazy(() => import("./AsabaNotesPane"));
const AsabaProjectsView = lazy(() => import("./AsabaProjectsView"));
const AsabaLifeView = lazy(() => import("./AsabaLifeView"));
const AsabaQuickLinksCard = lazy(() => import("./AsabaQuickLinksCard"));
const AsabaModelCard = lazy(() => import("./AsabaModelCard"));
const AsabaImageSearchCard = lazy(() => import("./AsabaImageSearchCard"));
const AsabaMcpSettingsCard = lazy(() => import("./AsabaMcpSettingsCard"));
const AsabaMobileBridgeCard = lazy(() => import("./AsabaMobileBridgeCard"));
const AsabaMobileInboxDrawer = lazy(() => import("./AsabaMobileInboxDrawer"));

type ShellTab = "hub" | "projects" | "memory" | "sensors";

export type AsabaShellProps = {
  articleRepository: SqliteArticleRepository;
  attachmentRepository: AttachmentRepository;
  projectRepository: SqliteProjectRepository;
  dashboardRepository: DashboardRepository;
  healthRepository: HealthRepository;
  financeRepository: FinanceRepository;
  displayName: string;
  quickLinks: QuickLink[];
  dataRevision: number;
  backingUp: boolean;
  dataSafetySettings: ReactNode;
  screenDraft: ScreenDraft | null;
  onScreenDraftHandled: () => void;
  companionConversation?: { sessionId: string } | null;
  onCompanionConversationHandled?: () => void;
  onRepositoryChange?: () => void;
  onSaveQuickLinks: (links: QuickLink[]) => Promise<void>;
  onCreateBackup: () => void;
  onRestoreBackup: () => void;
  onOpenLegacyWorkbench: () => void;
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
  "摸完啦，刚才那件事可以往前推了。",
  "先喝口水，别等到嘴比文档还干。",
  "纠结半天了？挑个小步骤试一下。",
];

export function AsabaShell({
  articleRepository,
  attachmentRepository,
  projectRepository,
  dashboardRepository,
  healthRepository,
  financeRepository,
  displayName,
  quickLinks,
  dataRevision,
  backingUp,
  dataSafetySettings,
  screenDraft,
  onScreenDraftHandled,
  companionConversation,
  onCompanionConversationHandled,
  onRepositoryChange,
  onSaveQuickLinks,
  onCreateBackup,
  onRestoreBackup,
  onOpenLegacyWorkbench,
}: AsabaShellProps) {
  const [tab, setActiveTab] = useState<ShellTab>("hub");
  const [lifeView, setLifeView] = useState<LifeView | null>(null);
  const activeNavTab = lifeView ? null : tab;

  function setTab(next: ShellTab) {
    if (next === "memory") setNotesMounted(true);
    setLifeView(null);
    setActiveTab(next);
  }
  const [notice, setNotice] = useState("");
  const [patBounce, setPatBounce] = useState(0);
  const [patLine, setPatLine] = useState("");

  // Hub composer state
  const [listening, setListening] = useState(false);

  // Projects view state
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectRevision, setProjectRevision] = useState(0);

  const [profileOpen, setProfileOpen] = useState(false);
  const [notesMounted, setNotesMounted] = useState(false);
  const [noteRequest, setNoteRequest] = useState<{ id: string | null } | null>(null);
  const [hasNoteDraft, setHasNoteDraft] = useState(false);

  // Sensors, DeepSeek Balance & Quick Links state
  const { ambient, loadAmbient } = useAsabaAmbientRefresh(dashboardRepository, healthRepository, activeNavTab === "hub", dataRevision, setNotice);
  const provider = useAsabaProvider(setNotice);
  const { official, hasKey: hasDeepSeekKey, balance, balanceLoading, refreshBalance } = provider;
  const pet = useAsabaPetVisibility(setNotice);

  const prevRunRef = useRef<{ sessionId: string; busy: boolean } | null>(null);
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

  function projectsChanged() {
    void loadProjects();
    setProjectRevision((current) => current + 1);
    onRepositoryChange?.();
  }

  function notesChanged() {
    setProjectRevision((current) => current + 1);
    onRepositoryChange?.();
  }

  const agent = useAsabaAgent({
    repositories,
    provider: provider.settings,
    onDataCommitted: () => {
      void loadProjects();
      setProjectRevision((current) => current + 1);
      onRepositoryChange?.();
    },
    onNotice: (message) => setNotice(message),
  });
  const { confirmCard, selectSession } = agent;
  const [input, setInput] = useAsabaComposerInput(agent.sessionId);
  const heartbeat = useAsabaHeartbeat(activeNavTab === "sensors");
  const mobileInbox = useAsabaMobileInbox();
  const openHeartbeat = useEffectEvent(({ prompt, projectId }: AsabaHeartbeatOpen) => {
    setTab("hub");
    if (!prompt) return;
    const project = projects.find(({ id }) => id === projectId);
    const sessionId = project ? agent.openProjectSession(project) : agent.sessionId;
    setInput((draft) => [draft.trimEnd(), prompt].filter(Boolean).join("\n\n"), sessionId);
  });

  useEffect(() => {
    const subscription = listen<AsabaHeartbeatOpen>("asaba-v2-open-heartbeat", ({ payload }) => openHeartbeat(payload));
    void subscription.catch(() => {});
    return () => { void subscription.then((stop) => stop()).catch(() => {}); };
  }, []);

  // Auto-refresh DeepSeek balance silently whenever a run finishes.
  useEffect(() => {
    const previous = prevRunRef.current;
    if (previous?.sessionId === agent.sessionId && previous.busy && !agent.busy && hasDeepSeekKey) {
      void refreshBalance(true);
    }
    prevRunRef.current = { sessionId: agent.sessionId, busy: agent.busy };
  }, [agent.sessionId, agent.busy, hasDeepSeekKey, refreshBalance]);

  // Listen for companion-pet handoff to commit repository writes cleanly inside main window.
  useEffect(() => {
    const stopPromise = listen<{ actionId: string; editedPayload?: AsabaActionEdits }>("asaba-v2-commit-action", ({ payload }) => {
      if (!payload?.actionId) return;
      setTab("hub");
      void confirmCard(payload.actionId, payload.editedPayload);
    });
    return () => {
      void stopPromise.then((stop) => stop());
    };
  }, [confirmCard]);

  useEffect(() => {
    if (!companionConversation) return;
    setTab("hub");
    selectSession(companionConversation.sessionId);
    onCompanionConversationHandled?.();
  }, [companionConversation, onCompanionConversationHandled, selectSession]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects, dataRevision]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const activeProjects = useMemo(
    () => projects.filter((item) => item.status !== "completed"),
    [projects],
  );
  const pinnedQuickLinks = useMemo(
    () => orderedQuickLinks(quickLinks).filter((item) => item.pinned).slice(0, 6),
    [quickLinks],
  );

  function handlePatAsaba() {
    setPatBounce((n) => n + 1);
    const next = PAT_LINES[Math.floor(Math.random() * PAT_LINES.length)];
    setPatLine(next);
  }

  const media = useAsabaComposerMedia(activeNavTab === "hub", agent.busy || agent.handingOff, setNotice, agent.sessionId, agent);
  const { receiveScreen } = media;
  useEffect(() => {
    if (!screenDraft) return;
    setLifeView(null);
    setActiveTab("hub");
    receiveScreen(screenDraft);
    onScreenDraftHandled();
  }, [screenDraft, receiveScreen, onScreenDraftHandled]);

  async function handleSend(customText?: string) {
    const text = (customText ?? input).trim();
    if (!text || agent.busy || agent.handingOff || media.mounting || (!customText && media.capturing)) return false;
    const files = customText ? [] : media.files;
    if (!customText) {
      setInput("");
      media.clear();
    }
    setTab("hub");
    setPatLine("");
    const ok = await agent.send(text, files.map((file) => file.path), agent.sessionId);
    if (!ok && !customText) {
      setInput((current) => current || text);
      media.restore(files);
    }
    return ok;
  }

  async function handleHeartbeatSend({ prompt, projectId }: AsabaHeartbeatItem) {
    if (!prompt || agent.handingOff) return false;
    const project = projects.find(({ id }) => id === projectId);
    if (!project) return handleSend(prompt);
    const sessionId = agent.openProjectSession(project);
    if (agent.isSessionBusy(sessionId)) return false;
    setPatLine("");
    return agent.send(prompt, [], sessionId);
  }

  function projectChat(project: Pick<ProjectSummary, "id" | "title">, prompt: string, draft = false) {
    const id = agent.openProjectSession(project);
    setTab("hub");
    setPatLine("");
    if (draft) setInput(prompt, id);
    else if (!agent.isSessionBusy(id)) void agent.send(prompt, [], id);
  }

  function askAboutProject(project: Pick<ProjectSummary, "id" | "title">, question: ProjectQuestion) {
    projectChat(project, projectProgressPrompt(project, question));
  }

  function chatAboutInboxItem(title: string) {
    const id = agent.newSession();
    setTab("hub");
    setPatLine("");
    void agent.send(`我刚记了一条随想或待办：「${title}」。帮我一起理一理它。`, [], id);
  }

  function planProject() {
    const id = agent.newSession();
    setInput("我想新建一个项目，目标大概是：", id);
    setTab("hub");
  }

  async function startGuidedProfileFill() {
    setProfileOpen(false);
    setTab("hub");
    const id = agent.newSession();
    const prompt = "帮我用轻松聊几句的方式梳理一下我的个人档案吧，先看看我现有档案，然后每次问 2–3 个具体好答的问题，聊完帮我整理成精简的 profile.md。";
    if (!await agent.send(prompt, [], id)) setInput((draft) => draft || prompt, id);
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

  async function handleOpenLink(link: QuickLink) {
    try {
      await openQuickLink(link);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : `无法打开 ${link.title}`);
    }
  }

  const displayMood: AgentMood | "happy" = patLine && agent.mood === "idle" ? "happy" : agent.mood;
  const stageSpeech = agent.statusText
    ? agent.statusText
    : patLine
      ? patLine
      : official && hasDeepSeekKey === false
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
              variant="ghost" aria-current={activeNavTab === "hub" ? "page" : undefined}
              className={`asaba-v2-nav-item${activeNavTab === "hub" ? " is-active" : ""}`}
              onClick={() => setTab("hub")}
            >
              <span className="asaba-v2-nav-label"><span className="asaba-v2-nav-icon" aria-hidden="true">✦</span><span>浅羽对话中枢</span></span>
              <small>主页</small>
            </Button>
            <Button
              variant="ghost" aria-current={activeNavTab === "projects" ? "page" : undefined}
              className={`asaba-v2-nav-item${activeNavTab === "projects" ? " is-active" : ""}`}
              onClick={() => setTab("projects")}
            >
              <span className="asaba-v2-nav-label"><span className="asaba-v2-nav-icon" aria-hidden="true">◈</span><span>项目与行动</span></span>
              <small className="asaba-v2-nav-count">{activeProjects.length}</small>
            </Button>
            <Button
              variant="ghost" aria-current={activeNavTab === "memory" ? "page" : undefined}
              className={`asaba-v2-nav-item${activeNavTab === "memory" ? " is-active" : ""}`}
              onClick={() => { setNoteRequest({ id: null }); setTab("memory"); }}
            >
              <span className="asaba-v2-nav-label"><span className="asaba-v2-nav-icon" aria-hidden="true">▤</span><span>笔记与资料</span></span>
              {hasNoteDraft && <span className="asaba-v2-draft-dot" role="img" aria-label="有未保存的草稿" />}
            </Button>
            <Button
              variant="ghost" aria-current={activeNavTab === "sensors" ? "page" : undefined}
              className={`asaba-v2-nav-item${activeNavTab === "sensors" ? " is-active" : ""}`}
              onClick={() => setTab("sensors")}
            >
              <span className="asaba-v2-nav-label"><span className="asaba-v2-nav-icon" aria-hidden="true">◌</span><span>快捷入口与工具</span></span>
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
                    <AsabaQuickLinkIcon link={link} /><span>{link.title}</span>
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
            {official && <div className="asaba-v2-ambient-row asaba-v2-balance-row">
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
            </div>}
          </div>
        </footer>
      </aside>

      {/* Right Main Editorial Canvas */}
      <main className={`asaba-v2-main${activeNavTab === "hub" ? " asaba-v2-main--conversation" : ""}`}>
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
                setSelectedProjectId(id);
                setTab("projects");
              }}
              onDataChange={notesChanged} onAmbientChange={loadAmbient}
              onOpenSettings={() => setTab("sensors")} onNotice={setNotice} onBack={() => setLifeView(null)}
            />
          </Suspense>
        )}

        {!lifeView && tab === "hub" && (
          <AsabaConversationHub agent={agent} media={media} activeProjects={activeProjects} ambient={ambient} onRefreshAmbient={() => void loadAmbient(true)} pet={pet} officialProvider={official}
            input={input} listening={listening} onInput={setInput} onSend={(prompt) => void handleSend(prompt)}
            onVoice={() => void handleVoiceToggle()} onOpenProfile={() => setProfileOpen(true)} onOpenProjects={() => setTab("projects")}
            heartbeatItems={heartbeat.status?.inbox ?? []} onSendHeartbeat={handleHeartbeatSend}
            onDismissHeartbeat={heartbeat.dismiss} onNotice={setNotice}
            mobileInbox={mobileInbox.length > 0 ? <Suspense fallback={null}>
              <AsabaMobileInboxDrawer items={mobileInbox} articles={articleRepository} attachments={attachmentRepository}
                blocked={agent.busy || agent.handingOff} onNotice={setNotice} onNotesChanged={notesChanged}
                onOrganize={(prompt, paths) => agent.send(prompt, paths, agent.newSession())} />
            </Suspense> : null} />
        )}

        {!lifeView && tab === "projects" && (
          <Suspense fallback={<p role="status">正在打开项目与行动…</p>}>
            <AsabaProjectsView projects={projects} repository={projectRepository} articles={articleRepository}
              revision={dataRevision + projectRevision} selectedId={selectedProjectId} onSelect={setSelectedProjectId}
              onChange={projectsChanged} onNotice={setNotice} onAsk={askAboutProject} onProjectChat={projectChat}
              onChat={chatAboutInboxItem} onPlan={planProject} isAgentBusy={(id) => agent.isSessionBusy(projectSessionId(id))}
              onOpenNote={(id) => { setNoteRequest({ id }); setTab("memory"); }} />
          </Suspense>
        )}

        {notesMounted && (
          <div className="asaba-notes-tab" hidden={Boolean(lifeView) || tab !== "memory"}>
            <Suspense fallback={<p role="status">正在打开笔记与资料…</p>}>
              <AsabaNotesPane noteRequest={noteRequest} repository={articleRepository} attachmentRepository={attachmentRepository}
                projects={projects} revision={dataRevision + projectRevision} onChanged={notesChanged} onNotice={setNotice}
                onDraftPresenceChange={setHasNoteDraft} onOpenProfile={() => setProfileOpen(true)} />
            </Suspense>
          </div>
        )}

        {/* TAB 4: QUICK LINKS, ENTERTAINMENT, BALANCE & SETTINGS */}
        {!lifeView && tab === "sensors" && (
          <section className="asaba-v2-section asaba-v2-settings-section">
            <header className="asaba-v2-page-head">
              <div>
                <h1>快捷入口与工具</h1>
                <p>常用网址、AI 服务、外部工具与数据安全，都在这里。</p>
              </div>
            </header>

            <div className="asaba-v2-sensors-scroll">
              <Suspense fallback={<p role="status">正在打开快捷入口…</p>}>
                <AsabaQuickLinksCard links={quickLinks} onOpen={(link) => void handleOpenLink(link)} onSave={onSaveQuickLinks} onNotice={setNotice} />
              </Suspense>

              <div className="asaba-v2-sensors-grid">
                <Suspense fallback={<p role="status">正在打开模型设置…</p>}>
                  <AsabaModelCard key={provider.settings.apiBaseUrl} provider={provider} onNotice={setNotice} />
                  <AsabaImageSearchCard onNotice={setNotice} />
                  <AsabaMcpSettingsCard onNotice={setNotice} />
                  <AsabaMobileBridgeCard onNotice={setNotice} />
                </Suspense>

                {/* Ambient Sensors & Legacy Fallback */}
                <article className="asaba-v2-card asaba-v2-sensor-card">
                  <header className="asaba-v2-card-head">
                    <h2 className="asaba-v2-card-title">浅羽与数据安全</h2>
                    <span className="asaba-v2-pill asaba-v2-pill--blush">♡ 原有数据 100% 保留</span>
                  </header>
                  <div className="asaba-v2-sensor-rows">
                    <div className="asaba-v2-ambient-row">
                      <span>个人档案</span>
                      <Button size="small" variant="secondary" onClick={() => setProfileOpen(true)}>编辑档案</Button>
                    </div>
                    <AsabaHeartbeatSetting status={heartbeat.status} unavailable={heartbeat.unavailable}
                      onSetEnabled={heartbeat.setEnabled} onNotice={setNotice} />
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
                  {dataSafetySettings}
                  <Suspense fallback={null}><AsabaTimelineCard /></Suspense>
                </article>
              </div>
            </div>
          </section>
        )}
      </main>

      <AsabaProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} onNotice={setNotice}
        onGuidedFill={() => void startGuidedProfileFill()} />
    </div>
  );
}
