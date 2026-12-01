import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { mountedDocLimit } from "../../app/data/project-mounted-docs";
import type { Project } from "../../app/project-types";
import { Button, IconButton } from "../DesktopControls";
import { asabaProjectDocsApi, projectDocError, projectDocName, type MountedProjectDoc } from "./asabaProjectDocsApi";
import { projectDocSyncPrompt } from "./asabaProjectList";

const emptyPaths: string[] = [];
const day = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });

function relativeModifiedAt(value: string | null) {
  if (!value) return "时间未知";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60_000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return day.format(new Date(value)).replace("/", "-");
}

type Props = {
  project: Project;
  checkpointAt: string;
  busy: boolean;
  agentBusy: boolean;
  canMount: boolean;
  onSave: (paths: string[], expectedUpdatedAt: string) => Promise<boolean>;
  onOpen: (path: string) => void;
  onChat: (prompt: string) => void;
};

export function AsabaProjectDocsSection({ project, checkpointAt, busy, agentBusy, canMount, onSave, onOpen, onChat }: Props) {
  const paths = project.mountedDocs ?? emptyPaths;
  const [statuses, setStatuses] = useState<MountedProjectDoc[]>([]);
  const [statusError, setStatusError] = useState("");
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!paths.length) return;
    let active = true;
    let reading = false;
    async function refresh() {
      if (document.hidden || reading) return;
      reading = true;
      try {
        const result = await asabaProjectDocsApi.status(project.id, paths);
        if (active) { setStatuses(result); setStatusError(""); }
      } catch (error) {
        if (active) {
          setStatuses([]);
          setStatusError(projectDocError(error, "无法读取目录文档状态。"));
        }
      } finally {
        reading = false;
      }
    }
    void refresh();
    const interval = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [project.id, paths]);

  const byPath = new Map(statuses.map((file) => [file.path, file]));
  const existing = paths.flatMap((path) => {
    const file = byPath.get(path);
    return file?.exists ? [file] : [];
  });
  const baseline = Date.parse(checkpointAt);
  const modifiedTime = (file: MountedProjectDoc) => file.modifiedAt ? Date.parse(file.modifiedAt) : Number.NEGATIVE_INFINITY;
  const updated = existing.filter((file) => modifiedTime(file) > baseline).sort((a, b) => modifiedTime(b) - modifiedTime(a));
  const disabled = agentBusy || busy || project.status === "completed";
  const sync = () => onChat(projectDocSyncPrompt(project, existing.map(({ path }) => path), updated.map(({ path }) => path)));

  return <section className="asaba-v2-card asaba-v2-detail-group">
    <div className="asaba-v2-card-head asaba-v2-project-docs-head">
      <div>
        <h2 className="asaba-v2-card-title">目录文档</h2>
        <span className="asaba-v2-card-meta">来自已绑定文件夹</span>
      </div>
      <Button size="small" variant="secondary" disabled={busy || !canMount} onClick={() => setEditing(true)}>+ 挂载文档</Button>
    </div>
    {updated.length > 0 && <div className="asaba-v2-project-doc-update">
      <span>📄「{updated[0].name}」有更新</span>
      <Button size="small" variant="secondary" wrap disabled={disabled} onClick={sync}>同步进度到断点</Button>
    </div>}
    {paths.length > 0 ? <ul className="asaba-v2-project-doc-list">
      {paths.map((path) => {
        const file = byPath.get(path);
        const name = file?.name ?? projectDocName(path);
        return <li key={path}>
          <Button className="asaba-v2-project-doc-link" title={path} size="small" variant="ghost"
            disabled={!file?.exists} onClick={() => onOpen(path)}><span>{file?.folderName ? `${file.folderName} · ` : ""}{name}</span></Button>
          {file && <span className="asaba-v2-card-meta" title={file.modifiedAt ?? undefined}>
            {file.exists ? relativeModifiedAt(file.modifiedAt) : "未找到"}
          </span>}
          <IconButton aria-label={`取消挂载 ${name}`} title="取消挂载" size="small" variant="ghost" disabled={busy}
            onClick={() => void onSave(paths.filter((item) => item !== path), project.updatedAt)}>×</IconButton>
        </li>;
      })}
    </ul> : <p className="asaba-v2-card-meta">暂无挂载文档</p>}
    {paths.length > 0 && statusError && <p role="status" className="asaba-v2-card-meta">{statusError}</p>}
    {existing.length > 0 && <div className="asaba-v2-card-actions">
      <Button size="small" variant="ghost" wrap disabled={disabled} onClick={sync}>让浅羽读挂载文档同步进度</Button>
    </div>}
    {editing && <ProjectDocsPicker projectId={project.id} paths={paths} expectedUpdatedAt={project.updatedAt}
      busy={busy} onSave={onSave} onClose={() => setEditing(false)} />}
  </section>;
}

