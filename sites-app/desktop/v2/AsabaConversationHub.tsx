import "./asaba-usage.css";
import "./asaba-handoff.css";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectSummary } from "../../app/project-types";
import type { AsabaHeartbeatItem } from "../asabaHeartbeatApi";
import { Button } from "../DesktopControls";
import { AsabaActionCardView } from "./AsabaActionCardView";
import { AsabaComposer } from "./AsabaComposer";
import { AsabaHandoffBanner, AsabaHandoffBrief } from "./AsabaHandoffBanner";
import { AsabaHeartbeatStrip } from "./AsabaHeartbeatStrip";
import { AsabaUsageFooter } from "./AsabaUsageFooter";
import { AsabaSessionSidebar, useAsabaSessionRail } from "./AsabaSessionSidebar";
import type { useAsabaAgent } from "./useAsabaAgent";
import type { useAsabaComposerMedia } from "./useAsabaComposerMedia";

const AiMarkdown = lazy(async () => ({ default: (await import("../AiMarkdown")).AiMarkdown }));

const STARTER_PROMPTS = [
  { label: "🎯 明年求职做什么项目？", text: "结合我的个人档案和已有项目，帮我规划一个适合明年投简历求职的项目方向。" },
  { label: "◈ 查查手头项目卡在哪", text: "帮我看看我现在正在推进的项目做到哪一步了，下一步最该先做什么？" },
  { label: "🧦 寝室实用好物降噪筛选", text: "最近天气变冷，在寝室坐着脚有点冷，帮我筛选几个限功率又安静的靠谱方案。" },
];

type Props = {
  agent: ReturnType<typeof useAsabaAgent>;
  media: ReturnType<typeof useAsabaComposerMedia>;
  activeProjects: ProjectSummary[];
  ambient: { aiBriefLead: string; aiBriefItems: { title: string }[]; weatherLine: string; sleepLine: string; updatedAt?: string; refreshing: boolean };
  onRefreshAmbient: () => void;
  pet: { visible: boolean; disabled: boolean; toggle: () => Promise<void> };
  input: string;
  officialProvider: boolean;
  listening: boolean;
  onInput: (value: string) => void;
  onSend: (prompt?: string) => void;
  onVoice: () => void;
  onOpenProfile: () => void;
  onOpenProjects: () => void;
  heartbeatItems: readonly AsabaHeartbeatItem[];
  onSendHeartbeat: (item: AsabaHeartbeatItem) => Promise<boolean>;
  onDismissHeartbeat: (itemId: string) => Promise<void>;
  onNotice: (message: string) => void;
  mobileInbox?: ReactNode;
};

