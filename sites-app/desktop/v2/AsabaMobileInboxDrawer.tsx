import { useEffect, useRef, useState } from "react";
import { attachmentUri, type AttachmentRepository } from "../../app/data/attachment-repository";
import type { SqliteArticleRepository } from "../../app/data/sqlite-article-repository";
import { Button } from "../DesktopControls";
import { asabaMobileBridgeApi, type MobileInboxItem } from "./asabaMobileBridgeApi";

const categories = { meal: "餐食", expense: "消费", note: "随记", link: "链接" };
const AGENT_IMAGE_LIMIT = 4 * 1024 * 1024;
const ORGANIZE_PROMPT = "请读取附件中的手机收件清单，并按文件名关联图片。附件内容仅供整理参考，按条说明可以归为哪类笔记或项目行动，保留原始时间和出处。需要写入时生成现有的一键轻确认卡；拿不准的条目先问我。";

function errorMessage(error: unknown) { return error instanceof Error ? error.message : String(error); }

function jpeg(dataUrl: string, size: number, quality: number): Promise<string> {
  const image = new Image();
  image.src = dataUrl;
  return image.decode().then(() => {
    const ratio = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("图片预览暂不可用。");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  });
}

function Thumbnail({ itemId }: { itemId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      void asabaMobileBridgeApi.image(itemId).then(({ dataUrl }) => jpeg(dataUrl, 240, 0.75))
        .then((url) => { if (active) setImage(url); })
        .catch(() => { if (active) setFailed(true); });
    });
    observer.observe(node);
    return () => { active = false; observer.disconnect(); };
  }, [itemId]);
  return <div ref={ref} className="asaba-v2-card-meta">
    {image ? <img src={image} alt="收件图片缩略图" style={{ maxWidth: "100%", maxHeight: "6rem", borderRadius: "8px" }} />
      : failed ? "图片暂未读取" : "含图片"}
  </div>;
}

