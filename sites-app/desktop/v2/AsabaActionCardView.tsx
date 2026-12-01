import { lazy, Suspense, useState } from "react";
import type { AsabaActionCard, AsabaActionEdits } from "../../app/asaba-agent-types";
import type { ProjectWorkspaceKind } from "../../app/project-types";
import { Button, SelectMenu } from "../DesktopControls";
import { asabaCategoryLabels, asabaCategoryOptions, isAsabaNoteCategory, splitAsabaNoteTags, type AsabaNoteView } from "./asabaNoteTaxonomy";
import { workspaceKindLabels, workspaceKindOptions } from "./asabaProjectList";
import { cleanCheckpointText } from "./asabaProjectText";

type Props = {
  card: AsabaActionCard;
  confirming: boolean;
  compact?: boolean;
  onConfirm: (actionId: string, edited?: AsabaActionEdits) => void | Promise<void>;
  onOpenProjects?: () => void;
};

const AsabaCuratedPicksCard = lazy(() => import("./AsabaCuratedPicksCard"));
const AsabaVisualGalleryCard = lazy(() => import("./AsabaVisualGalleryCard"));
const AsabaMcpActionCard = lazy(() => import("./AsabaMcpActionCard"));

function ProfileProposalCard({ card, confirming, onConfirm }: Pick<Props, "confirming" | "onConfirm"> & {
  card: Extract<AsabaActionCard, { type: "profile_proposal" }>;
}) {
  const [editing, setEditing] = useState(false);
  const [markdown, setMarkdown] = useState(card.markdown);
  const edited = markdown !== card.markdown;
  const overLimit = edited && new TextEncoder().encode(markdown).byteLength > 32 * 1024;
  return (
    <article className="asaba-v2-card asaba-v2-action-card" data-kind="profile">
      <header className="asaba-v2-card-head">
        <span className="asaba-v2-pill">更新个人档案</span>
      </header>
      <div className="asaba-v2-card-body">
        <p className="asaba-v2-card-summary">{card.summary}</p>
        {editing && !card.confirmed ? (
          <label className="asaba-v2-field">
            <span>完整个人档案</span>
            <textarea rows={6} value={markdown} disabled={confirming} onChange={(event) => setMarkdown(event.target.value)} />
            {overLimit && <span role="alert">个人档案不能超过 32 KiB。</span>}
          </label>
        ) : (
          <details>
            <summary>查看档案草稿</summary>
            <p className="asaba-v2-prewrap" style={{ maxHeight: "12rem", overflow: "auto" }}>{card.confirmed ? card.markdown : markdown}</p>
          </details>
        )}
      </div>
      <footer className="asaba-v2-card-actions">
        {card.confirmed ? <span className="asaba-v2-confirmed-badge">已写入个人档案</span> : (
          <>
            <Button size="small" variant="primary" disabled={confirming || overLimit || !markdown.trim()}
              onClick={() => void onConfirm(card.id, edited ? { markdown } : undefined)}>
              {confirming ? "正在写入…" : "确认写入档案"}
            </Button>
            <Button size="small" variant="ghost" disabled={confirming} onClick={() => setEditing((value) => !value)}>
              {editing ? "收起编辑" : "微调"}
            </Button>
          </>
        )}
      </footer>
    </article>
  );
}