export function AsabaConversationHub({
  agent, media, activeProjects, ambient, onRefreshAmbient, pet, input, officialProvider, listening, onInput, onSend, onVoice, onOpenProfile, onOpenProjects,
  heartbeatItems, onSendHeartbeat, onDismissHeartbeat, onNotice, mobileInbox,
}: Props) {
  const rail = useAsabaSessionRail();
  const [focusRequest, setFocusRequest] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const drawer = rail.open && !rail.wide;
  const project = agent.sessions.find(({ sessionId }) => sessionId === agent.sessionId)?.projectTitle ?? agent.activeProjectTitle;
  const sourceId = agent.sourceSessionId;
  const canOpenSource = sourceId && agent.sessions.some(({ sessionId }) => sessionId === sourceId);
  const canHandoff = !agent.busy && !agent.handingOff;
  const showHandoff = canHandoff && agent.runs.filter(({ status }) => status === "completed").length >= 2;

  useEffect(() => {
    if (agent.runs.length === 0) {
      if (streamRef.current) streamRef.current.scrollTop = 0;
      return;
    }
    streamEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [agent.sessionId, agent.runs.length, agent.toolActivities.length]);

  function closeDrawer(restoreFocus: boolean) {
    rail.setOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(".asaba-session-trigger")?.focus());
  }

  function newSession() {
    agent.newSession();
    if (drawer) closeDrawer(false);
    setFocusRequest((current) => current + 1);
  }

  async function handoff() {
    if (await agent.handoffSession()) setFocusRequest((current) => current + 1);
  }

  return (
    <div ref={root} className="asaba-conversation" onKeyDown={(event) => {
      if (drawer && event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        closeDrawer(true);
      }
    }}>
      {drawer && <div className="asaba-session-dimmer" aria-hidden="true" onClick={() => closeDrawer(true)} />}
      {rail.open && <AsabaSessionSidebar agent={agent} onClose={drawer ? () => closeDrawer(true) : undefined} onNew={newSession} onSelect={(id) => {
        agent.selectSession(id);
        if (drawer) closeDrawer(true);
      }} />}
      <section className="asaba-v2-hub" ref={media.target} inert={drawer}>
        <header className="asaba-v2-page-head">
          <div>
            <Button size="small" variant="ghost" className="asaba-session-trigger" aria-expanded={rail.open}
              aria-controls={rail.open ? "asaba-session-sidebar" : undefined} onClick={() => rail.setOpen(!rail.open)}>
              ◧ 历史对话
            </Button>
            <h1>{project || "今天想让我帮你过滤或推进什么？"}</h1>
            <p>读档案、查项目、联网筛选全部自动完成；只有写入项目、存笔记或派单改代码时才需一键确认。</p>
          </div>
          <div className="asaba-v2-head-actions">
            {mobileInbox}
            {showHandoff && <Button size="small" variant="ghost" title="提炼本对话精华并开启新对话"
              onClick={() => void handoff()}>整理续聊</Button>}
            <Button size="small" variant="ghost" onClick={onOpenProfile}>个人档案</Button>
            <Button size="small" variant="ghost" disabled={pet.disabled} onClick={() => void pet.toggle()}>
              {pet.visible ? "收起桌宠" : "呼出桌宠"}
            </Button>
            {!rail.open && <Button size="small" variant="secondary" onClick={newSession}>新对话</Button>}
          </div>
        </header>

        <div className="asaba-v2-stream" ref={streamRef}>
          {!agent.historyLoading && agent.handoffBrief && <AsabaHandoffBrief key={agent.sessionId}
            brief={agent.handoffBrief} started={agent.runs.length > 0}
            onOpenSource={canOpenSource ? () => agent.selectSession(sourceId) : undefined} />}
          {agent.historyLoading ? <p role="status">正在读取对话…</p> : agent.runs.length === 0 && !agent.handoffBrief ? (
            <div className="asaba-v2-welcome">
              <article className="asaba-v2-card asaba-v2-brief-card">
                <div className="asaba-v2-card-head">
                  <span className="asaba-v2-pill">今日速览</span>
                  <span className="asaba-v2-card-meta">
                    {ambient.updatedAt
                      ? <time dateTime={ambient.updatedAt}>更新于 {new Date(ambient.updatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</time>
                      : "待刷新"}
                    <Button size="small" variant="ghost" disabled={ambient.refreshing} onClick={onRefreshAmbient}>
                      {ambient.refreshing ? "刷新中…" : "刷新"}
                    </Button>
                  </span>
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
                <AsabaHeartbeatStrip items={heartbeatItems} sendDisabled={agent.busy || agent.handingOff || media.mounting}
                  onSend={onSendHeartbeat} onDismiss={onDismissHeartbeat} onNotice={onNotice} />
              </article>

              <div className="asaba-v2-starters">
                <span className="asaba-v2-soft-label">直接试试这些真实场景</span>
                <div className="asaba-v2-starter-row">
                  {STARTER_PROMPTS.map((item) => (
                    <Button key={item.label} variant="secondary" size="small" disabled={agent.handingOff} onClick={() => void onSend(item.text)}>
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

                    {(run.assistantText || isCurrent || run.error || run.usage) && (
                      <article className="asaba-v2-card asaba-v2-assistant-card">
                        {run.assistantText ? (
                          <Suspense fallback={<p className="asaba-v2-prewrap">{run.assistantText}</p>}>
                            <div className="asaba-v2-markdown">
                              <AiMarkdown asaba>{run.assistantText}</AiMarkdown>
                            </div>
                          </Suspense>
                        ) : isCurrent ? (
                          <p className="asaba-v2-thinking-line">{agent.statusText || "浅羽正在思考与调用工具…"}</p>
                        ) : null}
                        {run.error && <p className="asaba-v2-error-line">{run.error}</p>}
                        {run.status === "completed" && <AsabaUsageFooter usage={run.usage} createdAt={run.createdAt} officialProvider={officialProvider} />}
                      </article>
                    )}

                    {run.cards.map((card) => {
                      const key = card.type === "worker_result" ? card.jobId : card.id;
                      return (
                        <AsabaActionCardView
                          key={key}
                          card={card}
                          confirming={agent.confirmingIds.has(key)}
                          onConfirm={agent.confirmCard}
                          onOpenProjects={onOpenProjects}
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

        <AsabaHandoffBanner suggestion={canHandoff ? agent.handoffSuggestion : null} handingOff={agent.handingOff}
          onHandoff={() => void handoff()} onDismiss={agent.dismissHandoffSuggestion} />
        <AsabaComposer media={media} busy={agent.busy} sendingDisabled={agent.handingOff} listening={listening} input={input} onInput={onInput} focusRequest={focusRequest}
          canThinkDeeply={agent.canThinkDeeply} reasoningEffort={agent.reasoningEffort} onReasoningEffortChange={agent.setReasoningEffort}
          onSend={() => onSend()} onCancel={() => void agent.cancel()} onVoice={onVoice} />
      </section>
    </div>
  );
}