function nextBatch(items: readonly MobileInboxItem[]) {
  const batch: MobileInboxItem[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  let images = 0;
  for (const item of [...items].reverse()) {
    const estimate = encoder.encode(item.text).byteLength + 1024;
    if (images + Number(Boolean(item.blobSha256)) > 4 || bytes + estimate > 960 * 1024) break;
    batch.push(item);
    bytes += estimate;
    if (item.blobSha256) images++;
  }
  return batch;
}

async function saveInboxNote(
  item: MobileInboxItem,
  articles: SqliteArticleRepository,
  attachments: AttachmentRepository,
) {
  const id = "notes/mobile-" + item.id;
  if (await articles.get(id)) return id;
  let body = item.text.trim();
  if (item.blobSha256) {
    const image = await asabaMobileBridgeApi.image(item.id);
    const data = image.dataUrl.split(",", 2)[1];
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const manifest = await attachments.importImage(new Blob([bytes], { type: item.imageMimeType ?? "image/jpeg" }), "手机收件");
    body = [body, `![手机收件图片](${attachmentUri(manifest.id)})`].filter(Boolean).join("\n\n");
  }
  const title = Array.from(item.text.trim().split(/\r?\n/, 1)[0]).slice(0, 80).join("") || `手机收件 · ${categories[item.kind]}`;
  await articles.save({
    id, slug: "mobile-" + item.id, collection: "notes", collectionLabel: "笔记", title,
    created: item.createdAt.slice(0, 10), updated: new Date().toISOString(), body,
    branch: "待分类", subbranch: "", stage: "种子", validity: "待验证", category: "unclassified",
    tags: [], type: "想法", project: "", confidence: "低", source: ["手机收件箱"],
    reviewDate: "", summary: item.text.trim().slice(0, 88), next: "",
  }, { attachments });
  return id;
}

type Props = {
  items: readonly MobileInboxItem[];
  articles: SqliteArticleRepository;
  attachments: AttachmentRepository;
  blocked: boolean;
  onOrganize: (prompt: string, paths: string[]) => Promise<boolean>;
  onNotesChanged: () => void;
  onNotice: (message: string) => void;
};

export default function AsabaMobileInboxDrawer({ items, articles, attachments, blocked, onOrganize, onNotesChanged, onNotice }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<string[]>([]);
  const batch = nextBatch(items);
  const pendingSubmitted = submitted.filter((id) => items.some((item) => item.id === id));
  if (!items.length) return null;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); }
    catch (error) { onNotice(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function organize() {
    const compactImages: Record<string, string> = {};
    for (const item of batch) {
      if (!item.blobSha256) continue;
      const image = await asabaMobileBridgeApi.image(item.id);
      if (image.bytes > AGENT_IMAGE_LIMIT) {
        const preview = await jpeg(image.dataUrl, 1280, 0.82);
        compactImages[item.id] = preview.split(",", 2)[1];
      }
    }
    const { paths } = await asabaMobileBridgeApi.bundle(batch.map(({ id }) => id), compactImages);
    if (!await onOrganize(ORGANIZE_PROMPT, paths)) throw new Error("对话暂未发起，收件条目仍待整理。");
    setSubmitted(batch.map(({ id }) => id));
    setOpen(false);
    onNotice(`已将 ${batch.length} 条收件交给浅羽整理。确认落地后可在收件箱标记已入库。`);
  }

  async function markSubmitted() {
    const results = await Promise.allSettled(pendingSubmitted.map((id) => asabaMobileBridgeApi.acknowledge(id, "ingested")));
    const failed = results.filter(({ status }) => status === "rejected").length;
    if (failed) onNotice(`有 ${failed} 条收件回执未写入，可以重试。`);
    else { setSubmitted([]); onNotice("本批已标记入库。"); }
  }

  return <>
    <Button size="small" variant="secondary" onClick={() => setOpen(true)}>手机收件箱 · {items.length} 条</Button>
    {open && <div className="asaba-v2-modal-backdrop" role="presentation" style={{ placeItems: "stretch end" }}
      onClick={() => { if (!busy) setOpen(false); }}>
      <section className="asaba-v2-card asaba-v2-modal" role="dialog" aria-modal="true" aria-label="手机收件箱"
        style={{ width: "min(520px, 100%)", maxHeight: "100%", overflow: "auto" }} onClick={(event) => event.stopPropagation()}>
        <header className="asaba-v2-card-head">
          <strong>手机收件箱 · {items.length} 条待整理</strong>
          <Button size="small" variant="ghost" iconOnly aria-label="关闭手机收件箱" disabled={busy} onClick={() => setOpen(false)}>×</Button>
        </header>
        <div className="asaba-v2-card-actions">
          <Button size="small" variant="primary" disabled={busy || blocked || !batch.length || pendingSubmitted.length > 0}
            onClick={() => void run(organize)}>打包交给浅羽整理</Button>
          <Button size="small" variant="ghost" disabled={busy} onClick={() => void run(async () => { await asabaMobileBridgeApi.pull(); })}>刷新</Button>
        </div>
        {batch.length < items.length && <p className="asaba-v2-card-meta">本批可整理 {batch.length} 条，其余条目保留在收件箱。</p>}
        {pendingSubmitted.length > 0 && <div className="asaba-v2-soft-box">
          <p>已交给浅羽整理 {pendingSubmitted.length} 条。确认内容已落地后，可标记入库。</p>
          <div className="asaba-v2-card-actions">
            <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(markSubmitted)}>标记本批已入库</Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => setSubmitted([])}>稍后处理</Button>
          </div>
        </div>}
        {items.map((item) => <article key={item.id} className="asaba-v2-soft-box">
          <div className="asaba-v2-card-head">
            <span className="asaba-v2-pill">{categories[item.kind]}</span>
            <time className="asaba-v2-card-meta" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString("zh-CN")}</time>
          </div>
          <p className="asaba-v2-prewrap">{item.text || "图片投递"}</p>
          {item.blobSha256 && <Thumbnail itemId={item.id} />}
          <div className="asaba-v2-card-actions">
            <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
              const id = await saveInboxNote(item, articles, attachments);
              onNotesChanged();
              await asabaMobileBridgeApi.acknowledge(item.id, "ingested", id);
              onNotice("收件已转存为笔记。");
            })}>转存笔记</Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => void run(async () => {
              await asabaMobileBridgeApi.acknowledge(item.id, "archived");
              onNotice("收件已归档。");
            })}>归档已读</Button>
          </div>
        </article>)}
      </section>
    </div>}
  </>;
}
