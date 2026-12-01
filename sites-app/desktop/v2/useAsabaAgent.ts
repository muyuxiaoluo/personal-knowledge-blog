import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import type { AgentSessionSummary, AsabaActionEdits, AsabaReasoningEffort } from "../../app/asaba-agent-types";
import { supportsAsabaDeepThinking, type AsabaProviderSettings } from "../../app/asaba-provider-settings";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import { asabaAgentApi } from "../asabaAgentApi";
import { DEFAULT_ASABA_REASONING_EFFORT } from "./asabaReasoningEffort";
import { applySessionCard, applySessionDelta, emptySessionFeed, mergeSessionHistory, projectSessionId, routeAgentEvent } from "./asabaSessionFeed";
import { shouldSuggestSessionHandoff } from "./asabaSessionHandoff";
import { emptyMountedFolders } from "./asabaFolderMounts";

export type AgentMood = "idle" | "thinking" | "searching" | "dispatching" | "ready" | "error";
type ToolActivityItem = { tool: string; label: string; done: boolean };
type WorkerTickerState = { jobId: string; summary: string; state: "running" | "review" | "completed" | "failed" };
type SessionProject = { id: string; title?: string };

const SESSION_KEY = "asaba.agent.session.v1";
const freshSessionId = () => `asaba-${crypto.randomUUID()}`;
const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err);

function storeSessionId(id: string) {
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    // The current window can still use the session when storage is restricted.
  }
}

function loadSessionId() {
  try {
    const saved = localStorage.getItem(SESSION_KEY);
    if (saved?.trim()) return saved;
  } catch {
    // A window without local storage can still start a conversation.
  }
  const id = freshSessionId();
  storeSessionId(id);
  return id;
}

export type AgentRepositories = {
  projects: Pick<SqliteProjectRepository, "get" | "list" | "saveWorkspace" | "saveTask" | "updateWorkspaceCheckpoint" | "applyProjectUpdateProposal">;
  articles: Pick<SqliteArticleRepository, "save">;
};

