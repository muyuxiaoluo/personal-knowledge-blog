import { Button } from "./DesktopControls";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isRegistered, register } from "@tauri-apps/plugin-global-shortcut";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import Database from "@tauri-apps/plugin-sql";
import { relaunch } from "@tauri-apps/plugin-process";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../app/data/error-message";
import { CLOUD_SYNC_ENABLED_KEY, loadCloudSyncEnabled, startDesktopSyncSchedule, startSyncSessionRestore } from "./sync-schedule";
import { AsabaDataSafetySettings } from "./v2/AsabaDataSafetySettings";
import type { ScreenDraft } from "./v2/useAsabaComposerMedia";
import { DesktopThemeProvider, loadDesktopTheme, saveDesktopTheme, type ThemeId } from "./DesktopThemes";
import {
  loadDesktopFontPreset,
  saveDesktopFontPreset,
  type FontPresetId,
} from "./DesktopTypography";
import { WorkbenchIcon } from "./WorkbenchIcon";
import {
  CloudSyncClient,
  CloudSyncError,
  type LoginResult,
  type SyncResult,
} from "../app/data/cloud-sync-client";
import { initialProjectSeeds } from "../app/data/project-seeds";
import { SqliteArticleRepository } from "../app/data/sqlite-article-repository";
import {
  AttachmentRepository,
  migrateLegacyInlineImages,
} from "../app/data/attachment-repository";
import { SqliteProjectRepository } from "../app/data/sqlite-project-repository";
import { SqliteWorkRepository } from "../app/data/sqlite-work-repository";
import { WorkspacePreferencesRepository } from "../app/data/workspace-preferences-repository";
import { SqliteAiRepository } from "../app/data/sqlite-ai-repository";
import { IntegrationRepository } from "../app/data/integration-repository";
import { DashboardRepository } from "../app/data/dashboard-repository";
import type { HealthRepository } from "../app/data/health-repository";
import type { FinanceRepository } from "../app/data/finance-repository";
import type { PrivateRepository } from "../app/data/private-repository";
import { PrivateRequestError, PrivateSyncClient } from "../app/data/private-sync-client";
import { systemSecrets } from "../app/data/secret-store";
const PrivateSyncPanel = lazy(async () => ({ default: (await import("../app/PrivateSyncPanel")).PrivateSyncPanel }));
const AccountPasswordForm = lazy(async () => ({ default: (await import("./AccountPasswordForm")).AccountPasswordForm }));
const AppUpdater = lazy(async () => ({ default: (await import("./AppUpdater")).AppUpdater }));
import {
  UniversalSyncRepository,
  type SyncConflict,
  type SyncItemError,
  type SyncRecycleItem,
} from "../app/data/universal-sync-repository";

import {
  addDefaultAiLinks,
  addDefaultEntertainmentLinks,
  normalizeDisplayName,
  readLegacyQuickLinks,
  type QuickLink,
} from "../app/workspace-preferences";
import type { Article } from "../app/types";
import { defaultHealthReminderPreferences, type HealthReminderPreferences } from "../app/reminder-preferences";
import {
  buildCapturedArticle,
  findExistingCapturedSource,
  type EntertainmentCaptureRequest,
} from "../app/entertainment-capture";
import { useConfirmDialog } from "./DesktopControls";

const DesktopWorkbench = lazy(async () => ({
  default: (await import("./DesktopWorkbench")).DesktopWorkbench,
}));
const AsabaShell = lazy(async () => ({
  default: (await import("./v2/AsabaShell")).AsabaShell,
}));

const defaultServerUrl = "https://mind.47-108-88-117.sslip.io";
const quickCaptureShortcut = "CommandOrControl+Shift+Space";
const expenseCaptureShortcut = "CommandOrControl+Shift+M";
let shortcutInitialization: Promise<void> | null = null;

type BackupPath = {
  path: string;
};

type StoredRefreshSession = {
  serverUrl: string;
  username: string;
  refreshToken: string;
  expiresAt: string;
};

type DesktopRuntime = {
  articleRepository: SqliteArticleRepository;
  attachmentRepository: AttachmentRepository;
  projectRepository: SqliteProjectRepository;
  workRepository: SqliteWorkRepository;
  preferencesRepository: WorkspacePreferencesRepository;
  aiRepository: SqliteAiRepository;
  integrationRepository: IntegrationRepository;
  dashboardRepository: DashboardRepository;
  healthRepository: HealthRepository;
  financeRepository: FinanceRepository;
  privateRepository: PrivateRepository;
  syncRepository: UniversalSyncRepository;
};

type TauriSqliteDatabase = Database & {
  transaction(statements: Array<{ sql: string; bindValues?: Array<string | number | null | Uint8Array> }>): Promise<void>;
};

type DesktopRuntimeStartup = {
  runtime: DesktopRuntime;
  activeFocusId: string | null;
  displayName: string;
  avatarDataUrl: string;
  quickLinks: QuickLink[];
  healthReminder: HealthReminderPreferences;
};

let desktopRuntimeInitialization: Promise<DesktopRuntimeStartup> | null = null;
let attachmentMigration: Promise<Awaited<ReturnType<typeof migrateLegacyInlineImages>>> | null = null;

