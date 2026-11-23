import { Button } from "../DesktopControls";
import type { useAsabaComposerMedia } from "./useAsabaComposerMedia";

type Props = {
  media: ReturnType<typeof useAsabaComposerMedia>;
  busy: boolean;
  listening: boolean;
  input: string;
  onInput: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onVoice: () => void;
};

export function AsabaComposer({ media, busy, listening, input, onInput, onSend, onCancel, onVoice }: Props) {
  return (
    <div className={`asaba-v2-composer-wrap${media.over ? " asaba-v2-composer-drop" : ""}`}>
      {media.over && <span className="asaba-v2-composer-drop-label" role="status">松开即可加入附件（最多 5 个）</span>}
      {media.files.length > 0 && (
        <div className="asaba-v2-attachment-bar">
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
        <Button size="small" variant="ghost" disabled={busy || media.full} onClick={() => void media.pick()}>📎 附件</Button>
        {media.captureAvailable && <Button size="small" variant="ghost" title="也可在目标窗口按 Ctrl+Shift+A"
          disabled={busy || media.full || media.capturing} onClick={() => void media.capture()}>
          {media.capturing ? "正在截图…" : "📷 看当前屏"}
        </Button>}
        <textarea rows={1} className="asaba-v2-input" value={input} disabled={busy} onChange={(event) => onInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSend();
            }
          }}
          placeholder="问浅羽，也可以拖入文件或图片…（Enter 发送，Shift+Enter 换行）" />
        <Button size="small" variant={listening ? "primary" : "ghost"} disabled={busy} onClick={onVoice}>
          {listening ? "⏹ 停止听写" : "🎙 语音"}
        </Button>
        {busy ? <Button size="small" variant="secondary" onClick={onCancel}>停止</Button>
          : <Button size="small" variant="primary" disabled={!input.trim() || media.capturing} onClick={onSend}>发送</Button>}
      </div>
    </div>
  );
}
