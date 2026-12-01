import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "../DesktopControls";
import { AsabaImageLightbox } from "./AsabaImageLightbox";
import { useAsabaProxyImage } from "./useAsabaProxyImage";

export function AsabaProxyImage({ url, thumbnailUrl, alt, onError }: {
  url: string;
  thumbnailUrl?: string;
  alt: string;
  onError?: () => void;
}) {
  const thumbnail = thumbnailUrl && thumbnailUrl !== url ? thumbnailUrl : undefined;
  const [failedThumb, setFailedThumb] = useState<string>();
  const [enlarged, setEnlarged] = useState(false);
  const displayed = thumbnail && failedThumb !== thumbnail ? thumbnail : url;
  const image = useAsabaProxyImage(displayed);
  const original = useAsabaProxyImage(enlarged && displayed !== url ? url : undefined);
  const failed = useEffectEvent(() => onError?.());
  useEffect(() => {
    if (!image?.failed) return;
    if (displayed === thumbnail) setFailedThumb(thumbnail);
    else failed();
  }, [image, displayed, thumbnail]);

  if (image?.failed && displayed === url) return null;
  if (!image?.src) return <span className="asaba-proxy-image-skeleton" role="status" aria-label="正在加载参考图" />;
  return <>
    <Button className="asaba-proxy-image" variant="ghost" aria-label={`放大查看 ${alt}`} onClick={() => setEnlarged(true)}>
      <img src={image.src} alt={alt} draggable={false} />
    </Button>
    <AsabaImageLightbox enlarge image={enlarged ? { src: original?.src ?? image.src, alt } : null}
      status={enlarged && displayed !== url && !original?.src
        ? original?.failed ? "原图暂时不可用，当前显示缩略图。" : "正在读取原图…" : undefined}
      onClose={() => setEnlarged(false)} />
  </>;
}