function initializeDesktopRuntime() {
  desktopRuntimeInitialization ??= Database.load("sqlite:mind-garden.db")
    .then(async (database) => {
      const [{ HealthRepository }, { FinanceRepository }] = await Promise.all([
        import("../app/data/health-repository"),
        import("../app/data/finance-repository"),
      ]);
      const { default: seedArticles } = await import("../app/generated/articles.json");
      const transactionalDatabase = database as TauriSqliteDatabase;
      transactionalDatabase.transaction = async (statements) => {
        await invoke("execute_sqlite_transaction", { statements });
      };
      const articleRepository = new SqliteArticleRepository(transactionalDatabase, {
        seedArticles: seedArticles as Article[],
      });
      const attachmentRepository = new AttachmentRepository(transactionalDatabase);
      const projectRepository = new SqliteProjectRepository(transactionalDatabase, {
        seedProjects: initialProjectSeeds,
      });
      const workRepository = new SqliteWorkRepository(transactionalDatabase);
      const preferencesRepository = new WorkspacePreferencesRepository(transactionalDatabase);
      const aiRepository = new SqliteAiRepository(transactionalDatabase);
      const integrationRepository = new IntegrationRepository(transactionalDatabase);
      const dashboardRepository = new DashboardRepository(transactionalDatabase);
      const healthRepository = new HealthRepository(transactionalDatabase);
      const financeRepository = new FinanceRepository(transactionalDatabase);
      await Promise.all([
        articleRepository.ready(),
        attachmentRepository.initialize(),
        projectRepository.ready(),
        preferencesRepository.ready(),
        dashboardRepository.ready(),
        healthRepository.ready(),
        financeRepository.ready(),
        aiRepository.cleanupExpired(),
      ]);
      await workRepository.ready();
      const { PrivateRepository } = await import("../app/data/private-repository");
      const privateRepository = new PrivateRepository(transactionalDatabase);
      await privateRepository.ready();
      const syncRepository = new UniversalSyncRepository(transactionalDatabase);
      await syncRepository.initialize();
      await attachmentRepository.cleanupAbandonedDrafts();
      const [activeFocusAtStartup, preferences, healthReminder] = await Promise.all([
        workRepository.getActiveSession(),
        preferencesRepository.getPreferences(),
        preferencesRepository.getHealthReminder(),
      ]);
      const resolvedQuickLinks = preferences.quickLinks
        ?? addDefaultAiLinks(addDefaultEntertainmentLinks(readLegacyQuickLinks(localStorage)));
      if (!preferences.quickLinks) await preferencesRepository.saveQuickLinks(resolvedQuickLinks);
      return {
        runtime: {
          articleRepository,
          attachmentRepository,
          projectRepository,
          workRepository,
          preferencesRepository,
          aiRepository,
          integrationRepository,
          dashboardRepository,
          healthRepository,
          financeRepository,
          privateRepository,
          syncRepository,
        },
        activeFocusId: activeFocusAtStartup?.id ?? null,
        displayName: preferences.displayName,
        avatarDataUrl: preferences.avatarDataUrl,
        quickLinks: resolvedQuickLinks,
        healthReminder,
      };
    })
    .catch((error) => {
      desktopRuntimeInitialization = null;
      throw error;
    });
  return desktopRuntimeInitialization;
}

function describeStartupError(error: unknown) {
  if (typeof error === "string" && error.trim()) return error;
  if (!(error instanceof Error)) return "无法打开本地资料库";
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error) return `${error.message}：${cause.message}`;
  if (cause) return `${error.message}：${String(cause)}`;
  return error.message;
}

async function requestNotificationPermissionIfAvailable() {
  if (!isTauri()) return false;
  try {
    if (await isPermissionGranted()) return true;
    return await requestPermission() === "granted";
  } catch {
    return false;
  }
}

type SyncNotice = {
  tone: "quiet" | "success" | "warning";
  text: string;
};

