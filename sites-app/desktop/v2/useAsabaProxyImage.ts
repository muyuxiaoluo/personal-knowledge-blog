import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../integrationApi";

const supported = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const cache = new Map<string, { blob: Blob; until: number }>();
const pending = new Map<string, Promise<Blob>>();
const cacheBytes = 8 * 1024 * 1024;
const maxImageBytes = 2 * 1024 * 1024;
let size = 0;

function readImage(url: string) {
  const cached = cache.get(url);
  if (cached) {
    cache.delete(url);
    if (cached.until > Date.now()) {
      cache.set(url, cached);
      return Promise.resolve(cached.blob);
    }
    size -= cached.blob.size;
  }
  const running = pending.get(url);
  if (running) return running;
  const request = desktopApi.imageSearch.fetch(url).then(({ mime, dataBase64 }) => {
    if (!supported.has(mime) || dataBase64.length > Math.ceil(maxImageBytes / 3) * 4) throw new Error("图片格式无效。");
    const decoded = atob(dataBase64);
    if (!decoded.length || decoded.length > maxImageBytes) throw new Error("图片大小无效。");
    const bytes = Uint8Array.from(decoded, (value) => value.charCodeAt(0));
    const blob = new Blob([bytes], { type: mime });
    while (cache.size >= 24 || size + blob.size > cacheBytes) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      size -= cache.get(first)!.blob.size;
      cache.delete(first);
    }
    cache.set(url, { blob, until: Date.now() + 60_000 });
    size += blob.size;
    return blob;
  }).finally(() => pending.delete(url));
  pending.set(url, request);
  return request;
}

type ImageState = { request: { url?: string }; src?: string; failed?: boolean };

export function useAsabaProxyImage(url: string | undefined) {
  const request = useMemo(() => ({ url }), [url]);
  const [image, setImage] = useState<ImageState>();
  useEffect(() => {
    const { url } = request;
    if (!url) return;
    let active = true;
    let objectUrl: string | undefined;
    void readImage(url).then(async (blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      const probe = new Image();
      probe.src = objectUrl;
      await probe.decode();
      if (active) setImage({ request, src: objectUrl });
    }).catch(() => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
      }
      if (active) setImage({ request, failed: true });
    });
    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
      }
    };
  }, [request]);
  return image?.request === request ? image : undefined;
}
