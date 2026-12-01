import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useRef, useState } from "react";
import { companionApi } from "../companionApi";
import { Button } from "../DesktopControls";
import { MAX_MOUNTED_FOLDERS, mergeMountedFolders } from "./asabaFolderMounts";

export function AsabaProjectFolders({ projectId, folders, maintenance, agentBusy, onChange, onBusy, onAsk, onCodex, onNotice }: {
  projectId: string;
  folders: string[] | undefined;
  maintenance: boolean;
  agentBusy: boolean;
  onChange: (folders: string[]) => void;
  onBusy: (busy: boolean) => void;
  onAsk: () => void;
  onCodex: () => void;
  onNotice: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const request = useRef(false);
  const desktop = isTauri();

  async function change(remove?: string) {
    if (!folders || request.current) return;
    request.current = true;
    setBusy(true);
    onBusy(true);
    try {
      let next: string[];
      if (remove !== undefined) {
        next = folders.filter((folder) => folder !== remove);
      } else {
        const picked = await open({ directory: true, multiple: true, title: "选择项目本地文件夹" });
        if (!picked) return;
        next = mergeMountedFolders(folders, Array.isArray(picked) ? picked : [picked], /Windows/i.test(navigator.userAgent));
      }
      onChange(await companionApi.bindRepositories(projectId, next));
      onNotice(remove === undefined ? "项目文件夹已绑定。" : "项目文件夹已移除。");
    } catch (error) {
      onNotice(error instanceof Error ? error.message : typeof error === "string" ? error : "无法更新项目文件夹。");
    } finally {
      request.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  return <section className="asaba-v2-card asaba-v2-detail-group">
    <h2 className="asaba-v2-card-title">{maintenance ? "本地代码目录" : "本地文件夹"}</h2>
    {folders?.length ? <ul className="asaba-v2-project-doc-list">
      {folders.map((path) => <li key={path}>
        <span className="asaba-v2-folder-path" title={path}>{path}</span>
        <Button size="small" variant="ghost" disabled={busy} aria-label={`移除 ${path}`} onClick={() => void change(path)}>移除</Button>
      </li>)}
    </ul> : <p className="asaba-v2-folder-path">{desktop && !folders ? "正在读取绑定…" : "尚未绑定"}</p>}
    <div className="asaba-v2-card-actions">
      <Button size="small" disabled={!desktop || !folders || busy || folders.length >= MAX_MOUNTED_FOLDERS} onClick={() => void change()}>+ 添加文件夹</Button>
      {!!folders?.length && <>
        <Button size="small" variant="ghost" disabled={agentBusy || busy} onClick={onAsk}>让浅羽读文件夹分析</Button>
        {maintenance && <Button size="small" variant="ghost" disabled={agentBusy} onClick={onCodex}>让 Codex 改功能</Button>}
      </>}
    </div>
  </section>;
}
