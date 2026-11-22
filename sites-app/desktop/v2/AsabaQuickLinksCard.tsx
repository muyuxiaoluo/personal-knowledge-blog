import { useRef, useState, type FormEvent, type PointerEvent } from "react";
import { inferQuickLinkCategory, type QuickLink, type ToolArea } from "../../app/workspace-preferences";
import { Button, SelectMenu } from "../DesktopControls";
import { AsabaQuickLinkIcon } from "./AsabaQuickLinkIcon";
import { displayQuickLinkArea, moveQuickLink, orderedQuickLinks, quickLinkAreas } from "./asabaQuickLinks";

type Props = {
  links: QuickLink[];
  onOpen: (link: QuickLink) => void;
  onSave: (links: QuickLink[]) => Promise<void>;
  onNotice: (message: string) => void;
};

export default function AsabaQuickLinksCard({ links, onOpen, onSave, onNotice }: Props) {
  const [title, setTitle] = useState("");
  const [address, setAddress] = useState("");
  const [area, setArea] = useState<ToolArea>("web");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const drag = useRef<{ id: string; x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: "before" | "after" } | null>(null);
  const ordered = orderedQuickLinks(links);
  const groups = quickLinkAreas.map((group) => ({
    ...group, links: ordered.filter((link) => displayQuickLinkArea(link.area) === group.value),
  })).filter((group) => group.links.length);
  const displayed = groups.flatMap((group) => group.links);

  async function commit(next: QuickLink[]) {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      await onSave(next);
      return true;
    } catch (error) {
      onNotice(error instanceof Error ? error.message : "无法保存快捷入口。");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function addLink(event: FormEvent) {
    event.preventDefault();
    const name = title.trim();
    const raw = address.trim();
    if (!name || !raw) return;
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error();
    } catch {
      onNotice("请输入有效的 HTTP 或 HTTPS 网址。");
      return;
    }
    const next: QuickLink = {
      id: `link-${crypto.randomUUID()}`, title: name, url: url.href, category: inferQuickLinkCategory(url.href),
      area, openMode: area === "entertainment" ? "internal" : "external", allowInsecureHttp: url.protocol === "http:",
      pinned: true, order: (ordered.at(-1)?.order ?? -1) + 1,
    };
    if (await commit([...ordered, next])) {
      setTitle("");
      setAddress("");
    }
  }

  function move(id: string, targetId: string, position: "before" | "after") {
    const next = moveQuickLink(links, id, targetId, position);
    if (next) void commit(next);
  }

  function startDrag(event: PointerEvent<HTMLLIElement>, id: string) {
    if (savingRef.current || event.pointerType !== "mouse" || event.button !== 0
      || (event.target instanceof Element && event.target.closest("button"))) return;
    drag.current = { id, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function targetAt(event: PointerEvent<HTMLLIElement>) {
    const origin = drag.current;
    if (!origin || Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 6) return null;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-quick-link-id]");
    const id = row?.dataset.quickLinkId;
    if (!row || !id || id === origin.id) return null;
    const rect = row.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    return { id, position } as const;
  }

  function finishDrag() {
    drag.current = null;
    setDropTarget(null);
  }

  return (
    <article className="asaba-v2-card asaba-v2-sensor-card">
      <h2 className="asaba-v2-card-title">快捷入口</h2>
      {groups.map((group) => (
        <section key={group.value} className="asaba-v2-link-group" aria-label={group.label}>
          <h3>{group.label}</h3>
          <ul className="asaba-v2-links-grid">
            {group.links.map((link) => {
              const index = displayed.indexOf(link);
              const before = displayed[index - 1];
              const after = displayed[index + 1];
              return (
                <li key={link.id} className="asaba-v2-link-tile" data-quick-link-id={link.id}
                  data-drop={dropTarget?.id === link.id ? dropTarget.position : undefined}
                  onPointerDown={(event) => startDrag(event, link.id)}
                  onPointerMove={(event) => {
                    if (!drag.current) return;
                    const target = targetAt(event);
                    if (dropTarget?.id !== target?.id || dropTarget?.position !== target?.position) setDropTarget(target);
                  }}
                  onPointerUp={(event) => {
                    const target = targetAt(event);
                    if (drag.current && target) move(drag.current.id, target.id, target.position);
                    finishDrag();
                  }}
                  onLostPointerCapture={finishDrag}>
                  <AsabaQuickLinkIcon link={link} />
                  <div className="asaba-v2-link-info"><strong title={link.title}>{link.title}</strong></div>
                  <div className="asaba-v2-link-ops">
                    <Button size="small" variant="secondary" onClick={() => onOpen(link)}>打开</Button>
                    <Button size="small" variant="ghost" disabled={saving} aria-pressed={link.pinned}
                      onClick={() => void commit(links.map((item) => item.id === link.id ? { ...item, pinned: !item.pinned } : item))}>
                      {link.pinned ? "取消置顶" : "置顶"}
                    </Button>
                    <Button size="small" variant="ghost" iconOnly title="上移" aria-label={`上移 ${link.title}`} disabled={saving || !before}
                      onClick={() => before && move(link.id, before.id, "before")}>↑</Button>
                    <Button size="small" variant="ghost" iconOnly title="下移" aria-label={`下移 ${link.title}`} disabled={saving || !after}
                      onClick={() => after && move(link.id, after.id, "after")}>↓</Button>
                    <Button size="small" variant="ghost" iconOnly aria-label={`删除 ${link.title}`} disabled={saving}
                      onClick={() => void commit(links.filter((item) => item.id !== link.id))}>×</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <form className="asaba-v2-add-link-row" onSubmit={(event) => void addLink(event)}>
        <input aria-label="网址名称" placeholder="名称" value={title} onChange={(event) => setTitle(event.target.value)} required />
        <input aria-label="网址" placeholder="网址（https://…）" value={address} onChange={(event) => setAddress(event.target.value)} required />
        <SelectMenu label="入口分区" value={area} options={[...quickLinkAreas]} onChange={(value) => setArea(value as ToolArea)} />
        <Button size="small" variant="primary" type="submit" disabled={saving || !title.trim() || !address.trim()}>添加入口</Button>
      </form>
    </article>
  );
}
