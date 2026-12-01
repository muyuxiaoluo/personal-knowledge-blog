import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "../DesktopControls";
import { asabaProjectDocsApi, projectDocError, projectDocName } from "./asabaProjectDocsApi";

const MarkdownDocument = lazy(async () => ({ default: (await import("../MarkdownDocument")).MarkdownDocument }));
const modifiedDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export function AsabaProjectDocReader({ projectId, path, onClose }: {
  projectId: string;
  path: string;
  onClose: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof asabaProjectDocsApi.read>>>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void asabaProjectDocsApi.read(projectId, path).then((result) => { if (active) setDoc(result); })
      .catch((reason) => {
        if (active) {
          setDoc(undefined);
          setError(projectDocError(reason, "无法读取目录文档。"));
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, path, refresh]);

  return <section className="asaba-v2-section asaba-v2-project-detail-view asaba-v2-project-doc-reader" aria-label="项目目录文档阅读">
    <header className="asaba-v2-page-head">
      <div>
        <Button size="small" variant="ghost" onClick={onClose}>← 返回项目详情</Button>
        <h1>{doc?.name ?? projectDocName(path)}</h1>
        <p>{path}</p>
        {doc && <p>最后修改 {doc.modifiedAt ? <time dateTime={doc.modifiedAt}>{modifiedDate.format(new Date(doc.modifiedAt))}</time> : "时间未知"}</p>}
      </div>
      <Button size="small" variant="secondary" disabled={loading} onClick={() => setRefresh((n) => n + 1)}>↻ 刷新内容</Button>
    </header>
    <div className="asaba-v2-project-doc-content" aria-busy={loading}>
      {error ? <p role="alert">{error}</p> : doc ? <article className="asaba-note-document">
        <Suspense fallback={<p role="status">正在渲染文档…</p>}>
          <MarkdownDocument body={doc.content} localReadOnly />
        </Suspense>
      </article> : <p role="status">正在读取文档…</p>}
    </div>
  </section>;
}
