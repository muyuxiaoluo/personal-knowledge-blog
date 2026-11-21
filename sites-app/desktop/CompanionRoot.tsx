import "./companion-entry.css";
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AsabaCharacter } from "./AsabaCharacter";
import { AsabaPetActivation } from "./asaba-pet-activation";
import { companionApi, type AsabaStage } from "./companionApi";
import { Button } from "./DesktopControls";
import { useAsabaInteraction } from "./useAsabaInteraction";
import { useAsabaPersonality } from "./useAsabaPersonality";
import { AsabaActionCardView } from "./v2/AsabaActionCardView";
import { useAsabaAgent } from "./v2/useAsabaAgent";

const AiMarkdown = lazy(async () => ({ default: (await import("./AiMarkdown")).AiMarkdown }));

const initialStage: AsabaStage = {
  expanded: false,
  walking: false,
  direction: 1,
  mood: "idle",
  layout: { petX: 0, petY: 0, bubbleX: 0, bubbleY: 0, tailY: 80, bubbleLeft: true },
};

export default function CompanionRoot() {
  const [stage, setStage] = useState<AsabaStage>(initialStage);
  const { expanded, layout } = stage;
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [dictationPreview, setDictationPreview] = useState("");
  const [notice, setNotice] = useState("");

  const dictationId = useRef("");
  const bubbleRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const petActivation = useRef(new AsabaPetActivation());
  const voiceToggleRef = useRef<() => void>(() => {});

  const interaction = useAsabaInteraction();
  const agent = useAsabaAgent({
    onNotice: (message) => setNotice(message),
  });

  const busy = agent.busy || listening;
  const personality = useAsabaPersonality({
    mood: stage.mood,
    reaction: interaction.reaction,
    enabled: true,
    smalltalk: true,
    quiet: expanded || busy,
  });
  const speechActive = Boolean(personality.moment?.text && !expanded && !busy);

  useEffect(() => {
    const subscriptions = [
      listen<AsabaStage>("asaba-stage", ({ payload }) => setStage(payload)),
      listen("asaba-voice-shortcut", () => voiceToggleRef.current()),
      listen<{ id: string; text?: string; warning?: string }>("asaba-dictation-text", ({ payload }) => {
        if (payload.id !== dictationId.current) return;
        if (payload.text !== undefined) setDictationPreview(payload.text);
        if (payload.warning) setNotice(payload.warning);
      }),
    ];
    void Promise.all(subscriptions).then(() => companionApi.stage()).catch(() => {});
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
      void companionApi.dictation("stop");
    };
  }, []);

  useEffect(() => {
    void companionApi.stage({ speech: speechActive }).catch(() => {});
  }, [speechActive]);

  useEffect(() => {
    void companionApi.stage({ busy }).catch(() => {});
  }, [busy]);

  useEffect(() => {
    if (expanded) {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [expanded]);

  useEffect(() => {
    const node = bubbleRef.current;
    if (!expanded || !node) return;
    let lastSize = "";
    let timer: number | undefined;
    const syncSize = () => {
      const width = node.offsetWidth;
      const height = node.offsetHeight;
      const key = `${width}x${height}`;
      if (key !== lastSize && width && height) {
        lastSize = key;
        void companionApi.stage({ width, height }).catch(() => {});
      }
    };
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(syncSize, 120);
    });
    syncSize();
    observer.observe(node);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [expanded]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function toggleVoice() {
    if (listening) {
      setListening(false);
      await companionApi.dictation("stop").catch(() => {});
      return;
    }
    if (!expanded) {
      await companionApi.window(true).catch(() => {});
    }
    setListening(true);
    setDictationPreview("");
    dictationId.current = crypto.randomUUID();
    try {
      const text = (await companionApi.dictation("listen", dictationId.current)).trim();
      setDictationPreview("");
      if (text) {
        setInput((current) => [current.trim(), text].filter(Boolean).join(" "));
      } else {
        setNotice("没听清，可以再说一次。");
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "语音输入暂不可用");
    } finally {
      setListening(false);
    }
  }
  voiceToggleRef.current = () => void toggleVoice();

  async function handleSend() {
    const text = input.trim();
    if (!text || agent.busy) return;
    setInput("");
    setNotice("");
    const ok = await agent.send(text);
    if (!ok) setInput(text);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  }

  async function openWorkbench() {
    try {
      await invoke("show_main_window");
      await companionApi.window(false);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "无法打开主台");
    }
  }

  function closeBubble() {
    return companionApi.window(false).catch(() => {});
  }

  const latestRun = agent.runs[agent.runs.length - 1] ?? null;
  const interactiveState = personality.moment?.mood
    || (interaction.reaction === "pat" ? "patted"
      : interaction.reaction === "greet" ? "greeting"
      : interaction.reaction === "watch" ? "attentive"
      : stage.mood);
  const petState = listening
    ? "listening"
    : agent.busy || agent.workerTicker?.state === "running"
      ? "focused"
      : interactiveState;
  const expression = {
    idle: "",
    curious: "?",
    excited: "✦",
    focused: "···",
    listening: "◌",
    walking: "",
    cuddle: "♡",
    cheer: "✦",
    sleepy: "☾",
    spin: "♪",
  }[petState] || "";

  const statusLine = listening
    ? "我在听…"
    : agent.statusText
      || (agent.workerTicker?.state === "running" ? agent.workerTicker.summary : "随时待命");

  return (
    <main
      className="asaba-stage"
      data-state={petState}
      data-expanded={expanded}
      data-pointer-resting={interaction.resting}
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded) {
          event.preventDefault();
          void closeBubble();
        }
      }}
    >
      {/* Floating Character Only — Zero Button Wall */}
      <Button
        className="asaba-pet-button"
        variant="ghost"
        aria-label={expanded ? "收起浅羽指令栏" : "打开浅羽指令栏"}
        aria-expanded={expanded}
        style={{ left: layout.petX, top: layout.petY }}
        onContextMenu={(event) => {
          event.preventDefault();
          interaction.wake(6500);
          personality.play();
        }}
        onPointerEnter={interaction.enter}
        onPointerDown={(event) => {
          if (event.button === 0) {
            interaction.freeze();
            press.current = { x: event.screenX, y: event.screenY };
            dragged.current = false;
          }
        }}
        onPointerMove={(event) => {
          interaction.move(event);
          const start = press.current;
          if (start && (event.buttons & 1) !== 0 && Math.hypot(event.screenX - start.x, event.screenY - start.y) > 5) {
            press.current = null;
            dragged.current = true;
            interaction.leave();
            void getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        onPointerUp={() => { press.current = null; interaction.release(); }}
        onPointerCancel={() => { press.current = null; interaction.leave(); }}
        onPointerLeave={() => { press.current = null; interaction.leave(); }}
        onDoubleClick={(event) => event.preventDefault()}
        onClick={async (event) => {
          if (dragged.current && event.detail) {
            dragged.current = false;
            return;
          }
          if (!petActivation.current.begin(event.detail, performance.now())) return;
          interaction.respond("greet");
          try {
            if (expanded) await closeBubble();
            else await companionApi.window(true).catch(() => {});
          } finally {
            petActivation.current.finish();
          }
        }}
      >
        <span className="asaba-follow" ref={interaction.follow} aria-hidden="true">
          <AsabaCharacter state={petState} animate pointer={interaction.point} />
        </span>
        {interaction.reaction === "pat" && (
          <span className="asaba-affection" aria-hidden="true"><i>♡</i><i>♡</i><i>✧</i></span>
        )}
        {personality.moment && !busy && (
          <span className="asaba-sparkles" data-accent={personality.moment.accent} key={personality.moment.id} aria-hidden="true">
            <i>{personality.moment.symbol}</i><i>✧</i>
          </span>
        )}
        {expression && <span className="asaba-emotion" aria-hidden="true">{expression}</span>}
        {!expanded && (
          <span
            className={`asaba-pet-status-dot${agent.busy || agent.workerTicker?.state === "running" ? " is-active" : ""}`}
            aria-hidden="true"
          />
        )}
      </Button>

      {/* Ambient Gentle Smalltalk Bubble */}
      {speechActive && stage.speech && (
        <div
          className="asaba-smalltalk"
          data-side={layout.bubbleLeft ? "left" : "right"}
          data-accent={personality.moment?.accent}
          style={{ left: layout.bubbleX, top: layout.bubbleY, "--asaba-tail-y": `${layout.tailY}px` } as CSSProperties}
        >
          <span aria-hidden="true">{personality.moment?.symbol}</span>
          <p>{personality.moment?.text}</p>
        </div>
      )}

      {/* Single Clean Style-A Spotlight Bubble */}
      <aside
        hidden={!expanded}
        ref={bubbleRef}
        className="asaba-bubble asaba-spotlight"
        data-side={layout.bubbleLeft ? "left" : "right"}
        style={{
          left: layout.bubbleX,
          top: layout.bubbleY,
          "--asaba-tail-y": `${layout.tailY}px`,
          "--asaba-cap": `${Math.max(240, window.screen.availHeight - 28)}px`,
        } as CSSProperties}
        aria-label="浅羽轻指令栏"
      >
        <header className="asaba-heading">
          <span className="asaba-feather" aria-hidden="true">✦</span>
          <div>
            <strong>浅羽</strong>
            <small>{statusLine}</small>
          </div>
          <Button variant="ghost" size="small" onClick={() => void openWorkbench()}>
            大屏 ↗
          </Button>
          <Button variant="ghost" size="small" iconOnly aria-label="收起气泡" onClick={() => void closeBubble()}>
            ×
          </Button>
        </header>

        <section className="asaba-body">
          {latestRun ? (
            <div className="asaba-spotlight-thread">
              <div className="asaba-spotlight-user">{latestRun.input}</div>
              {agent.busy && agent.toolActivities.length > 0 && (
                <div className="asaba-spotlight-tools">
                  {agent.toolActivities.map((item, idx) => (
                    <span key={`${item.tool}-${idx}`} className={item.done ? "is-done" : ""}>
                      {item.done ? "✓" : "◌"} {item.label}
                    </span>
                  ))}
                </div>
              )}
              {(latestRun.assistantText || agent.busy || latestRun.error) && (
                <div className="asaba-spotlight-reply">
                  {latestRun.assistantText ? (
                    <Suspense fallback={<p>{latestRun.assistantText}</p>}>
                      <AiMarkdown>{latestRun.assistantText}</AiMarkdown>
                    </Suspense>
                  ) : (
                    <p className="asaba-muted">{agent.statusText || "正在思考与筛选…"}</p>
                  )}
                  {latestRun.error && <p className="asaba-err">{latestRun.error}</p>}
                </div>
              )}
              {latestRun.cards.map((card) => {
                const key = card.type === "worker_result" ? card.jobId : card.id;
                return (
                  <AsabaActionCardView
                    key={key}
                    card={card}
                    compact
                    confirming={agent.confirmingId === key}
                    onConfirm={agent.confirmCard}
                    onOpenProjects={() => void openWorkbench()}
                  />
                );
              })}
            </div>
          ) : (
            <p className="asaba-spotlight-hint">
              丢一句想法给我，我来结合你的档案查资料、做筛选或安排进项目；复杂长报告点右上角「大屏 ↗」。
            </p>
          )}

          {(notice || agent.error || dictationPreview) && (
            <p className="asaba-spotlight-notice" role="status">
              {dictationPreview ? `听写：${dictationPreview}` : notice || agent.error}
            </p>
          )}
        </section>

        <footer className="asaba-spotlight-input">
          <input
            ref={inputRef}
            value={input}
            disabled={agent.busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="对浅羽说一句话…"
          />
          <Button
            size="small"
            variant={listening ? "primary" : "ghost"}
            iconOnly
            aria-label={listening ? "停止语音" : "语音输入"}
            disabled={agent.busy}
            onClick={() => void toggleVoice()}
          >
            {listening ? "■" : "🎙"}
          </Button>
          {agent.busy ? (
            <Button size="small" variant="secondary" onClick={() => void agent.cancel()}>
              停
            </Button>
          ) : (
            <Button size="small" variant="primary" disabled={!input.trim()} onClick={() => void handleSend()}>
              发
            </Button>
          )}
        </footer>
      </aside>
    </main>
  );
}
