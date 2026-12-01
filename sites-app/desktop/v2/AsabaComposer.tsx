import { useLayoutEffect, useRef } from "react";
import type { AsabaReasoningEffort } from "../../app/asaba-agent-types";
import { Button, SelectMenu } from "../DesktopControls";
import type { useAsabaComposerMedia } from "./useAsabaComposerMedia";
import { AsabaComposerMenu } from "./AsabaComposerMenu";
import { asabaReasoningOptions } from "./asabaReasoningEffort";

type Props = {
  media: ReturnType<typeof useAsabaComposerMedia>;
  busy: boolean;
  sendingDisabled?: boolean;
  listening: boolean;
  input: string;
  focusRequest: number;
  canThinkDeeply: boolean;
  reasoningEffort: AsabaReasoningEffort;
  onReasoningEffortChange: (value: AsabaReasoningEffort) => void;
  onInput: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onVoice: () => void;
};

function fitInput(textarea: HTMLTextAreaElement) {
  textarea.style.overflowY = "hidden";
  textarea.style.height = "";
  if (!textarea.value) return;
  const height = textarea.scrollHeight;
  textarea.style.height = `${Math.min(height, 168)}px`;
  if (height > 168) textarea.style.overflowY = "auto";
}

export function AsabaComposer({
  media, busy, sendingDisabled = false, listening, input, focusRequest, canThinkDeeply, reasoningEffort, onReasoningEffortChange, onInput, onSend, onCancel, onVoice,
}: Props) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const locked = busy || sendingDisabled || media.mounting;

  useLayoutEffect(() => {
    if (focusRequest > 0) inputRef.current?.focus();
  }, [focusRequest]);

  useLayoutEffect(() => {
    const textarea = inputRef.current;
    if (textarea) fitInput(textarea);
  }, [input]);

  useLayoutEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    let width = textarea.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (width === textarea.offsetWidth) return;
      width = textarea.offsetWidth;
      fitInput(textarea);
    });
    observer.observe(textarea, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`asaba-v2-composer-wrap${media.over ? " asaba-v2-composer-drop" : ""}`}>
      {media.over && <span className="asaba-v2-composer-drop-label" role="status">松开即可挂载文件夹或加入附件（最多 5 个）</span>}
      {(media.workspaceFolders.length > 0 || media.files.length > 0) && (
        <div className="asaba-v2-attachment-bar">
          {media.workspaceFolders.map((folder) => {
            const name = folder.split(/[\\/]/).pop() || folder;
            return <span key={folder} className="asaba-v2-attachment-chip asaba-v2-folder-chip" title={`${folder} · 本会话只读`}>
              <span>📁 {name} · 只读</span>
              <Button size="small" variant="ghost" iconOnly aria-label={`卸载文件夹 ${name}`} disabled={locked || media.mounting}
                onClick={() => void media.unmountFolder(folder)}>×</Button>
            </span>;
          })}
          {media.files.map(({ path, screen }) => {
            const name = screen ? "屏幕截图.png" : path.split(/[\\/]/).pop() || path;
            const source = screen?.windowTitle || screen?.application;
            return (
              <span key={path} className="asaba-v2-attachment-chip" title={source ? `${source} · ${name}` : name}>
                {screen && <img src={screen.preview} alt="窗口截图预览" />}
                <span>{name}{source ? ` · ${source}` : ""}</span>
                <Button size="small" variant="ghost" iconOnly aria-label={`移除 ${name}`} onClick={() => media.remove(path)}>×</Button>
              </span>
            );
          })}
        </div>
      )}
      <div className="asaba-v2-composer">
        <AsabaComposerMenu media={media} busy={locked} focusInput={() => inputRef.current?.focus()} />
        <textarea ref={inputRef} rows={1} className="asaba-v2-input" value={input} disabled={busy} onChange={(event) => onInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!locked) onSend();
            }
          }}
          placeholder="问浅羽，或拖入文件和图片…"
          title="Enter 发送，Shift+Enter 换行" />
        {canThinkDeeply && (
          <SelectMenu className="asaba-v2-reasoning-select" label="思考强度" value={reasoningEffort} options={asabaReasoningOptions}
            disabled={locked} onChange={(value) => onReasoningEffortChange(value as AsabaReasoningEffort)} />
        )}
        <Button size="small" variant={listening ? "primary" : "ghost"} disabled={busy || (sendingDisabled && !listening)} onClick={onVoice}>
          {listening ? "⏹ 停止听写" : "🎙 语音"}
        </Button>
        {busy ? <Button size="small" variant="secondary" onClick={onCancel}>停止</Button>
          : <Button size="small" variant="primary" disabled={sendingDisabled || !input.trim() || media.capturing || media.mounting} onClick={onSend}>发送</Button>}
      </div>
    </div>
  );
}