export function DesktopApp() {
  const confirm = useConfirmDialog();
  const [runtime, setRuntime] = useState<DesktopRuntime | null>(null);
  const [startupError, setStartupError] = useState("");
  const [showAccount, setShowAccount] = useState(false);
  const [cloudSyncEnabled, setCloudSyncEnabled] = useState(() => loadCloudSyncEnabled(localStorage));
  const cloudEnabledRef = useRef(cloudSyncEnabled);
  const [cloudTasks, setCloudTasks] = useState(0);
  const cloudTasksRef = useRef(0);
  const [legacyMode, setLegacyMode] = useState(false);
  const [screenDraft, setScreenDraft] = useState<ScreenDraft | null>(null);
  const [companionConversation, setCompanionConversation] = useState<{ sessionId: string } | null>(null);
  const clearScreenDraft = useCallback(() => setScreenDraft(null), []);
  const handleCompanionConversation = useCallback(() => setCompanionConversation(null), []);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<ScreenDraft>("asaba-screen-draft", ({ payload }) => {
      if (!active) return;
      setLegacyMode(false);
      setScreenDraft(payload);
    });
    void subscription.catch(() => undefined);
    return () => { active = false; void subscription.then((stop) => stop()).catch(() => undefined); };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<{ sessionId: string }>("asaba-v2-open-session", ({ payload }) => {
      if (!active || !payload?.sessionId) return;
      setCompanionConversation(payload);
      setLegacyMode(false);
    });
    void subscription.catch(() => undefined);
    return () => { active = false; void subscription.then((stop) => stop()).catch(() => undefined); };
  }, []);
  const [lastSyncAccount, setLastSyncAccount] = useState(() => {
    const savedUsername = localStorage.getItem("mind-garden.username");
    const savedServer = localStorage.getItem("mind-garden.server-url");
    return savedUsername && savedServer ? { username: savedUsername, serverUrl: savedServer } : null;
  });
  const [username, setUsername] = useState(
    () => localStorage.getItem("mind-garden.username") || "owner",
  );
  const [password, setPassword] = useState("");
  const [serverUrl, setServerUrl] = useState(
    () => localStorage.getItem("mind-garden.server-url") || defaultServerUrl,
  );
  const [session, setSessionState] = useState<LoginResult | null>(null);
  const sessionRef = useRef<LoginResult | null>(null);
  const sessionRestoreAllowed = useRef(true);
  const setSession = useCallback((value: LoginResult | null) => {
    sessionRef.current = value;
    setSessionState(value);
  }, []);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncCenter, setSyncCenter] = useState({ pending: 0, errors: 0, conflicts: 0, recycled: 0, cursor: "" });
  const [syncConflicts, setSyncConflicts] = useState<SyncConflict[]>([]);
  const [syncErrors, setSyncErrors] = useState<SyncItemError[]>([]);
  const [syncRecycle, setSyncRecycle] = useState<SyncRecycleItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [revision, setRevision] = useState(0);
  const [mutationRevision, setMutationRevision] = useState(0);
  const [workbenchEditing, setWorkbenchEditing] = useState(false);
  const [startupActiveFocusId, setStartupActiveFocusId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [avatarDataUrl, setAvatarDataUrl] = useState("");
  const [quickLinks, setQuickLinks] = useState<QuickLink[]>([]);
  const [healthReminder, setHealthReminder] = useState<HealthReminderPreferences>(() => ({ ...defaultHealthReminderPreferences }));
  const [notice, setNotice] = useState<SyncNotice>({
    tone: "quiet",
    text: "本地资料库准备中…",
  });
  const [themeId, setThemeId] = useState<ThemeId>(loadDesktopTheme);
  const [fontPresetId, setFontPresetId] = useState<FontPresetId>(loadDesktopFontPreset);
  useEffect(() => {
    // Portalled menus and confirmations must share the workspace palette.
    document.documentElement.dataset.workspaceTheme = themeId;
    return () => { delete document.documentElement.dataset.workspaceTheme; };
  }, [themeId]);
  const syncInFlight = useRef(false);
  const activeCaptureRequests = useRef(new Set<string>());

  useEffect(() => {
    if (fontPresetId === "wenkai") void import("./font-wenkai.css");
    if (fontPresetId === "serif") void import("./font-serif.css");
  }, [fontPresetId]);

  useEffect(() => {
    if (notice.tone !== "success" || !notice.text) return;
    const timer = window.setTimeout(() => setNotice({ tone: "quiet", text: "" }), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    void listen("request-app-quit", async () => {
      if (workbenchEditing && !await confirm({
        title: "退出前放弃未保存内容？",
        description: "当前编辑还没有结束。退出后，尚未保存的内容不会保留。",
        confirmLabel: "放弃并退出",
        tone: "warning",
      })) return;
      const activeFocus = await runtime?.workRepository.getActiveSession().catch(() => null);
      if (activeFocus) await runtime?.workRepository.stopSession(activeFocus.id).catch(() => undefined);
      void invoke("quit_app");
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [confirm, runtime, workbenchEditing]);

  useEffect(() => {
    if (!isTauri()) return;
    const appWindow = getCurrentWindow();
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    let closing = false;
    void appWindow.onCloseRequested(async (event) => {
      if (closing) return;
      event.preventDefault();
      if (workbenchEditing && !await confirm({
        title: "退出前放弃未保存内容？",
        description: "当前编辑还没有结束。退出后，尚未保存的内容不会保留。",
        confirmLabel: "放弃并退出",
        tone: "warning",
      })) return;
      const activeFocus = await runtime?.workRepository.getActiveSession().catch(() => null);
      if (activeFocus) await runtime?.workRepository.stopSession(activeFocus.id).catch(() => undefined);
      closing = true;
      await invoke("quit_app");
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [confirm, runtime, workbenchEditing]);

  useEffect(() => {
    if (!isTauri() || shortcutInitialization) return;
    shortcutInitialization = (async () => {
      if (!await isRegistered(quickCaptureShortcut)) {
        await register(quickCaptureShortcut, async (event) => {
          if (event.state !== "Pressed") return;
          await invoke("show_main_window").catch(() => undefined);
          window.dispatchEvent(new Event("mind-garden:quick-capture"));
        });
      }
      if (!await isRegistered(expenseCaptureShortcut)) {
        await register(expenseCaptureShortcut, async (event) => {
          if (event.state !== "Pressed") return;
          await invoke("show_main_window").catch(() => undefined);
          window.dispatchEvent(new Event("mind-garden:quick-expense"));
        });
      }
    })().catch((error) => {
      shortcutInitialization = null;
      setNotice({
        tone: "warning",
        text: error instanceof Error
          ? `全局快速记录暂不可用：${error.message}`
          : "全局快速记录暂不可用",
      });
    });
  }, []);

  useEffect(() => {
    let active = true;
    initializeDesktopRuntime()
      .then((startup) => {
        if (!active) return;
        setRuntime(startup.runtime);
        setStartupActiveFocusId(startup.activeFocusId);
        setDisplayName(startup.displayName);
        setAvatarDataUrl(startup.avatarDataUrl);
        setQuickLinks(startup.quickLinks);
        setHealthReminder(startup.healthReminder);
        setNotice({ tone: "quiet", text: "" });
        attachmentMigration ??= migrateLegacyInlineImages(
          startup.runtime.articleRepository,
          startup.runtime.attachmentRepository,
          async () => { await invoke("create_backup_bundle"); },
        );
        void attachmentMigration.then((result) => {
          if (!active || (!result.migratedArticles && !result.failedArticles)) return;
          setRevision((value) => value + 1);
          setNotice({
            tone: result.failedArticles ? "warning" : "success",
            text: result.failedArticles
              ? `已迁移 ${result.migratedImages} 张旧图片；${result.failedArticles} 篇笔记需稍后处理，原文未被修改。`
              : `已安全迁移 ${result.migratedImages} 张旧图片。`,
          });
        }).catch((error) => {
          if (!active) return;
          setNotice({
            tone: "warning",
            text: error instanceof Error
              ? `旧图片迁移尚未开始：${error.message}`
              : "旧图片迁移尚未开始，升级前安全备份失败。",
          });
        });
      })
      .catch((error) => {
        if (!active) return;
        setStartupError(describeStartupError(error));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isTauri() || !runtime) return;
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    void listen<EntertainmentCaptureRequest>("entertainment-capture-request", async ({ payload }) => {
      const requestId = payload.snapshot.requestId;
      if (!requestId || activeCaptureRequests.current.has(requestId)) return;
      activeCaptureRequests.current.add(requestId);
      let success = false;
      let message = "保存没有完成";
      try {
        if (payload.mode === "explore") {
          const articles = await runtime.articleRepository.list();
          const existing = findExistingCapturedSource(articles, payload.snapshot);
          if (existing) {
            success = true;
            message = existing.branch === "已归档"
              ? "这条内容已经在探索库的归档中"
              : "已经收集过这条内容";
          } else {
            await runtime.articleRepository.save(buildCapturedArticle(payload));
            success = true;
            message = "已经收进探索库";
          }
        } else {
          await runtime.articleRepository.save(buildCapturedArticle(payload));
          success = true;
          message = "这一刻已经放进待整理";
        }
        if (success) {
          const pending = await runtime.articleRepository.listPendingChanges();
          setPendingCount(pending.length);
          setRevision((value) => value + 1);
          setMutationRevision((value) => value + 1);
        }
      } catch (reason) {
        message = reason instanceof Error ? reason.message : "保存当前内容失败";
      } finally {
        await invoke("entertainment_capture_complete", {
          requestId,
          success,
          message,
        }).catch(() => undefined);
        activeCaptureRequests.current.delete(requestId);
      }
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [runtime]);

  // Keep the switch on until started transfers settle, including private
  // sync, attachment fetches and credential refresh.
  const runCloudTask = useCallback(async <T,>(task: () => Promise<T>): Promise<T> => {
    if (!cloudEnabledRef.current) throw new Error("云同步已停用。");
    setCloudTasks(++cloudTasksRef.current);
    try {
      return await task();
    } finally {
      setCloudTasks(--cloudTasksRef.current);
    }
  }, []);

  function toggleCloudSync() {
    if (syncInFlight.current || cloudTasksRef.current) return;
    const next = !cloudEnabledRef.current;
    try {
      localStorage.setItem(CLOUD_SYNC_ENABLED_KEY, String(next));
    } catch {
      setNotice({ tone: "warning", text: "无法保存云同步设置。" });
      return;
    }
    cloudEnabledRef.current = next;
    sessionRestoreAllowed.current = next;
    setCloudSyncEnabled(next);
    if (!next) {
      setSession(null);
      setShowAccount(false);
      setPassword("");
      setNotice({ tone: "quiet", text: "" });
    }
  }

  const syncClient = useMemo(
    () =>
      cloudSyncEnabled && runtime
        ? new CloudSyncClient(runtime.articleRepository, serverUrl, {
          universalRepository: runtime.syncRepository,
          attachmentRepository: runtime.attachmentRepository,
        })
        : null,
    [cloudSyncEnabled, runtime, serverUrl],
  );

  const updatePendingCount = useCallback(async () => {
    if (!runtime || !cloudEnabledRef.current) return;
    const [status, conflicts, errors, recycle] = await Promise.all([
      runtime.syncRepository.getStatus(),
      runtime.syncRepository.listConflicts(),
      runtime.syncRepository.listErrors(),
      runtime.syncRepository.listRecycle(),
    ]);
    setPendingCount(status.pending + status.errors);
    setSyncCenter(status);
    setSyncConflicts(conflicts);
    setSyncErrors(errors);
    setSyncRecycle(recycle);
    return status;
  }, [runtime]);

  const privateClient = useMemo(() => cloudSyncEnabled && runtime && session ? new PrivateSyncClient(
    runtime.privateRepository, serverUrl, session.username, async () => session.accessToken, systemSecrets,
  ) : null, [cloudSyncEnabled, runtime, serverUrl, session]);
  const [privateStatus, setPrivateStatus] = useState("");
  const syncPrivate = useCallback(async () => {
    if (!privateClient || !runtime || sessionRef.current !== session || !cloudEnabledRef.current || workbenchEditing) return;
    try {
      await runCloudTask(() => privateClient.sync());
      if (!cloudEnabledRef.current || sessionRef.current !== session) return;
      const state = await runtime.privateRepository.status();
      setPrivateStatus(state.enabled ? state.conflicts ? "私人同步有冲突" : state.pending ? "私人记录待同步" : "私人数据已同步" : "私人同步未开启");
      setRevision(value => value + 1);
    } catch (error) { setPrivateStatus(error instanceof PrivateRequestError ? error.message : "私人同步失败，可重试；普通同步不受影响。"); }
  }, [privateClient, runCloudTask, runtime, session, workbenchEditing]);
  useEffect(() => {
    if (!cloudSyncEnabled || !privateClient) return;
    const resume = () => { if (!document.hidden) void syncPrivate(); };
    void syncPrivate();
    window.addEventListener("online", resume); window.addEventListener("focus", resume); document.addEventListener("visibilitychange", resume);
    return () => { window.removeEventListener("online", resume); window.removeEventListener("focus", resume); document.removeEventListener("visibilitychange", resume); };
  }, [cloudSyncEnabled, privateClient, syncPrivate, mutationRevision]);

  useEffect(() => {
    if (cloudSyncEnabled) void updatePendingCount();
  }, [cloudSyncEnabled, updatePendingCount]);

  const storeRefreshSession = useCallback(async (loginResult: LoginResult) => {
    if (!loginResult.refreshToken || !loginResult.refreshExpiresAt) return;
    await invoke("sync_refresh_session_store", {
      session: {
        serverUrl: serverUrl.replace(/\/+$/, ""),
        username: loginResult.username,
        refreshToken: loginResult.refreshToken,
        expiresAt: loginResult.refreshExpiresAt,
      } satisfies StoredRefreshSession,
    });
  }, [serverUrl]);

  useEffect(() => {
    if (!cloudSyncEnabled || !runtime || !session) {
      runtime?.attachmentRepository.setRemoteLoader(null);
      return;
    }
    runtime.attachmentRepository.setRemoteLoader(async (manifest, original) => {
      if (sessionRef.current !== session) return;
      await runCloudTask(() => runtime.attachmentRepository.downloadForSync(serverUrl, session.accessToken, manifest, original));
    });
    return () => runtime.attachmentRepository.setRemoteLoader(null);
  }, [cloudSyncEnabled, runCloudTask, runtime, serverUrl, session]);

  useEffect(() => {
    if (!syncClient || session || !sessionRestoreAllowed.current || !isTauri()) return;
    return startSyncSessionRestore(cloudSyncEnabled, (isCurrent) => {
      const canRestore = () => isCurrent() && sessionRestoreAllowed.current && cloudEnabledRef.current;
      void runCloudTask(async () => {
        try {
          const stored = await invoke<StoredRefreshSession | null>("sync_refresh_session_load");
          if (!canRestore() || !stored || stored.serverUrl.replace(/\/+$/, "") !== serverUrl.replace(/\/+$/, "")) return;
          const refreshed = await syncClient.refresh(stored.refreshToken);
          if (!canRestore()) return;
          await storeRefreshSession(refreshed);
          if (!canRestore()) return;
          setSession(refreshed);
          setUsername(refreshed.username);
        } catch (error) {
          if (canRestore() && error instanceof CloudSyncError && error.code === "unauthorized") {
            await invoke("sync_refresh_session_delete").catch(() => undefined);
          }
        }
      }).catch(() => undefined);
    });
  }, [cloudSyncEnabled, runCloudTask, serverUrl, session, setSession, storeRefreshSession, syncClient]);

  const syncNow = useCallback(
    async (showSuccess = true) => {
      if (!cloudEnabledRef.current || !syncClient || !runtime || !session || sessionRef.current !== session || syncInFlight.current) return;
      if (workbenchEditing) {
        if (showSuccess) {
          setNotice({ tone: "warning", text: "请先保存或退出当前编辑，再开始同步。" });
        }
        return;
      }
      syncInFlight.current = true;
      setSyncing(true);
      setNotice({ tone: "quiet", text: "正在安全同步…" });
      let activeSession = session;
      try {
        let refreshed = false;
        const refreshSession = async () => {
          const nextSession = await syncClient.refresh(activeSession.refreshToken!);
          if (sessionRef.current !== activeSession) return false;
          await storeRefreshSession(nextSession);
          if (sessionRef.current !== activeSession) return false;
          activeSession = nextSession;
          setSession(activeSession);
          refreshed = true;
          return true;
        };
        if (
          activeSession.refreshToken
          && new Date(activeSession.expiresAt).getTime() <= Date.now() + 60_000
        ) {
          if (!await refreshSession()) return;
        }
        let result: SyncResult;
        try {
          result = await syncClient.sync(activeSession.accessToken);
        } catch (error) {
          if (!(error instanceof CloudSyncError) || error.code !== "unauthorized" || refreshed || !activeSession.refreshToken) throw error;
          if (!await refreshSession()) return;
          result = await syncClient.sync(activeSession.accessToken);
        }
        if (sessionRef.current !== activeSession) return;
        const status = await updatePendingCount();
        setRevision((value) => value + 1);
        setNotice(syncMessage({ ...result, failed: Math.max(result.failed ?? 0, showSuccess ? status?.errors ?? 0 : 0) }, showSuccess));
      } catch (error) {
        if (sessionRef.current !== activeSession) return;
        if (error instanceof CloudSyncError && error.code === "unauthorized") {
          sessionRestoreAllowed.current = false;
          setSession(null);
          await invoke("sync_refresh_session_delete").catch(() => undefined);
          if (showSuccess) setShowAccount(true);
        }
        setNotice({
          tone: "warning",
          text: errorMessage(error, "同步没有完成，请稍后重试。"),
        });
        await updatePendingCount().catch(() => undefined);
      } finally {
        syncInFlight.current = false;
        setSyncing(false);
      }
    },
    [runtime, session, storeRefreshSession, syncClient, updatePendingCount, workbenchEditing],
  );

  useEffect(() => {
    if (!cloudSyncEnabled || !session || !mutationRevision || workbenchEditing) return;
    const timer = window.setTimeout(() => { void syncNow(false); }, 1200);
    return () => window.clearTimeout(timer);
  }, [cloudSyncEnabled, mutationRevision, session, syncNow, workbenchEditing]);

  useEffect(() => startDesktopSyncSchedule(cloudSyncEnabled && !!session, () => syncNow(false), window),
    [cloudSyncEnabled, session, syncNow]);

  async function login(event: React.FormEvent) {
    event.preventDefault();
    if (!cloudEnabledRef.current || !syncClient || !username.trim() || !password) return;
    if (syncInFlight.current || cloudTasksRef.current) return;
    if (workbenchEditing) {
      setNotice({ tone: "warning", text: "请先保存或退出当前编辑，再登录同步。" });
      setShowAccount(false);
      return;
    }
    sessionRestoreAllowed.current = false;
    syncInFlight.current = true;
    setSyncing(true);
    setNotice({ tone: "quiet", text: "正在登录同步账户…" });
    try {
      const result = await syncClient.login(username.trim(), password);
      await storeRefreshSession(result);
      localStorage.setItem("mind-garden.username", result.username);
      localStorage.setItem("mind-garden.server-url", serverUrl);
      setLastSyncAccount({ username: result.username, serverUrl });
      setSession(result);
      setPassword("");
      setShowAccount(false);
      setNotice({ tone: "quiet", text: "登录成功，正在完成首次同步…" });
      const syncResult = await syncClient.sync(result.accessToken);
      await updatePendingCount();
      setRevision((value) => value + 1);
      setNotice(syncMessage(syncResult, true));
    } catch (error) {
      setNotice({
        tone: "warning",
        text: error instanceof Error ? error.message : "登录失败",
      });
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  }

  async function createBackup() {
    if (!runtime || backingUp) return;
    setBackingUp(true);
    setNotice({ tone: "quiet", text: "正在整理本地备份…" });
    try {
      const target = await invoke<BackupPath>("create_backup_bundle");
      setNotice({
        tone: "success",
        text: `备份已保存到：${target.path}`,
      });
    } catch (error) {
      setNotice({
        tone: "warning",
        text: error instanceof Error ? error.message : "备份失败",
      });
    } finally {
      setBackingUp(false);
    }
  }

  async function logout() {
    if (!cloudEnabledRef.current || syncInFlight.current) return;
    await runCloudTask(async () => {
      sessionRestoreAllowed.current = false;
      const refreshToken = session?.refreshToken;
      setSession(null);
      setShowAccount(false);
      if (refreshToken) await syncClient?.logout(refreshToken).catch(() => undefined);
      await invoke("sync_refresh_session_delete").catch(() => undefined);
      setNotice({ tone: "quiet", text: "已退出同步，本地内容仍可正常使用。" });
    });
  }

  async function changePassword(currentPassword: string, newPassword: string) {
    if (!cloudEnabledRef.current || !session || !syncClient || syncInFlight.current) throw new Error("请等待当前同步完成后再修改密码。");
    syncInFlight.current = true;
    setSyncing(true);
    try {
      let activeSession = session;
      if (activeSession.refreshToken && new Date(activeSession.expiresAt).getTime() <= Date.now() + 60_000) {
        activeSession = await syncClient.refresh(activeSession.refreshToken);
        await storeRefreshSession(activeSession);
        setSession(activeSession);
      }
      await syncClient.changePassword(activeSession.accessToken, currentPassword, newPassword);
      sessionRestoreAllowed.current = false;
      setSession(null);
      setPassword("");
      await invoke("sync_refresh_session_delete").catch(() => undefined);
      setNotice({ tone: "success", text: "密码已修改，请使用新密码重新登录。其他设备也需要重新登录。" });
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  }

  async function resolveSyncConflict(id: string, strategy: "local" | "remote" | "copy") {
    if (!runtime) return;
    try {
      await runtime.syncRepository.resolveConflict(id, strategy);
      await updatePendingCount();
      setRevision((value) => value + 1);
      setNotice({ tone: "success", text: strategy === "local" ? "已保留本机版本，等待重新同步。" : strategy === "copy" ? "已复制本机版本为新记录。" : "已采用云端版本。" });
    } catch (error) {
      setNotice({ tone: "warning", text: error instanceof Error ? error.message : "冲突处理失败" });
    }
  }

  async function restoreSyncRecycle(item: SyncRecycleItem) {
    if (!runtime) return;
    try {
      await runtime.syncRepository.restoreRecycled(item.entityType, item.entityId);
      await updatePendingCount();
      setRevision((value) => value + 1);
      setNotice({ tone: "success", text: "记录已从同步回收站恢复。" });
    } catch (error) {
      setNotice({ tone: "warning", text: error instanceof Error ? error.message : "恢复失败" });
    }
  }

  async function restoreLatestBackup() {
    if (!runtime || backingUp) return;
    const latest = await invoke<BackupPath | null>("latest_backup_path").catch(() => null);
    if (!latest) {
      setNotice({ tone: "warning", text: "还没有可恢复的本地备份。" });
      return;
    }
    if (!await confirm({
      title: "恢复最近一次备份？",
      description: <><p>{latest.path}</p><p>当前资料库会先自动保存一个安全副本，随后应用将重启。</p></>,
      confirmLabel: "恢复并重启",
      tone: "warning",
    })) return;
    setBackingUp(true);
    setNotice({ tone: "quiet", text: "正在安全恢复本地备份…" });
    try {
      await invoke("restore_backup", { sourcePath: latest.path });
      await relaunch();
    } catch (error) {
      const message = error instanceof Error ? error.message : "恢复备份失败";
      setBackingUp(false);
      await confirm({
        title: "恢复没有完成",
        description: <><p>{message}</p><p>应用将立即重启并重新打开资料库。</p></>,
        confirmLabel: "立即重启",
        cancelLabel: "关闭提示",
        tone: "warning",
      });
      await relaunch().catch(() => {
        setNotice({ tone: "warning", text: `${message}；请手动重新启动应用。` });
      });
    }
  }

  function changeTheme(next: ThemeId) {
    setThemeId(next);
    saveDesktopTheme(next);
  }

  function changeFontPreset(next: FontPresetId) {
    setFontPresetId(next);
    saveDesktopFontPreset(next);
  }

  if (startupError) {
    return (
      <main className="desktop-startup">
        <span>资料库未能打开</span>
        <h1>本地数据没有被修改</h1>
        <p>{startupError}</p>
      </main>
    );
  }

  if (!runtime) {
    return (
      <main className="desktop-startup">
        <span>浅羽（Asaba）</span>
        <h1>正在打开你的书桌</h1>
        <p>内容只会先保存在这台设备上。</p>
      </main>
    );
  }

  return (
    <div className="desktop-app">
      {notice.text && notice.tone !== "quiet" && <div role="status" className="floating-system-alert system-alert visible"><i className={notice.tone} /><span>{notice.text}</span><Button variant="ghost" size="small" iconOnly aria-label="关闭提示" onClick={() => setNotice({ tone: "quiet", text: "" })}>×</Button></div>}

      <Suspense fallback={<main className="desktop-startup"><span>浅羽中枢</span><h1>正在整理桌面</h1></main>}>
      <DesktopThemeProvider themeId={themeId}>
        {legacyMode ? (
          <>
            <div className="asaba-v2-legacy-bar">
              <span>浅羽传统工作台</span>
              <Button size="small" variant="primary" onClick={() => setLegacyMode(false)}>
                返回浅羽极简中枢
              </Button>
            </div>
            <DesktopWorkbench
        repository={runtime.articleRepository}
        attachmentRepository={runtime.attachmentRepository}
        projectRepository={runtime.projectRepository}
        workRepository={runtime.workRepository}
        preferencesRepository={runtime.preferencesRepository}
        aiRepository={runtime.aiRepository}
        integrationRepository={runtime.integrationRepository}
        dashboardRepository={runtime.dashboardRepository}
        healthRepository={runtime.healthRepository}
        financeRepository={runtime.financeRepository}
        displayName={displayName}
        avatarDataUrl={avatarDataUrl}
        quickLinks={quickLinks}
        healthReminder={healthReminder}
        dataRevision={revision}
        themeId={themeId}
        fontPresetId={fontPresetId}
        backingUp={backingUp}
        onThemeChange={changeTheme}
        onFontPresetChange={changeFontPreset}
        onCreateBackup={() => void createBackup()}
        onRestoreBackup={() => void restoreLatestBackup()}
        onSaveDisplayName={async (name) => {
          await runtime.preferencesRepository.saveDisplayName(name);
          setDisplayName(normalizeDisplayName(name));
        }}
        onSaveAvatarDataUrl={async (dataUrl) => {
          await runtime.preferencesRepository.saveAvatarDataUrl(dataUrl);
          setAvatarDataUrl(dataUrl);
        }}
        onSaveQuickLinks={async (links) => {
          setQuickLinks(links);
          await runtime.preferencesRepository.saveQuickLinks(links);
        }}
        onSaveHealthReminder={async (preferences) => {
          if (preferences.enabled) await requestNotificationPermissionIfAvailable();
          const saved = await runtime.preferencesRepository.saveHealthReminder(preferences);
          setHealthReminder(saved);
          if (isTauri()) await emit("health-reminder-preferences-changed");
        }}
        onTestHealthReminder={async () => {
          await requestNotificationPermissionIfAvailable();
          await invoke("test_health_reminder");
        }}
        startupActiveFocusId={startupActiveFocusId}
        onEditingStateChange={setWorkbenchEditing}
        accountDock={
          <AccountDock
            cloudSyncEnabled={cloudSyncEnabled}
            session={session}
            pendingCount={pendingCount}
            syncing={syncing}
            onSync={() => void syncNow()}
            onAccount={() => setShowAccount(true)}
          />
        }
        onRepositoryChange={() => {
          void updatePendingCount();
          setMutationRevision((value) => value + 1);
        }}
        />
          </>
        ) : (
          <AsabaShell
            articleRepository={runtime.articleRepository}
            attachmentRepository={runtime.attachmentRepository}
            projectRepository={runtime.projectRepository}
            dashboardRepository={runtime.dashboardRepository}
            healthRepository={runtime.healthRepository}
            financeRepository={runtime.financeRepository}
            displayName={displayName}
            quickLinks={quickLinks}
            dataRevision={revision}
            backingUp={backingUp}
            screenDraft={screenDraft}
            onScreenDraftHandled={clearScreenDraft}
            companionConversation={companionConversation}
            onCompanionConversationHandled={handleCompanionConversation}
            dataSafetySettings={
              <AsabaDataSafetySettings enabled={cloudSyncEnabled} connected={!!session}
                busy={syncing || cloudTasks > 0} pendingCount={pendingCount} onToggle={toggleCloudSync}
                onAccount={() => setShowAccount(true)} onSync={() => void syncNow()}
                updateEntry={<Suspense fallback={null}><AppUpdater automaticCheck={false} /></Suspense>} />
            }
            onRepositoryChange={() => {
              void updatePendingCount();
              setMutationRevision((value) => value + 1);
            }}
            onSaveQuickLinks={async (links) => {
              await runtime.preferencesRepository.saveQuickLinks(links);
              setQuickLinks(links);
            }}
            onCreateBackup={() => void createBackup()}
            onRestoreBackup={() => void restoreLatestBackup()}
            onOpenLegacyWorkbench={() => setLegacyMode(true)}
          />
        )}
      </DesktopThemeProvider>
      </Suspense>

      {cloudSyncEnabled && showAccount && (
        <div className="account-backdrop" role="presentation">
          <section
            className="account-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-title"
          >
            <Button variant="secondary" size="small" iconOnly type="button"
              className="account-close"
              onClick={() => setShowAccount(false)}
              aria-label="关闭账户设置"
            >
              ×
            </Button>
            <header className="account-dialog-heading">
              <span>个人同步</span>
              <h2 id="account-title">
                {session ? "账户设置" : "登录与账户"}
              </h2>
              <p>
                不登录也可以继续写。登录只会把本地变更推送到你的服务器，并拉取其他设备的内容。
              </p>
            </header>
            {session ? (
              <div className="account-current">
                <div className="account-profile">
                  <i aria-hidden="true">{session.username.trim().slice(0, 1).toUpperCase()}</i>
                  <div>
                    <strong>{session.username}</strong>
                    <small>已连接 · 登录有效至 {formatTime(session.expiresAt)}</small>
                    <small title={serverUrl}>{serverUrl}</small>
                  </div>
                </div>
                <Suspense fallback={<p>正在打开账户设置…</p>}><AccountPasswordForm disabled={syncing} onChangePassword={changePassword} /></Suspense>
                <Button className="account-logout" variant="secondary" type="button"
                  disabled={syncing}
                  onClick={() => void logout()}
                >
                  退出同步账户
                </Button>
                <details className="sync-center" open={Boolean(syncCenter.conflicts || syncCenter.errors)}>
                  <summary><strong>同步中心</strong><span>{syncCenter.pending} 待同步 · {syncCenter.conflicts} 冲突 · {syncCenter.errors} 错误 · {syncCenter.recycled} 回收站</span></summary>
                  <div className="sync-center-body">
                    <p>后台失败不会中断本地编辑；附件会先同步展示版，需要原图时再按需读取。</p>
                    {syncConflicts.map((item) => (
                      <article key={item.id} className="sync-center-item">
                        <div><strong>{syncEntityLabel(item.localPayload, item.entityId)}</strong><small>{item.entityType} · 本机与云端都修改过</small></div>
                        <div><Button variant="secondary" type="button" onClick={() => void resolveSyncConflict(item.id, "remote")}>用云端</Button><Button variant="secondary" type="button" onClick={() => void resolveSyncConflict(item.id, "local")}>用本机</Button><Button variant="secondary" type="button" onClick={() => void resolveSyncConflict(item.id, "copy")}>复制本机</Button></div>
                      </article>
                    ))}
                    {syncErrors.map((item) => (
                      <article key={`${item.entityType}:${item.entityId}`} className="sync-center-item error">
                        <div className="sync-center-copy">
                          <strong>{syncErrorTitle(item)}</strong>
                          <small>{syncErrorSummary(item)}</small>
                          <details className="sync-error-detail">
                            <summary>查看技术详情</summary>
                            <code>{item.error}</code>
                          </details>
                        </div>
                        <Button variant="secondary" type="button" disabled={syncing} onClick={async () => { await runtime?.syncRepository.retryError(item.entityType, item.entityId); await updatePendingCount(); await syncNow(); }}>重试</Button>
                      </article>
                    ))}
                    {syncRecycle.slice(0, 20).map((item) => (
                      <article key={`${item.entityType}:${item.entityId}`} className="sync-center-item recycled">
                        <div><strong>{syncEntityLabel(item.payload, item.entityId)}</strong><small>保留至 {formatTime(item.purgeAfter)}</small></div>
                        <Button variant="secondary" type="button" onClick={() => void restoreSyncRecycle(item)}>恢复</Button>
                      </article>
                    ))}
                    {!syncCenter.pending && !syncCenter.conflicts && !syncCenter.errors && !syncCenter.recycled && <p>当前没有待处理项目。</p>}
                  </div>
                </details>
              </div>
            ) : (
              <form onSubmit={login}>
                <p>手机和电脑使用同一服务器、同一账户，即可同步原账户中的记录。</p>
                <details className="account-recovery">
                  <summary>忘记账户或密码？</summary>
                  {lastSyncAccount ? <p>本机上次成功登录的账户：<strong>{lastSyncAccount.username}</strong><br />服务器：<span>{lastSyncAccount.serverUrl}</span></p> : <p>本机没有保存成功登录的账户信息。首次部署的默认账户为 owner；如果曾修改部署配置，请由服务器管理员确认原用户名。</p>}
                  <p>密码不会保存在本机，服务器只保存密码校验值，无法显示原密码。忘记密码时，需要服务器管理员先备份，再为原账户重置密码；原账户和已有记录会保留。</p>
                  <p>登录后，在“账户设置 → 修改密码”中更改密码，需要输入当前密码。</p>
                  <p>私人数据同步还需要原恢复码，可在已配对的设备上查看。恢复码与登录密码分别保存，重置密码不会恢复加密密钥。</p>
                </details>
                <label>
                  <span>账户</span>
                  <input
                    autoFocus
                    autoComplete="username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </label>
                <label>
                  <span>密码</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </label>
                <details>
                  <summary>服务器地址</summary>
                  <input
                    type="url"
                    value={serverUrl}
                    onChange={(event) => setServerUrl(event.target.value)}
                  />
                </details>
                <Button variant="primary"
                  className="account-submit"
                  disabled={syncing || cloudTasks > 0 || !password}
                  type="submit"
                >
                  {syncing ? "正在连接…" : "登录并同步"}
                </Button>
              </form>
            )}
            {session && <details className="account-private"><summary>私人数据同步</summary><Suspense fallback={<p>正在打开私人同步设置…</p>}><PrivateSyncPanel repository={runtime.privateRepository} server={serverUrl} username={session.username} onSync={syncPrivate} token={async () => sessionRef.current?.accessToken ?? ""} /></Suspense>{privateStatus && <p role="status">{privateStatus}</p>}</details>}
          </section>
        </div>
      )}
    </div>
  );
}

function syncMessage(
  result: SyncResult,
  showSuccess: boolean,
): SyncNotice {
  if (result.failed) return { tone: "warning", text: `已同步可处理的记录，${result.failed} 项未完成。请在“账户设置 → 同步中心”查看原因并重试。` };
  if (result.deferredDownloads) return { tone: "warning", text: `记录已同步，${result.deferredDownloads} 个附件暂未下载。网络恢复后打开对应笔记会重试。` };
  if (result.limited) {
    return {
      tone: "warning",
      text: "服务器暂不支持完整工作台同步，已回退到 v2；附件与其他工作台数据仍安全保留在本机。",
    };
  }
  if (result.conflicts) {
    return {
      tone: "warning",
      text: `同步完成，并保留了 ${result.conflicts} 条冲突副本。`,
    };
  }
  if (!showSuccess) return { tone: "quiet", text: "" };
  if (!result.uploaded && !result.downloaded) {
    return { tone: "success", text: "同步完成，当前已经是最新状态。" };
  }
  return {
    tone: "success",
    text: `同步完成：上传 ${result.uploaded} 条，接收 ${result.downloaded} 条${result.attachmentUploads || result.attachmentDownloads ? `，附件上传 ${result.attachmentUploads ?? 0} 个、下载 ${result.attachmentDownloads ?? 0} 个` : ""}。`,
  };
}

function syncEntityLabel(payload: Record<string, unknown>, fallback: string) {
  for (const key of ["title", "label", "primary_outcome", "value"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
  }
  return fallback;
}

function syncErrorTitle(item: SyncItemError) {
  const labels: Partial<Record<SyncItemError["entityType"], string>> = {
    article: "笔记",
    attachment: "图片附件",
    project: "项目",
    milestone: "阶段",
    task: "行动",
    calendar_event: "日程",
    preference: "工作台设置",
  };
  const label = labels[item.entityType] ?? "同步记录";
  return `${label} · ${item.entityId.slice(-8)}`;
}

function syncErrorSummary(item: SyncItemError) {
  if (item.entityType === "attachment" && /云端附件|附件上传|sending request for url/i.test(item.error)) {
    return "图片未能连接同步服务器。请检查网络或系统代理后重试。";
  }
  return item.error;
}

function AccountDock({
  cloudSyncEnabled,
  session,
  pendingCount,
  syncing,
  onSync,
  onAccount,
}: {
  cloudSyncEnabled: boolean;
  session: LoginResult | null;
  pendingCount: number;
  syncing: boolean;
  onSync: () => void;
  onAccount: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    /**
     * 更新弹窗（.update-backdrop）通过 portal 渲染在 document.body 下，不在菜单节点内。
     * 若弹窗打开期间关闭菜单，AppUpdater 会随菜单一起被卸载，导致弹窗立即消失、
     * 无法点击"下载并安装"（pointerdown 先于 click 卸载按钮），因此此时忽略外部点击。
     */
    function closeOutside(event: PointerEvent) {
      if (document.querySelector(".update-backdrop")) return;
      if (!dockRef.current?.contains(event.target as Node)) setOpen(false);
    }
    /** Escape 关闭菜单；更新弹窗打开期间同样忽略，避免弹窗被一并卸载。 */
    function closeOnEscape(event: KeyboardEvent) {
      if (document.querySelector(".update-backdrop")) return;
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="sidebar-account-dock" ref={dockRef}>
      <button className="account-dock-trigger" onClick={() => setOpen((value) => !value)} title="账户与更新">
        <i><WorkbenchIcon name="account" /></i><span><strong>{session?.username || "本地工作台"}</strong><small>{session ? pendingCount ? `${pendingCount} 条待同步` : "已连接同步" : "账户与更新"}</small></span><b>{open ? "×" : "⌃"}</b>
      </button>
      {open && <section className="account-dock-menu">
        <header><span>账户与更新</span><strong>{session ? session.username : "仅保存在本机"}</strong></header>
        <nav>
          {session && <button disabled={syncing} onClick={onSync}><i>↻</i><span><strong>{syncing ? "正在同步" : "立即同步"}</strong><small>{pendingCount ? `${pendingCount} 条本地变更` : "当前没有待同步变更"}</small></span></button>}
          {cloudSyncEnabled && <button onClick={() => { setOpen(false); onAccount(); }}><i>◉</i><span><strong>{session ? "账户设置" : "登录与账户"}</strong><small>{session ? "修改密码与管理同步服务器" : "登录、找回账户与修改密码"}</small></span></button>}
          <div className="account-update-entry"><Suspense fallback={<span>正在加载更新入口…</span>}><AppUpdater /></Suspense></div>
        </nav>
      </section>}
    </div>
  );
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
