import "./companion-entry.css";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AsabaCharacter } from "./AsabaCharacter";
import { AsabaPetActivation } from "./asaba-pet-activation";
import { companionApi, type AsabaStage } from "./companionApi";
import { Button } from "./DesktopControls";
import { useAsabaInteraction } from "./useAsabaInteraction";
import { useAsabaPersonality } from "./useAsabaPersonality";
import { useAsabaAgent } from "./v2/useAsabaAgent";
import { CompanionFocusBadge } from "./companion/CompanionFocusBar";
import { CompanionQuickHub } from "./companion/CompanionQuickHub";
import { useCompanionHub } from "./companion/useCompanionHub";
import { useCompanionHeartbeat } from "./companion/useCompanionHeartbeat";

const initialStage: AsabaStage = {
  expanded: false,
  sleeping: true,
  walking: false,
  direction: 1,
  mood: "idle",
  layout: { petX: 0, petY: 0, bubbleX: 0, bubbleY: 0, tailY: 80, bubbleLeft: true },
};

export default function CompanionRoot() {
  const [stage, setStage] = useState<AsabaStage>(initialStage);
  const { expanded, layout } = stage;
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState("");
  const hub = useCompanionHub(expanded, setNotice);

  const bubbleRef = useRef<HTMLElement>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const petActivation = useRef(new AsabaPetActivation());

  const wakeMotion = useRef<(() => void) | null>(null);
  const interaction = useAsabaInteraction(() => wakeMotion.current?.());
  const agent = useAsabaAgent({
    onNotice: (message) => setNotice(message),
  });

  const busy = agent.busy || listening;
  const heartbeat = useCompanionHeartbeat(expanded || busy || stage.sleeping);
  const personality = useAsabaPersonality({
    mood: stage.mood,
    reaction: interaction.reaction,
    enabled: true,
    smalltalk: true,
    quiet: expanded || busy || stage.sleeping,
  });
  const speechInteractive = Boolean(heartbeat.item);
  const speechActive = speechInteractive || Boolean(personality.moment?.text && !expanded && !busy);
  const speechPosition = { left: layout.bubbleX, top: layout.bubbleY, "--asaba-tail-y": `${layout.tailY}px` } as CSSProperties;

  useEffect(() => {
    const subscription = listen<AsabaStage>("asaba-stage", ({ payload }) => setStage(payload));
    void subscription.then(() => companionApi.stage()).catch(() => {});
    return () => { void subscription.then((stop) => stop()).catch(() => {}); };
  }, []);

  useEffect(() => {
    void companionApi.stage({ busy, speech: speechActive, speechInteractive }).catch(() => {});
  }, [busy, speechActive, speechInteractive]);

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

  function closeBubble() {
    return companionApi.window(false).catch(() => {});
  }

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
          <AsabaCharacter state={petState} animate paused={stage.sleeping} pointer={interaction.point} wakeMotion={wakeMotion} />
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
        {!expanded && hub.activeFocus && <CompanionFocusBadge focus={hub.activeFocus} />}
      </Button>

      {heartbeat.item && stage.speechInteractive && (
        <div className="asaba-smalltalk asaba-heartbeat-bubble"
          data-side={layout.bubbleLeft ? "left" : "right"} data-fading={heartbeat.fading} style={speechPosition}
          onPointerEnter={heartbeat.pause} onPointerLeave={heartbeat.resume}
          onFocus={heartbeat.pause}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) heartbeat.resume(); }}>
          <Button size="small" variant="ghost" wrap className="asaba-heartbeat-open"
            onClick={() => void heartbeat.open().catch(() => {})}>{heartbeat.item.bubbleText}</Button>
          <Button size="small" variant="ghost" iconOnly className="asaba-heartbeat-close"
            aria-label="收起心跳气泡" onClick={heartbeat.dismiss}>×</Button>
        </div>
      )}

      {speechActive && stage.speech && !speechInteractive && !stage.speechInteractive && (
        <div
          className="asaba-smalltalk"
          data-side={layout.bubbleLeft ? "left" : "right"}
          data-accent={personality.moment?.accent}
          style={speechPosition}
        >
          <span aria-hidden="true">{personality.moment?.symbol}</span>
          <p>{personality.moment?.text}</p>
        </div>
      )}

      <CompanionQuickHub expanded={expanded} layout={layout} panelRef={bubbleRef} agent={agent} hub={hub}
        listening={listening} onListening={setListening} notice={notice} onNotice={setNotice} onClose={() => void closeBubble()} />
    </main>
  );
}