export function AsabaActionCardView({ card, confirming, compact = false, onConfirm, onOpenProjects }: Props) {
  const [editing, setEditing] = useState(false);
  const [projectTitle, setProjectTitle] = useState(
    card.type === "project_proposal" && "projectTitle" in card.payload ? card.payload.projectTitle ?? "" : "",
  );
  const [outcome, setOutcome] = useState(
    card.type === "project_proposal" && "outcome" in card.payload ? card.payload.outcome ?? "" : "",
  );
  const [workspaceKind, setWorkspaceKind] = useState<ProjectWorkspaceKind>(
    card.type === "project_proposal" && card.payload.mode === "new_project" ? card.payload.workspaceKind ?? "goal" : "goal",
  );
  const [actionTitle, setActionTitle] = useState(
    card.type === "project_proposal" && "actionTitle" in card.payload ? card.payload.actionTitle ?? "" : "",
  );
  const [checkpoint, setCheckpoint] = useState(
    card.type === "project_proposal" && card.payload.mode === "update_checkpoint" ? cleanCheckpointText(card.payload.checkpoint) : "",
  );
  const [noteTitle, setNoteTitle] = useState(card.type === "note_proposal" ? card.title : "");
  const [noteBody, setNoteBody] = useState(card.type === "note_proposal" ? card.markdown : "");
  const [noteCategory, setNoteCategory] = useState<AsabaNoteView>(card.type === "note_proposal" ? card.category ?? "unclassified" : "unclassified");
  const [noteTags, setNoteTags] = useState(card.type === "note_proposal" ? card.tags?.join("，") ?? "" : "");
  const [taskBrief, setTaskBrief] = useState(card.type === "worker_dispatch" ? card.taskBrief : "");

  if (card.type === "profile_proposal") {
    return <ProfileProposalCard card={card} confirming={confirming} onConfirm={onConfirm} />;
  }
  if (card.type === "mcp_tool_call") {
    return <Suspense fallback={null}><AsabaMcpActionCard card={card} confirming={confirming} onConfirm={onConfirm} /></Suspense>;
  }

  if (card.type === "project_proposal") {
    const { id, payload } = card;
    const isNew = payload.mode === "new_project";
    const isCheckpoint = payload.mode === "update_checkpoint";
    const isUpdate = payload.mode === "update_project";
    const editingProject = editing && !card.confirmed;
    const kind = payload.mode === "new_project" && !editingProject ? payload.workspaceKind ?? "goal" : workspaceKind;
    const checkpointLabel = payload.mode === "update_checkpoint" && payload.markChecked ? "记录巡检结论" : "更新项目断点";
    const milestones = isNew ? payload.milestones ?? [] : isUpdate ? payload.addMilestones ?? [] : [];
    const boundFolders = isNew ? payload.boundFolders ?? (payload.boundFolder ? [payload.boundFolder] : []) : [];
    function confirmProject() {
      let edits: AsabaActionEdits | undefined;
      if (editing) {
        const optionalAction = actionTitle.trim() || null;
        if (isCheckpoint) edits = { checkpoint: checkpoint.trim(), actionTitle: optionalAction };
        else if (isNew) edits = { projectTitle: projectTitle.trim() || undefined, outcome: outcome.trim() || undefined, workspaceKind, actionTitle: optionalAction };
        else if (isUpdate) edits = {
          projectTitle: projectTitle.trim() || undefined,
          outcome: outcome.trim() || undefined,
        };
        else edits = { actionTitle: actionTitle.trim() };
      }
      void onConfirm(id, edits);
    }
    return (
      <article className="asaba-v2-card asaba-v2-action-card" data-kind="project">
        <header className="asaba-v2-card-head">
          <span className="asaba-v2-pill">{isUpdate ? "修改项目建议" : isCheckpoint ? checkpointLabel : isNew ? `立项建议 · ${workspaceKindLabels[kind]}` : "新增行动"}</span>
          <span className="asaba-v2-card-meta">{card.confirmed ? "已写入项目库" : "一键轻确认"}</span>
        </header>

        {editingProject ? (
          <div className="asaba-v2-inline-form">
            {(isNew || isUpdate) && (
              <>
                <label className="asaba-v2-field">
                  <span>项目名称</span>
                  <input value={projectTitle} maxLength={160} onChange={(e) => setProjectTitle(e.target.value)} />
                </label>
                {isNew && <SelectMenu label="项目形态" value={workspaceKind} options={workspaceKindOptions}
                  onChange={(value) => setWorkspaceKind(value as ProjectWorkspaceKind)} />}
                <label className="asaba-v2-field">
                  <span>预期结果</span>
                  <textarea rows={2} value={outcome} maxLength={1200} onChange={(e) => setOutcome(e.target.value)} />
                </label>
              </>
            )}
            {isCheckpoint && (
              <label className="asaba-v2-field">
                <span>{checkpointLabel}</span>
                <textarea rows={3} value={checkpoint} maxLength={400} onChange={(event) => setCheckpoint(event.target.value)} />
              </label>
            )}
            {!isUpdate && <label className="asaba-v2-field">
              <span>{isCheckpoint ? "顺带添加行动（可选）" : isNew ? "第一步行动（可选）" : "行动名称"}</span>
              <input value={actionTitle} maxLength={160} onChange={(e) => setActionTitle(e.target.value)} />
            </label>}
          </div>
        ) : (
          <div className="asaba-v2-card-body">
            {!isCheckpoint && <h4 className="asaba-v2-card-title">{card.title}</h4>}
            <p className="asaba-v2-card-summary">{isCheckpoint ? cleanCheckpointText(card.summary) : card.summary}</p>
            {isUpdate && payload.workspaceKind && <p>项目形态改为「{workspaceKindLabels[payload.workspaceKind]}」</p>}
            {(isUpdate || kind === "goal") && milestones.length > 0 && (
              <div className="asaba-v2-soft-box">
                <span className="asaba-v2-soft-label">{isUpdate ? "追加阶段" : "建议路线"}</span>
                <p>{milestones.join(" → ")}</p>
              </div>
            )}
            {(isNew || isCheckpoint) && payload.actionTitle && (
              <div className="asaba-v2-soft-box">
                <span className="asaba-v2-soft-label">{isCheckpoint ? "顺带添加行动" : "第一步"}</span>
                <p>{payload.actionTitle}</p>
              </div>
            )}
          </div>
        )}

        {boundFolders.map((path) => <div key={path} className="asaba-v2-bound-folder">📁 同时绑定本地目录：<span>{path}</span></div>)}
        <footer className="asaba-v2-card-actions">
          {card.confirmed ? (
            <>
              <span className="asaba-v2-confirmed-badge">✓ 已加入「项目与行动」</span>
              {onOpenProjects && (
                <Button size="small" variant="ghost" onClick={onOpenProjects}>
                  查看项目栏
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                size="small"
                variant="primary"
                disabled={confirming || (isCheckpoint && editing && !checkpoint.trim())
                  || (isUpdate && editing && Boolean((payload.projectTitle && !projectTitle.trim()) || (payload.outcome && !outcome.trim())))}
                onClick={confirmProject}
              >
                {confirming ? "正在写入…" : isCheckpoint || isUpdate ? "一键确认写入" : isNew ? "一键加入「项目与行动」" : "一键加入行动"}
              </Button>
              {!compact && (
                <Button size="small" variant="ghost" disabled={confirming} onClick={() => setEditing((v) => !v)}>
                  {editing ? "收起微调" : "微调内容"}
                </Button>
              )}
            </>
          )}
        </footer>
      </article>
    );
  }

  if (card.type === "note_proposal") {
    return (
      <article className="asaba-v2-card asaba-v2-action-card" data-kind="note">
        <header className="asaba-v2-card-head">
          <span className="asaba-v2-pill">笔记草稿</span>
          <span className="asaba-v2-card-meta">{card.confirmed ? "已保存" : "一键保存"}</span>
        </header>
        {editing && !card.confirmed ? (
          <div className="asaba-v2-inline-form">
            <label className="asaba-v2-field">
              <span>标题</span>
              <input value={noteTitle} maxLength={160} onChange={(e) => setNoteTitle(e.target.value)} />
            </label>
            <label className="asaba-v2-field">
              <span>正文</span>
              <textarea rows={4} value={noteBody} maxLength={4000} onChange={(e) => setNoteBody(e.target.value)} />
            </label>
            <div className="asaba-v2-field">
              <span>主分类</span>
              <SelectMenu label="主分类" value={noteCategory} options={asabaCategoryOptions}
                onChange={(value) => setNoteCategory(isAsabaNoteCategory(value) ? value : "unclassified")} />
            </div>
            <label className="asaba-v2-field">
              <span>标签</span>
              <input value={noteTags} maxLength={150} onChange={(event) => setNoteTags(event.target.value)} placeholder="多个标签用逗号分隔" />
            </label>
          </div>
        ) : (
          <div className="asaba-v2-card-body">
            <h4 className="asaba-v2-card-title">{card.title}</h4>
            <p className="asaba-v2-card-summary asaba-v2-prewrap">{card.markdown}</p>
            <div className="asaba-v2-card-actions">
              <span className="asaba-v2-pill">{asabaCategoryLabels[card.category ?? "unclassified"]}</span>
              {card.tags?.map((tag) => <span className="asaba-v2-pill" key={tag}>{tag}</span>)}
            </div>
          </div>
        )}
        <footer className="asaba-v2-card-actions">
          {card.confirmed ? (
            <span className="asaba-v2-confirmed-badge">✓ 已存入本地笔记</span>
          ) : (
            <>
              <Button
                size="small"
                variant="primary"
                disabled={confirming || (editing && (!noteTitle.trim() || !noteBody.trim()))}
                onClick={() =>
                  void onConfirm(
                    card.id,
                    editing ? {
                      title: noteTitle.trim(), markdown: noteBody.trim(),
                      category: noteCategory === "unclassified" ? null : noteCategory,
                      tags: splitAsabaNoteTags(noteTags, card.tags, 4),
                    } : undefined,
                  )
                }
              >
                {confirming ? "正在保存…" : "一键保存到笔记"}
              </Button>
              {!compact && (
                <Button size="small" variant="ghost" disabled={confirming} onClick={() => setEditing((v) => !v)}>
                  {editing ? "收起编辑" : "微调内容"}
                </Button>
              )}
            </>
          )}
        </footer>
      </article>
    );
  }

  if (card.type === "visual_gallery" || card.type === "curated_picks") {
    return <Suspense fallback={<p role="status">正在打开参考资料…</p>}>
      {card.type === "visual_gallery" ? <AsabaVisualGalleryCard card={card} />
        : <AsabaCuratedPicksCard card={card} compact={compact} confirming={confirming} onConfirm={onConfirm} />}
    </Suspense>;
  }

  if (card.type === "worker_dispatch") {
    return (
      <article className="asaba-v2-card asaba-v2-action-card" data-kind="worker">
        <header className="asaba-v2-card-head">
          <span className="asaba-v2-pill">Codex 后台派单</span>
          <span className="asaba-v2-card-meta">{card.confirmed ? "已派发执行" : "隔离副本执行 · 需轻确认"}</span>
        </header>
        <div className="asaba-v2-card-body">
          <h4 className="asaba-v2-card-title">{card.title}</h4>
          <div className="asaba-v2-soft-box">
            <span className="asaba-v2-soft-label">目标仓库</span>
            <code className="asaba-v2-code-line">{card.repository}</code>
          </div>
          {editing && !card.confirmed ? (
            <label className="asaba-v2-field">
              <span>任务说明</span>
              <textarea rows={3} value={taskBrief} maxLength={4000} onChange={(e) => setTaskBrief(e.target.value)} />
            </label>
          ) : (
            <p className="asaba-v2-card-summary asaba-v2-prewrap">{card.taskBrief}</p>
          )}
        </div>
        <footer className="asaba-v2-card-actions">
          {card.confirmed ? (
            <span className="asaba-v2-confirmed-badge">✓ 已交由 Codex 后台处理</span>
          ) : (
            <>
              <Button
                size="small"
                variant="primary"
                disabled={confirming}
                onClick={() => void onConfirm(card.id, editing ? { taskBrief: taskBrief.trim() } : undefined)}
              >
                {confirming ? "正在启动…" : "确认派给 Codex 执行"}
              </Button>
              {!compact && (
                <Button size="small" variant="ghost" disabled={confirming} onClick={() => setEditing((v) => !v)}>
                  {editing ? "收起修改" : "补充要求"}
                </Button>
              )}
            </>
          )}
        </footer>
      </article>
    );
  }

  // worker_result
  return (
    <article className="asaba-v2-card asaba-v2-action-card" data-kind="result">
      <header className="asaba-v2-card-head">
        <span className="asaba-v2-pill">Codex 执行结果</span>
        <span className="asaba-v2-card-meta">{card.applied ? "已应用" : "副本待验收"}</span>
      </header>
      <div className="asaba-v2-card-body">
        <p className="asaba-v2-card-summary asaba-v2-prewrap">{card.summary}</p>
        {card.diffPreview && (
          <details className="asaba-v2-diff-details">
            <summary>展开代码 Diff 预览</summary>
            <pre className="asaba-v2-diff-pre">{card.diffPreview}</pre>
          </details>
        )}
      </div>
    </article>
  );
}
