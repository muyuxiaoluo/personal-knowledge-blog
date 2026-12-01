import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { companionApi, type AsabaStage } from "../companionApi";
import { Button } from "../DesktopControls";
import type { useAsabaAgent } from "../v2/useAsabaAgent";
import { useAsabaComposerInput } from "../v2/useAsabaComposerInput";
import { CompanionActivityCard } from "./CompanionActivityCard";
import { CompanionFocusBar } from "./CompanionFocusBar";
import { CompanionQuickReply } from "./CompanionQuickReply";
import { useCompanionDictation } from "./useCompanionDictation";
import type { useCompanionHub } from "./useCompanionHub";

type LocalQuestion = { sessionId: string; input: string; runId?: string; failed?: boolean };

export function CompanionQuickHub({ expanded, layout, panelRef, agent, hub, listening, onListening, notice, onNotice, onClose }: {
  expanded: boolean;
  layout: AsabaStage["layout"];
  panelRef: Ref<HTMLElement>;
  agent: ReturnType<typeof useAsabaAgent>;
  hub: ReturnType<typeof useCompanionHub>;
  listening: boolean;
  onListening: (value: boolean) => void;
  notice: string;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const request = useRef(false);
  const [question, setQuestion] = useState<LocalQuestion | null>(null);
  const [input, setInput] = useAsabaComposerInput(agent.sessionId);
  const current = question?.sessionId === agent.sessionId ? question : null;
  const run = current?.runId ? agent.runs.find((item) => item.runId === current.runId) : undefined;
  const pending = Boolean(current && !current.failed && (run ? run.status === "running" : !current.runId || agent.busy));
  const { preview, toggle } = useCompanionDictation(expanded, (text) => {
    setInput((before) => [before.trim(), text].filter(Boolean).join(" "));
  }, onListening, onNotice);

  useEffect(() => {
    if (!expanded) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  async function ask(prompt?: string) {
    const text = (prompt ?? input).trim();
    if (!text || agent.busy || listening || request.current) return;
    request.current = true;
    const local = { sessionId: agent.sessionId, input: text };
    setQuestion(local);
    onNotice("");
    if (prompt === undefined) setInput("");
    try {
      const runId = await agent.sendRun(text, [], local.sessionId);
      setQuestion(runId ? { ...local, runId } : { ...local, failed: true });
      if (!runId && prompt === undefined) setInput((before) => before || text, local.sessionId);
    } finally {
      request.current = false;
    }
  }

  async function openMain(sessionId?: string) {
    try {
      await invoke("show_main_window");
      if (sessionId) await emitTo("main", "asaba-v2-open-session", { sessionId });
      await companionApi.window(false);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    }
  }

  return <aside hidden={!expanded} ref={panelRef} className="asaba-bubble asaba-spotlight"
    data-side={layout.bubbleLeft ? "left" : "right"}
    style={{
      left: layout.bubbleX, top: layout.bubbleY, "--asaba-tail-y": `${layout.tailY}px`,
      "--asaba-cap": `${Math.max(240, window.screen.availHeight - 28)}px`,
    } as CSSProperties}
    aria-label="浅羽轻工作台">
    <header className="asaba-heading">
      <span className="asaba-feather" aria-hidden="true">✦</span>
      <div><strong>浅羽</strong></div>
      <Button variant="ghost" size="small" onClick={() => void openMain()}>大屏 ↗</Button>
      <Button variant="ghost" size="small" iconOnly aria-label="收起轻工作台" onClick={onClose}>×</Button>
    </header>
    {expanded && <CompanionFocusBar projects={hub.activeProjects} focus={hub.activeFocus} loaded={hub.loaded} busy={hub.busy}
      onStart={hub.startFocus} onStop={hub.stopFocus} />}
    {expanded && <div className="asaba-body">
      <CompanionActivityCard activity={hub.activitySummary} tasks={hub.quickTasks} busy={hub.busy} asking={agent.busy || listening}
        onSync={(prompt) => void ask(prompt)} onComplete={hub.completeTask} />
      {current && <CompanionQuickReply input={current.input} run={run} pending={pending}
        error={current.failed ? agent.error || "这次提问未能发送。" : undefined}
        agent={agent} onClear={() => setQuestion(null)} onContinue={() => void openMain(current.sessionId)} />}
      {(notice || preview) && <p className="asaba-spotlight-notice" role="status">{preview ? `听写：${preview}` : notice}</p>}
    </div>}
    <form className="asaba-spotlight-input" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      <input ref={inputRef} aria-label="快问浅羽" value={input} disabled={agent.busy} onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }}
        placeholder="对浅羽说一句话…" />
      <Button size="small" variant={listening ? "primary" : "ghost"} iconOnly aria-label={listening ? "停止语音" : "语音输入"}
        disabled={agent.busy && !listening} onClick={() => void toggle()}>{listening ? "■" : "🎙"}</Button>
      {agent.busy && current ? <Button size="small" variant="secondary" onClick={() => void agent.cancel()}>停止</Button>
        : <Button type="submit" size="small" variant="primary" disabled={!input.trim() || agent.busy || listening}>发送</Button>}
    </form>
  </aside>;
}
