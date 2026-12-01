import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { AttachmentRepository } from "../../app/data/attachment-repository";
import { Button } from "../DesktopControls";

type ImageSource = { src: string; alt?: string };
type Preview = ImageSource & { attachmentId?: string };
export const transparentEditorPixel = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";

export function AsabaImageLightbox({ image, status, enlarge = false, onClose }: {
  image: ImageSource | null;
  status?: string;
  enlarge?: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const open = Boolean(image);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [open]);

  if (!image) return null;
  return (
    <dialog ref={dialog} className="asaba-image-lightbox" data-enlarge={enlarge || undefined} role="dialog" aria-modal="true" aria-label="图片预览"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="asaba-image-lightbox-bar">
        {status && <span role="status">{status}</span>}
        <Button size="small" variant="secondary" iconOnly aria-label="关闭图片预览" onClick={onClose}>×</Button>
      </div>
      <div className="asaba-image-lightbox-scroll" tabIndex={0} aria-label="滚动查看图片">
        <img src={image.src} alt={image.alt || "笔记图片"} draggable={false} />
      </div>
    </dialog>
  );
}

export function useAsabaImageLightbox(repository: AttachmentRepository) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [original, setOriginal] = useState<{ preview: Preview; src?: string } | null>(null);
  useEffect(() => {
    if (!preview?.attachmentId) return;
    let active = true;
    let url: string | undefined;
    void repository.read(preview.attachmentId, true).then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setOriginal({ preview, src: url });
    }).catch(() => {
      if (active) setOriginal({ preview });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [preview, repository]);

  function openImage(event: MouseEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || !target.getAttribute("src") || target.src === transparentEditorPixel) return;
    event.preventDefault();
    event.stopPropagation();
    setOriginal(null);
    setPreview({ src: target.currentSrc || target.src, alt: target.alt, attachmentId: target.dataset.attachmentId });
  }

  const status = preview?.attachmentId
    ? original?.preview !== preview ? "正在读取原图…" : original.src ? undefined : "原图暂时不可用，当前显示缩略图。"
    : undefined;
  return {
    image: original?.preview === preview && original?.src ? { src: original.src, alt: preview?.alt } : preview,
    status,
    openImage,
    closeImage: () => { setPreview(null); setOriginal(null); },
  };
}
