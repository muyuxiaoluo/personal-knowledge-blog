import { useEffect, useRef, useState } from "react";
import { Button } from "../DesktopControls";
import type { useAsabaComposerMedia } from "./useAsabaComposerMedia";

export function AsabaComposerMenu({ media, busy, focusInput }: {
  media: ReturnType<typeof useAsabaComposerMedia>; busy: boolean; focusInput: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); focusInput(); }
      if (event.key === "Tab") setOpen(false);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", key); };
  }, [open, focusInput]);
  async function select(action: () => Promise<void>) {
    setOpen(false);
    await action();
    focusInput();
  }
  return (
    <div className="asaba-v2-composer-add" ref={root}>
      <Button size="small" variant="ghost" iconOnly aria-label="添加附件或文件夹"
        title="添加文件、文件夹或截图" aria-haspopup="menu" aria-expanded={open}
        disabled={busy || media.mounting} onClick={() => setOpen((value) => !value)}>+</Button>
      {open && <div ref={menu} role="menu" aria-label="添加文件、文件夹或截图" className="asaba-v2-composer-menu">
        <Button variant="ghost" size="small" role="menuitem" disabled={media.full}
          onClick={() => void select(media.pick)}>📎 添加文件 / 图片{media.full ? "（已满 5 个）" : ""}</Button>
        <Button variant="ghost" size="small" role="menuitem" disabled={media.folderFull} onClick={() => void select(media.pickFolder)}>
          📁 挂载只读文件夹{media.folderFull ? "（已满 5 个）" : ""}
        </Button>
        {media.captureAvailable && <Button variant="ghost" size="small" role="menuitem" disabled={media.full || media.capturing}
          onClick={() => void select(media.capture)}>📷 {media.capturing ? "正在截图…" : "截取当前屏"}<small>Ctrl+Shift+A</small></Button>}
      </div>}
      {(media.capturing || media.mounting) && <span className="asaba-v2-composer-media-status" role="status">{media.capturing ? "正在截图…" : "正在挂载…"}</span>}
    </div>
  );
}
