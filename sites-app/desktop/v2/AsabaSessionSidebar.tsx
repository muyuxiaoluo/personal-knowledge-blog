import "./asaba-sessions.css";
import { useEffect, useMemo, useState } from "react";
import type { AgentSessionSummary } from "../../app/asaba-agent-types";
import { localDate } from "../../app/date-helpers";
import { Button, useConfirmDialog } from "../DesktopControls";
import type { useAsabaAgent } from "./useAsabaAgent";
import { groupAsabaSessionChains } from "./asabaSessionChains";

const railKey = "asaba.sessions.rail.open.v1";
const desktopQuery = "(min-width: 1100px)";

export function useAsabaSessionRail() {
  const [wide, setWide] = useState(() => window.matchMedia(desktopQuery).matches);
  const [preference, setPreference] = useState(() => {
    try {
      const saved = localStorage.getItem(railKey);
      return saved === "true" ? true : saved === "false" ? false : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const media = window.matchMedia(desktopQuery);
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);

  function setOpen(open: boolean) {
    setPreference(open);
    try { localStorage.setItem(railKey, String(open)); } catch { /* Keep the window preference. */ }
  }
  return { wide, open: preference ?? wide, setOpen };
}

function shortTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return "";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const day = localDate(date);
  if (day === localDate(today)) {
    return `今天 ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  return day === localDate(yesterday) ? "昨天" : day.slice(5);
}

type Agent = ReturnType<typeof useAsabaAgent>;
type Props = {
  agent: Agent;
  onClose?: () => void;
  onNew: () => void;
  onSelect: (id: string) => void;
};

export function AsabaSessionSidebar({ agent, onClose, onNew, onSelect }: Props) {
  const confirm = useConfirmDialog();
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const groups = useMemo(() => groupAsabaSessionChains(agent.sessions), [agent.sessions]);
  const activeArchive = groups.find(({ archived }) => archived.some(({ sessionId }) => sessionId === agent.sessionId))?.session.sessionId;
  useEffect(() => {
    if (activeArchive) setExpanded((current) => current.has(activeArchive) ? current : new Set(current).add(activeArchive));
  }, [activeArchive, agent.sessionId]);

  function toggleArchive(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const isBlank = agent.sessionsReady && !agent.historyLoading
    && !agent.runs.length && !agent.sessions.some(({ sessionId }) => sessionId === agent.sessionId);

  async function rename() {
    if (!editing || mutating) return;
    if (!editing.title.trim()) {
      setError("请输入对话名称。");
      return;
    }
    setMutating(true);
    setError("");
    try {
      await agent.renameSession(editing.id, editing.title);
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutating(false);
    }
  }

  async function remove(session: AgentSessionSummary) {
    if (mutating || agent.isSessionBusy(session.sessionId)) return;
    setMutating(true);
    setError("");
    try {
      const confirmed = await confirm({
        title: "删除这段对话？",
        subject: session.title,
        description: "这段对话和其中的待确认卡片将被移除。已启动的后台委托会继续执行。",
        confirmLabel: "删除对话",
        tone: "danger",
      });
      if (confirmed) await agent.deleteSession(session.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutating(false);
    }
  }

  return (
    <aside id="asaba-session-sidebar" className="asaba-session-sidebar" aria-label="历史对话">
      <div className="asaba-session-sidebar-head">
        <Button size="small" variant="primary" autoFocus={Boolean(onClose)} onClick={onNew}>+ 新对话</Button>
        {onClose && <Button size="small" variant="ghost" iconOnly aria-label="收起历史对话" onClick={onClose}>×</Button>}
      </div>
      {isBlank && (
        <div className="asaba-session-current" aria-current="true">
          {agent.activeProjectTitle || "新对话"} <small>（当前）</small>
        </div>
      )}
      <div className="asaba-session-list">
        {agent.sessionsError && (
          <div className="asaba-session-feedback" role="status">
            <span>{agent.sessionsError}</span>
            <Button size="small" variant="ghost" onClick={() => void agent.refreshSessions()}>重试</Button>
          </div>
        )}
        {!agent.sessionsReady && !agent.sessionsError && <p className="asaba-session-feedback" role="status">正在读取历史对话…</p>}
        {agent.sessionsReady && !agent.sessions.length && (
          <p className="asaba-session-feedback">每次新对话上下文完全独立，讨论项目与日常随问互不打扰。</p>
        )}
        {error && <p className="asaba-session-feedback asaba-session-error" role="alert">{error}</p>}
        {groups.map(({ session, archived }) => {
          const open = expanded.has(session.sessionId);
          return (
            <div key={session.sessionId}>
              {renderSession(session)}
              {archived.length > 0 && (
                <>
                  <Button size="small" variant="ghost" className="asaba-session-archive-toggle" aria-expanded={open}
                    aria-controls={`asaba-session-archive-${session.sessionId}`} onClick={() => toggleArchive(session.sessionId)}>
                    {open ? "收起旧档 ▴" : `↳ ${archived.length} 段已整理旧档 ▾`}
                  </Button>
                  <div id={`asaba-session-archive-${session.sessionId}`} className="asaba-session-archive" hidden={!open}>
                    {open && archived.map(renderSession)}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );

  function renderSession(session: AgentSessionSummary) {
    const { sessionId, title, turnCount, updatedAt, preview } = session;
    const project = session.projectTitle || session.projectId;
    const selected = sessionId === agent.sessionId;
    const running = agent.isSessionBusy(sessionId);
    const time = shortTime(updatedAt);
    return (
      <div key={sessionId} className={`asaba-session-row${selected ? " is-selected" : ""}${editing?.id === sessionId ? " is-editing" : ""}`}>
        {editing?.id === sessionId ? (
          <form className="asaba-session-rename" onSubmit={(event) => { event.preventDefault(); void rename(); }}>
            <input aria-label="对话名称" value={editing.title} autoFocus disabled={mutating}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setEditing({ id: sessionId, title: Array.from(event.target.value).slice(0, 60).join("") })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) {
                  if (event.key === "Enter") event.preventDefault();
                  return;
                }
                if (event.key !== "Escape") return;
                event.stopPropagation();
                setEditing(null);
                setError("");
              }} />
            <Button type="submit" size="small" variant="secondary" disabled={mutating}>保存</Button>
            <Button size="small" variant="ghost" disabled={mutating} onClick={() => { setEditing(null); setError(""); }}>取消</Button>
          </form>
        ) : (
          <>
            <Button size="small" variant="ghost" className="asaba-session-select" onClick={() => onSelect(sessionId)}
              aria-current={selected ? "true" : undefined} title={preview ? `${title}\n${preview}` : title}>
              <span className="asaba-session-title" title={title}>{title}</span>
              {project && <span className="asaba-session-project" title={project}>◈ {project}</span>}
              <span className="asaba-session-meta">
                <span>{turnCount} 轮</span>
                {time && <time dateTime={updatedAt}>{time}</time>}
                {running && <span className="asaba-session-running" role="img" aria-label="正在生成" />}
              </span>
            </Button>
            <div className="asaba-session-actions">
              <Button size="small" variant="ghost" iconOnly aria-label={`重命名 ${title}`} title="重命名" disabled={mutating}
                onClick={() => { setEditing({ id: sessionId, title }); setError(""); }}>✎</Button>
              <Button size="small" variant="ghost" iconOnly aria-label={`删除 ${title}`}
                title={running ? "请先停止生成再删除" : "删除对话"} disabled={mutating || running}
                onClick={() => void remove(session)}>×</Button>
            </div>
          </>
        )}
      </div>
    );
  }
}