export function useAsabaAgent(options: {
  repositories?: AgentRepositories;
  provider?: AsabaProviderSettings;
  onDataCommitted?: () => void;
  onNotice?: (message: string) => void;
} = {}) {
  const [feed, setFeed] = useState(() => emptySessionFeed(loadSessionId()));
  const { sessionId, runs, handoffBrief, sourceSessionId } = feed;
  const [handingOff, setHandingOff] = useState(false);
  const handoffRef = useRef<string | null>(null);
  const [dismissedHandoffs, setDismissedHandoffs] = useState(() => new Map<string, number>());
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [sessionsReady, setSessionsReady] = useState(false);
  const [sessionsError, setSessionsError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(true);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [mood, setMood] = useState<AgentMood>("idle");
  const [statusText, setStatusText] = useState("");
  const [toolActivities, setToolActivities] = useState<ToolActivityItem[]>([]);
  const [workerTicker, setWorkerTicker] = useState<WorkerTickerState | null>(null);
  const [confirmingIds, setConfirmingIds] = useState<ReadonlySet<string>>(() => new Set());
  const confirmingRef = useRef(new Set<string>());
  const [error, setError] = useState("");
  const [reasoningEfforts, setReasoningEfforts] = useState(() => new Map<string, AsabaReasoningEffort>());
  const canThinkDeeply = Boolean(options.provider && supportsAsabaDeepThinking(options.provider));
  const [workspaces, setWorkspaces] = useState(() => new Map<string, string[]>());
  const workspaceRef = useRef(workspaces);
  const workspaceRevisions = useRef(new Map<string, number>());
  const rememberWorkspace = useCallback((id: string, paths: string[]) => {
    const next = new Map(workspaceRef.current).set(id, paths);
    workspaceRef.current = next;
    setWorkspaces(next);
  }, []);
  const setWorkspaceFolder = useCallback(async (path: string | null, target = sessionRef.current) => {
    const revision = (workspaceRevisions.current.get(target) ?? 0) + 1;
    workspaceRevisions.current.set(target, revision);
    const folder = await asabaAgentApi.setWorkspaceFolder(target, path);
    if (workspaceRevisions.current.get(target) === revision) rememberWorkspace(target, folder ? [folder] : []);
    return folder;
  }, [rememberWorkspace]);
  const setWorkspaceFolders = useCallback(async (paths: string[], target = sessionRef.current) => {
    const revision = (workspaceRevisions.current.get(target) ?? 0) + 1;
    workspaceRevisions.current.set(target, revision);
    const folders = await asabaAgentApi.setWorkspaceFolders(target, paths);
    if (workspaceRevisions.current.get(target) === revision) rememberWorkspace(target, folders);
    return folders;
  }, [rememberWorkspace]);

  const sessionRef = useRef(sessionId);
  const activeRunRef = useRef<string | null>(null);
  const historyRequest = useRef(0);
  const sessionRequest = useRef(0);
  const sessionsRef = useRef(sessions);
  const pendingRef = useRef(pending);
  const projectsRef = useRef(new Map<string, SessionProject>());
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const rememberActiveRun = useCallback((runId: string | null) => {
    activeRunRef.current = runId;
    setActiveRunId(runId);
  }, []);

  const refreshSessions = useCallback(async (reportFailure = true) => {
    const request = ++sessionRequest.current;
    try {
      const items = await asabaAgentApi.listSessions();
      if (request !== sessionRequest.current) return sessionsRef.current;
      sessionsRef.current = items;
      setSessions(items);
      setSessionsReady(true);
      setSessionsError("");
    } catch (err) {
      if (reportFailure && request === sessionRequest.current) setSessionsError(errorMessage(err));
    }
    return sessionsRef.current;
  }, []);

  const reloadHistory = useCallback(async (target = sessionRef.current) => {
    if (target !== sessionRef.current) return;
    const request = ++historyRequest.current;
    const workspaceRevision = workspaceRevisions.current.get(target);
    const current = () => request === historyRequest.current && target === sessionRef.current;
    try {
      const view = await asabaAgentApi.history(target);
      if (!current() || view.sessionId !== target) return;
      setFeed((previous) => mergeSessionHistory(previous, view));
      if (workspaceRevisions.current.get(target) === workspaceRevision) {
        rememberWorkspace(target, view.workspaceFolders ?? (view.workspaceFolder ? [view.workspaceFolder] : []));
      }
      const running = view.runs.findLast((run) => run.status === "running");
      rememberActiveRun(running?.runId ?? null);
      if (running) {
        setMood((old) => old === "idle" ? "thinking" : old);
      } else {
        setMood((old) => old === "thinking" || old === "searching" ? "idle" : old);
      }
    } catch (err) {
      if (current()) setError(errorMessage(err));
    } finally {
      if (current()) setHistoryLoading(false);
    }
  }, [rememberActiveRun, rememberWorkspace]);

  const selectSession = useCallback((id: string, persist = true) => {
    if (id === sessionRef.current) return;
    sessionRef.current = id;
    if (persist) storeSessionId(id);
    setFeed(emptySessionFeed(id));
    setHistoryLoading(true);
    rememberActiveRun(null);
    setToolActivities([]);
    setMood("idle");
    setStatusText("");
    setWorkerTicker(null);
    setError("");
    void reloadHistory(id);
  }, [reloadHistory, rememberActiveRun]);

  const newSession = useCallback(() => {
    const id = freshSessionId();
    selectSession(id);
    return id;
  }, [selectSession]);
  const openProjectSession = useCallback((project: SessionProject) => {
    const id = projectSessionId(project.id);
    projectsRef.current.set(id, project);
    selectSession(id);
    return id;
  }, [selectSession]);

  useEffect(() => {
    const syncStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_KEY || !event.newValue) return;
      selectSession(event.newValue, false);
      void refreshSessions();
    };
    window.addEventListener("storage", syncStorage);
    return () => window.removeEventListener("storage", syncStorage);
  }, [refreshSessions, selectSession]);

  useEffect(() => {
    let listening = true;
    const stopPromise = asabaAgentApi.listen((event) => {
      if (!listening) return;
      if (event.kind === "session_title_updated") {
        void refreshSessions(false);
        return;
      }
      const route = routeAgentEvent(event, sessionRef.current);
      if (route !== "current") {
        if (route === "refresh") void refreshSessions(false);
        return;
      }

      switch (event.kind) {
        case "workspace_changed":
          void reloadHistory(event.sessionId);
          break;
        case "worker_progress":
          setWorkerTicker({ jobId: event.jobId, summary: event.summary, state: event.state });
          if (!activeRunRef.current) {
            setMood(event.state === "running" ? "dispatching" : event.state === "failed" ? "error" : "ready");
            setStatusText(event.summary || (event.state === "running" ? "Codex 正在后台执行" : "后台任务已更新"));
          }
          break;
        case "state":
          if (event.mood === "ready" && activeRunRef.current && activeRunRef.current !== event.runId) break;
          if (event.mood === "thinking" && activeRunRef.current !== event.runId) {
            rememberActiveRun(event.runId);
            setToolActivities([]);
            // The other window can start a run before this window has its transcript.
            void reloadHistory(event.sessionId);
            if (!pendingRef.current.has(event.sessionId)) void refreshSessions(false);
          }
          setMood(event.mood);
          setStatusText(event.statusText);
          break;
        case "tool_activity":
          setToolActivities((current) => {
            if (!event.done) return [...current, { tool: event.tool, label: event.label, done: false }];
            const index = current.findIndex((item) => item.tool === event.tool && !item.done);
            return current.map((item, i) => i === index ? { ...item, done: true } : item);
          });
          break;
        case "delta":
          setFeed((current) => applySessionDelta(current, event));
          break;
        case "action_card":
          setFeed((current) => applySessionCard(current, event));
          void reloadHistory(event.sessionId);
          break;
        case "done":
        case "error":
          if (!activeRunRef.current || activeRunRef.current === event.runId) {
            rememberActiveRun(null);
            if (event.kind === "error") {
              setMood("error");
              setStatusText("处理中断");
              setError(event.message);
            }
          }
          void reloadHistory(event.sessionId);
          void refreshSessions();
          break;
      }
    });
    void stopPromise.then(() => {
      if (listening) void reloadHistory();
    }).catch(() => {
      if (listening) void reloadHistory();
    });
    void refreshSessions();
    return () => {
      listening = false;
      historyRequest.current += 1;
      sessionRequest.current += 1;
      void stopPromise.then((stop) => stop()).catch(() => undefined);
    };
  }, [refreshSessions, reloadHistory, rememberActiveRun]);

  const isSessionBusy = useCallback((id: string) => (
    handoffRef.current === id || pendingRef.current.has(id) || (id === sessionRef.current && Boolean(activeRunRef.current))
      || Boolean(sessionsRef.current.find((session) => session.sessionId === id)?.running)
  ), []);

  const sendRun = useCallback(async (rawInput: string, attachments: readonly string[] = [], target = sessionRef.current) => {
    const input = rawInput.trim();
    if (!input || handoffRef.current || target !== sessionRef.current || pendingRef.current.has(target) || activeRunRef.current) return null;
    function markPending(value: boolean) {
      const next = new Set(pendingRef.current);
      if (value) next.add(target);
      else next.delete(target);
      pendingRef.current = next;
      setPending(next);
    }
    markPending(true);
    setError("");
    setToolActivities([]);
    setMood("thinking");
    setStatusText("正在理解请求");
    const project = projectsRef.current.get(target);
    const folders = workspaceRef.current.get(target) ?? emptyMountedFolders;
    try {
      const runId = await asabaAgentApi.send(target, input, attachments, {
        ...(project && { projectId: project.id, projectTitle: project.title }),
        workspaceFolder: folders[0] ?? null,
        ...(folders.length > 1 && { workspaceFolders: folders }),
        ...(canThinkDeeply && { reasoningEffort: reasoningEfforts.get(target) ?? DEFAULT_ASABA_REASONING_EFFORT }),
      });
      void refreshSessions();
      await reloadHistory(target);
      return runId;
    } catch (err) {
      if (target === sessionRef.current) {
        void reloadHistory(target);
        setMood("error");
        setStatusText("发送失败");
        setError(errorMessage(err));
      }
      return null;
    } finally {
      markPending(false);
    }
  }, [canThinkDeeply, reasoningEfforts, refreshSessions, reloadHistory]);

  const send = useCallback(async (input: string, attachments?: readonly string[], sessionId?: string) =>
    Boolean(await sendRun(input, attachments, sessionId)), [sendRun]);

  const setReasoningEffort = useCallback((effort: AsabaReasoningEffort) => {
    const target = sessionRef.current;
    setReasoningEfforts((current) => new Map(current).set(target, effort));
  }, []);

  const handoffSession = useCallback(async (sourceId = sessionRef.current) => {
    if (handoffRef.current || isSessionBusy(sourceId)) return false;
    handoffRef.current = sourceId;
    setHandingOff(true);
    if (sourceId === sessionRef.current) setError("");
    try {
      const result = await asabaAgentApi.handoffSession(sourceId);
      if (result.projectId) projectsRef.current.set(result.sessionId, { id: result.projectId, title: result.projectTitle });
      rememberWorkspace(result.sessionId, result.workspaceFolders ?? (result.workspaceFolder ? [result.workspaceFolder] : []));
      setReasoningEfforts((current) => new Map(current).set(result.sessionId,
        current.get(sourceId) ?? DEFAULT_ASABA_REASONING_EFFORT));
      void refreshSessions();
      const opened = sourceId === sessionRef.current;
      if (opened) selectSession(result.sessionId);
      optionsRef.current.onNotice?.(opened ? "已整理精华并开启新对话，原对话保留在左侧历史中。"
        : "已整理精华，可在左侧历史中打开续聊。");
      return opened;
    } catch (err) {
      if (sourceId === sessionRef.current) setError(errorMessage(err));
      else optionsRef.current.onNotice?.(errorMessage(err));
      return false;
    } finally {
      handoffRef.current = null;
      setHandingOff(false);
    }
  }, [isSessionBusy, refreshSessions, rememberWorkspace, selectSession]);

  const handoffSuggestion = shouldSuggestSessionHandoff(runs, dismissedHandoffs.get(sessionId));
  function dismissHandoffSuggestion(runId: string) {
    if (handoffSuggestion?.runId !== runId) return;
    setDismissedHandoffs((current) => new Map(current).set(sessionId, handoffSuggestion.tokens));
  }

  const cancel = useCallback(async () => {
    const runId = activeRunRef.current;
    if (!runId) return;
    const target = sessionRef.current;
    try {
      await asabaAgentApi.cancel(runId);
    } catch (err) {
      if (target === sessionRef.current) setError(errorMessage(err));
    }
  }, []);

  const renameSession = useCallback(async (id: string, title: string) => {
    await asabaAgentApi.renameSession(id, title);
    await refreshSessions();
  }, [refreshSessions]);

  const deleteSession = useCallback(async (id: string) => {
    await asabaAgentApi.deleteSession(id);
    setReasoningEfforts((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    projectsRef.current.delete(id);
    workspaceRef.current.delete(id);
    setWorkspaces(new Map(workspaceRef.current));
    const remaining = sessionsRef.current.filter((item) => item.sessionId !== id);
    sessionsRef.current = remaining;
    setSessions(remaining);
    const items = await refreshSessions();
    if (sessionRef.current === id) {
      selectSession(items.find((item) => item.sessionId !== id)?.sessionId ?? freshSessionId());
    }
  }, [refreshSessions, selectSession]);

  const confirmCard = useCallback(async (actionId: string, editedPayload?: AsabaActionEdits, handoff = false) => {
    if (confirmingRef.current.has(actionId)) return;
    const target = sessionRef.current;
    setError("");
    confirmingRef.current.add(actionId);
    setConfirmingIds(new Set(confirmingRef.current));
    try {
      const repos = optionsRef.current.repositories;
      const reportMcpResult = (ok: boolean, summary: string) => {
        optionsRef.current.onNotice?.(ok ? "外部工具已执行。" : `外部工具执行失败：${summary}`);
      };
      if (repos) {
        const result = await asabaAgentApi.confirmAndApply(repos, actionId, editedPayload);
        if (result.kind === "already_committed") {
          optionsRef.current.onDataCommitted?.();
          optionsRef.current.onNotice?.(
            ("warning" in result && result.warning) || (result.persistedRef.type === "note" ? "已保存到你的笔记库。" : "已落入「项目与行动」。"),
          );
        } else if (result.kind === "profile_updated") {
          optionsRef.current.onNotice?.("个人档案已更新，浅羽下次对话会自动参考。");
        } else if (result.kind === "mcp_executed") {
          reportMcpResult(result.ok, result.summary);
        } else if (result.kind === "worker_dispatched") {
          if (target === sessionRef.current) {
            setWorkerTicker({ jobId: result.jobId, summary: "已派给 Codex 在后台副本执行…", state: "running" });
          }
          optionsRef.current.onNotice?.("已派给 Codex 后台执行，完成后浅羽会提醒你。");
        }
      } else if (handoff) {
        // The main window serializes confirmation and writing, so it must also freeze the card.
        await invoke("show_main_window");
        await emitTo("main", "asaba-v2-commit-action", { actionId, editedPayload });
        optionsRef.current.onNotice?.("已转交主台完成写入。");
      } else {
        const result = await asabaAgentApi.confirmAction(actionId, editedPayload);
        if (result.kind === "worker_dispatched") {
          if (target === sessionRef.current) {
            setWorkerTicker({ jobId: result.jobId, summary: "已派给 Codex 在后台执行…", state: "running" });
          }
          optionsRef.current.onNotice?.("已派给 Codex 后台执行。");
        } else if (result.kind === "profile_updated") {
          optionsRef.current.onNotice?.("个人档案已更新，浅羽下次对话会自动参考。");
        } else if (result.kind === "mcp_executed") {
          reportMcpResult(result.ok, result.summary);
        } else if (result.kind === "repository_write") {
          await invoke("show_main_window");
          await emitTo("main", "asaba-v2-commit-action", { actionId });
          optionsRef.current.onNotice?.("已转交主台完成写入。");
        }
      }
      await reloadHistory(target);
    } catch (err) {
      const message = errorMessage(err);
      if (target === sessionRef.current) setError(message);
      optionsRef.current.onNotice?.(message);
    } finally {
      confirmingRef.current.delete(actionId);
      setConfirmingIds(new Set(confirmingRef.current));
    }
  }, [reloadHistory]);

  return {
    sessionId, sessions, sessionsReady, sessionsError, historyLoading,
    workspaceFolder: workspaces.get(sessionId)?.[0] ?? null, workspaceFolders: workspaces.get(sessionId) ?? emptyMountedFolders, setWorkspaceFolder, setWorkspaceFolders,
    activeProjectTitle: projectsRef.current.get(sessionId)?.title,
    runs, activeRunId, busy: Boolean(activeRunId || pending.has(sessionId)
      || (historyLoading && sessions.some((session) => session.sessionId === sessionId && session.running))),
    handoffBrief, sourceSessionId, handingOff, handoffSession, handoffSuggestion, dismissHandoffSuggestion,
    mood, statusText, toolActivities, workerTicker, confirmingIds, error, setError,
    canThinkDeeply, reasoningEffort: reasoningEfforts.get(sessionId) ?? DEFAULT_ASABA_REASONING_EFFORT, setReasoningEffort,
    send, sendRun, cancel, newSession, selectSession, openProjectSession, isSessionBusy, renameSession,
    deleteSession, refreshSessions, confirmCard, reloadHistory,
  };
}
