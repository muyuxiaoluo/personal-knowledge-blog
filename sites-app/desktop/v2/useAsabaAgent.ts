import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import type {
  AgentSessionView,
  AsabaActionCard,
  AsabaActionEdits,
  AsabaAgentEvent,
} from "../../app/asaba-agent-types";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import type { SqliteProjectRepository } from "../../app/data/sqlite-project-repository";
import { asabaAgentApi } from "../asabaAgentApi";

export type AgentRunItem = AgentSessionView["runs"][number];
export type AgentMood = "idle" | "thinking" | "searching" | "dispatching" | "ready" | "error";

export type ToolActivityItem = {
  tool: string;
  label: string;
  done: boolean;
};

export type WorkerTickerState = {
  jobId: string;
  summary: string;
  state: "running" | "review" | "completed" | "failed";
};

const SESSION_KEY = "asaba.agent.session.v1";

function loadSessionId() {
  try {
    const saved = localStorage.getItem(SESSION_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  const fresh = `asaba-${crypto.randomUUID()}`;
  try {
    localStorage.setItem(SESSION_KEY, fresh);
  } catch {
    // Ignore storage failures.
  }
  return fresh;
}

function storeSessionId(id: string) {
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    // Ignore storage failures.
  }
}

function cardKey(card: AsabaActionCard) {
  return card.type === "worker_result" ? `result:${card.jobId}` : `card:${card.id}`;
}

function upsertCard(cards: AsabaActionCard[], incoming: AsabaActionCard): AsabaActionCard[] {
  const key = cardKey(incoming);
  const index = cards.findIndex((item) => cardKey(item) === key);
  if (index === -1) return [...cards, incoming];
  return cards.map((item, idx) => (idx === index ? incoming : item));
}

export type AgentRepositories = {
  projects: Pick<SqliteProjectRepository, "get" | "list" | "saveWorkspace" | "saveTask">;
  articles: Pick<SqliteArticleRepository, "save">;
};

export function useAsabaAgent(options: {
  repositories?: AgentRepositories;
  onDataCommitted?: () => void;
  onNotice?: (message: string) => void;
} = {}) {
  const [sessionId, setSessionId] = useState<string>(loadSessionId);
  const [runs, setRuns] = useState<AgentRunItem[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [mood, setMood] = useState<AgentMood>("idle");
  const [statusText, setStatusText] = useState("");
  const [toolActivities, setToolActivities] = useState<ToolActivityItem[]>([]);
  const [workerTicker, setWorkerTicker] = useState<WorkerTickerState | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const activeRunRef = useRef(activeRunId);
  activeRunRef.current = activeRunId;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const reloadHistory = useCallback(async (targetSessionId = sessionRef.current) => {
    try {
      const view = await asabaAgentApi.history(targetSessionId);
      setRuns(view.runs);
      const running = [...view.runs].reverse().find((run) => run.status === "running") ?? null;
      setActiveRunId(running?.runId ?? null);
      if (!running) {
        setMood((current) => (current === "thinking" || current === "searching" || current === "dispatching" ? "idle" : current));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void reloadHistory(sessionId);
  }, [reloadHistory, sessionId]);

  useEffect(() => {
    const syncStorage = (event: StorageEvent) => {
      if (event.key === SESSION_KEY && event.newValue && event.newValue !== sessionRef.current) {
        setSessionId(event.newValue);
      }
    };
    window.addEventListener("storage", syncStorage);
    return () => window.removeEventListener("storage", syncStorage);
  }, []);

  useEffect(() => {
    const stopPromise = asabaAgentApi.listen((event: AsabaAgentEvent) => {
      if (event.kind === "worker_progress") {
        setWorkerTicker({
          jobId: event.jobId,
          summary: event.summary,
          state: event.state,
        });
        if (event.state === "running") {
          setMood("dispatching");
          setStatusText(event.summary || "Codex 正在后台执行");
        } else {
          setMood(event.state === "failed" ? "error" : "ready");
          setStatusText(event.summary || "后台任务已更新");
          void reloadHistory();
        }
        return;
      }

      if (event.kind === "state") {
        setMood(event.mood);
        setStatusText(event.statusText);
        return;
      }

      if (event.kind === "tool_activity") {
        setToolActivities((current) => {
          const idx = current.findIndex((item) => item.tool === event.tool && !item.done);
          if (event.done && idx !== -1) {
            return current.map((item, index) => (index === idx ? { ...item, done: true } : item));
          }
          if (!event.done) {
            return [...current, { tool: event.tool, label: event.label, done: false }];
          }
          return current;
        });
        return;
      }

      if (event.kind === "delta") {
        setRuns((current) => {
          const exists = current.some((run) => run.runId === event.runId);
          if (!exists) return current;
          return current.map((run) =>
            run.runId === event.runId
              ? { ...run, assistantText: run.assistantText + event.text, updatedAt: new Date().toISOString() }
              : run,
          );
        });
        return;
      }

      if (event.kind === "action_card") {
        setRuns((current) => {
          const exists = current.some((run) => run.runId === event.runId);
          if (!exists) {
            void reloadHistory();
            return current;
          }
          return current.map((run) =>
            run.runId === event.runId
              ? { ...run, cards: upsertCard(run.cards, event.card), updatedAt: new Date().toISOString() }
              : run,
          );
        });
        return;
      }

      if (event.kind === "done") {
        if (activeRunRef.current === event.runId) {
          setActiveRunId(null);
        }
        void reloadHistory();
        return;
      }

      if (event.kind === "error") {
        if (activeRunRef.current === event.runId) {
          setActiveRunId(null);
        }
        setMood("error");
        setStatusText("处理中断");
        setError(event.message);
        void reloadHistory();
      }
    });

    return () => {
      void stopPromise.then((stop) => stop());
    };
  }, [reloadHistory]);

  const send = useCallback(async (rawInput: string, attachments: readonly string[] = []) => {
    const input = rawInput.trim();
    if (!input) return false;
    setError("");
    setToolActivities([]);
    setMood("thinking");
    setStatusText("正在理解请求");
    try {
      const runId = await asabaAgentApi.send(sessionRef.current, input, attachments);
      const now = new Date().toISOString();
      setActiveRunId(runId);
      setRuns((current) => [
        ...current.filter((run) => run.runId !== runId),
        {
          runId,
          input,
          assistantText: "",
          status: "running",
          createdAt: now,
          updatedAt: now,
          error: null,
          cards: [],
        },
      ]);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setMood("error");
      setStatusText("发送失败");
      setError(message);
      return false;
    }
  }, []);

  const cancel = useCallback(async () => {
    const runId = activeRunRef.current;
    if (!runId) return;
    try {
      await asabaAgentApi.cancel(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const newSession = useCallback(() => {
    const fresh = `asaba-${crypto.randomUUID()}`;
    storeSessionId(fresh);
    setSessionId(fresh);
    setRuns([]);
    setActiveRunId(null);
    setToolActivities([]);
    setMood("idle");
    setStatusText("");
    setError("");
  }, []);

  const confirmCard = useCallback(async (actionId: string, editedPayload?: AsabaActionEdits) => {
    setError("");
    setConfirmingId(actionId);
    try {
      const repos = optionsRef.current.repositories;
      if (repos) {
        const result = await asabaAgentApi.confirmAndApply(repos, actionId, editedPayload);
        if (result.kind === "already_committed") {
          optionsRef.current.onDataCommitted?.();
          optionsRef.current.onNotice?.(
            result.persistedRef.type === "note"
              ? "已保存到你的笔记库。"
              : "已落入「项目与行动」。",
          );
        } else if (result.kind === "worker_dispatched") {
          setWorkerTicker({ jobId: result.jobId, summary: "已派给 Codex 在后台副本执行…", state: "running" });
          optionsRef.current.onNotice?.("已派给 Codex 后台执行，完成后浅羽会提醒你。");
        }
        await reloadHistory();
        return;
      }

      // Companion pet window: worker dispatch runs directly in Rust; SQLite writes hand off cleanly to main.
      const result = await asabaAgentApi.confirmAction(actionId, editedPayload);
      if (result.kind === "worker_dispatched") {
        setWorkerTicker({ jobId: result.jobId, summary: "已派给 Codex 在后台执行…", state: "running" });
        optionsRef.current.onNotice?.("已派给 Codex 后台执行。");
      } else if (result.kind === "repository_write") {
        await invoke("show_main_window");
        await emitTo("main", "asaba-v2-commit-action", { actionId });
        optionsRef.current.onNotice?.("已转交主台完成写入。");
      }
      await reloadHistory();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      optionsRef.current.onNotice?.(message);
    } finally {
      setConfirmingId(null);
    }
  }, [reloadHistory]);

  return {
    sessionId,
    runs,
    activeRunId,
    busy: Boolean(activeRunId),
    mood,
    statusText,
    toolActivities,
    workerTicker,
    confirmingId,
    error,
    setError,
    send,
    cancel,
    newSession,
    confirmCard,
    reloadHistory,
  };
}