function ProjectDocsPicker({ projectId, paths, expectedUpdatedAt, busy, onSave, onClose }: {
  projectId: string;
  paths: string[];
  expectedUpdatedAt: string;
  busy: boolean;
  onSave: Props["onSave"];
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [selected, setSelected] = useState(() => new Set(paths));
  const [original] = useState(() => ({ paths, updatedAt: expectedUpdatedAt }));
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Awaited<ReturnType<typeof asabaProjectDocsApi.list>>>();
  const [error, setError] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let active = true;
    void asabaProjectDocsApi.list(projectId).then((files) => { if (active) setResult(files); })
      .catch((reason) => { if (active) setError(projectDocError(reason, "无法列出目录中的 Markdown 文档。")); });
    return () => { active = false; };
  }, [projectId]);

  const candidates = result?.files ?? [];
  const found = new Set(candidates.map(({ path }) => path));
  const options = [
    ...candidates.map(({ path, name, folderName, size }) => ({ path, name, folderName, tooLarge: size > 1024 * 1024 })),
    ...original.paths.filter((path) => !found.has(path)).map((path) => ({ path, name: projectDocName(path), folderName: undefined, tooLarge: false })),
  ].filter(({ path, folderName }) => `${folderName ?? ""} ${path}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (await onSave([...selected], original.updatedAt)) onClose();
    else setSaveFailed(true);
  }

  return <dialog ref={dialog} className="asaba-v2-project-doc-picker" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(event) => void save(event)}>
      <h2 id={titleId}>挂载目录文档</h2>
      <label className="asaba-v2-field">筛选文件名
        <input type="search" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {error ? <p role="alert">{error}</p> : !result ? <p role="status">正在查找目录文档…</p> : <>
        {result.truncated && <p className="asaba-v2-card-meta">已达到目录扫描或列表上限。</p>}
        {options.length > 0 ? <ul className="asaba-v2-project-doc-options">
          {options.map(({ path, name, folderName, tooLarge }) => <li key={path}>
            <label title={path}>
              <input type="checkbox" checked={selected.has(path)}
                disabled={busy || (!selected.has(path) && (tooLarge || selected.size >= mountedDocLimit))}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(path);
                  else next.delete(path);
                  setSelected(next);
                }} />
              <span><strong>{folderName ? `${folderName} · ` : ""}{name}</strong><small>{path}{tooLarge ? " · 超过 1 MiB" : ""}</small></span>
            </label>
          </li>)}
        </ul> : <p role="status">暂无匹配的 Markdown 文件。</p>}
      </>}
      {saveFailed && <p role="alert">挂载保存失败，请关闭后重新打开再试。</p>}
      <footer className="asaba-v2-card-actions">
        <span className="asaba-v2-card-meta">已选 {selected.size} / {mountedDocLimit}</span>
        <Button size="small" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button size="small" variant="primary" type="submit" disabled={busy || !result}>保存挂载</Button>
      </footer>
    </form>
  </dialog>;
}
