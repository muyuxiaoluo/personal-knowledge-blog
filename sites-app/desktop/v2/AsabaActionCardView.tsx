import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AsabaActionCard, AsabaActionEdits } from "../../app/asaba-agent-types";
import { Button } from "../DesktopControls";

type Props = {
  card: AsabaActionCard;
  confirming: boolean;
  compact?: boolean;
  onConfirm: (actionId: string, edited?: AsabaActionEdits) => void | Promise<void>;
  onOpenProjects?: () => void;
};

async function openExternalLink(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function AsabaActionCardView({ card, confirming, compact = false, onConfirm, onOpenProjects }: Props) {
  const [editing, setEditing] = useState(false);
  const [projectTitle, setProjectTitle] = useState(
    card.type === "project_proposal" && card.payload.mode === "new_project" ? card.payload.projectTitle : "",
  );
  const [outcome, setOutcome] = useState(
    card.type === "project_proposal" && card.payload.mode === "new_project" ? card.payload.outcome : "",
  );
  const [actionTitle, setActionTitle] = useState(
    card.type === "project_proposal" ? card.payload.actionTitle ?? "" : "",
  );
  const [noteTitle, setNoteTitle] = useState(card.type === "note_proposal" ? card.title : "");
  const [noteBody, setNoteBody] = useState(card.type === "note_proposal" ? card.markdown : "");
  const [taskBrief, setTaskBrief] = useState(card.type === "worker_dispatch" ? card.taskBrief : "");

  if (card.type === "project_proposal") {
    const isNew = card.payload.mode === "new_project";
    const milestones = card.payload.mode === "new_project" ? card.payload.milestones ?? [] : [];
    return (
      <article className="asaba-v2-card asaba-v2-action-card" data-kind="project">
        <header className="asaba-v2-card-head">
          <span className="asaba-v2-pill">{isNew ? "立项建议" : "新增行动"}</span>
          <span className="asaba-v2-card-meta">{card.confirmed ? "已写入项目库" : "一键轻确认"}</span>
        </header>

        {editing && !card.confirmed ? (
          <div className="asaba-v2-inline-form">
            {isNew && (
              <>
                <label className="asaba-v2-field">
                  <span>项目名称</span>
                  <input value={projectTitle} maxLength={160} onChange={(e) => setProjectTitle(e.target.value)} />
                </label>
                <label className="asaba-v2-field">
                  <span>预期结果</span>
                  <textarea rows={2} value={outcome} maxLength={1200} onChange={(e) => setOutcome(e.target.value)} />
                </label>
              </>
            )}
            <label className="asaba-v2-field">
              <span>{isNew ? "第一步行动（可选）" : "行动名称"}</span>
              <input value={actionTitle} maxLength={160} onChange={(e) => setActionTitle(e.target.value)} />
            </label>
          </div>
        ) : (
          <div className="asaba-v2-card-body">
            <h4 className="asaba-v2-card-title">{card.title}</h4>
            <p className="asaba-v2-card-summary">{card.summary}</p>
            {milestones.length > 0 && (
              <div className="asaba-v2-soft-box">
                <span className="asaba-v2-soft-label">建议路线</span>
                <p>{milestones.join(" → ")}</p>
              </div>
            )}
            {isNew && card.payload.actionTitle && (
              <div className="asaba-v2-soft-box">
                <span className="asaba-v2-soft-label">第一步</span>
                <p>{card.payload.actionTitle}</p>
              </div>
            )}
          </div>
        )}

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
                disabled={confirming}
                onClick={() => {
                  const edits: AsabaActionEdits | undefined = editing
                    ? isNew
                      ? {
                          projectTitle: projectTitle.trim() || undefined,
                          outcome: outcome.trim() || undefined,
                          actionTitle: actionTitle.trim() ? actionTitle.trim() : null,
                        }
                      : { actionTitle: actionTitle.trim() }
                    : undefined;
                  void onConfirm(card.id, edits);
                }}
              >
                {confirming ? "正在写入…" : isNew ? "一键加入「项目与行动」" : "一键加入行动"}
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
          </div>
        ) : (
          <div className="asaba-v2-card-body">
            <h4 className="asaba-v2-card-title">{card.title}</h4>
            <p className="asaba-v2-card-summary asaba-v2-prewrap">{card.markdown}</p>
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
                disabled={confirming}
                onClick={() =>
                  void onConfirm(
                    card.id,
                    editing ? { title: noteTitle.trim(), markdown: noteBody.trim() } : undefined,
                  )
                }
              >
                {confirming ? "正在保存…" : "一键保存到笔记"}
              </Button>
              {!compact && (
                <Button size="small" variant="ghost" disabled={confirming} onClick={() => setEditing((v) => !v)}>
                  {editing ? "收起编辑" : "微调文字"}
                </Button>
              )}
            </>
          )}
        </footer>
      </article>
    );
  }

  if (card.type === "curated_picks") {
    return (
      <article className="asaba-v2-card asaba-v2-action-card" data-kind="picks">
        <header className="asaba-v2-card-head">
          <span className="asaba-v2-pill">{card.badge || "精选过滤"}</span>
          <span className="asaba-v2-card-meta">已核验真实来源 · {card.items.length} 条</span>
        </header>
        <div className={compact ? "asaba-v2-picks-stack" : "asaba-v2-picks-grid"}>
          {card.items.map((item, idx) => (
            <div key={item.url} className="asaba-v2-pick-item">
              <div className="asaba-v2-pick-top">
                <strong>
                  {idx + 1}. {item.title}
                </strong>
                {item.priceOrTag && <span className="asaba-v2-price-tag">{item.priceOrTag}</span>}
              </div>
              <p>{item.reason}</p>
              <Button size="small" variant="ghost" onClick={() => void openExternalLink(item.url)}>
                打开原链接 ↗
              </Button>
            </div>
          ))}
        </div>
        {card.noteContentToSave && (
          <footer className="asaba-v2-card-actions">
            {card.confirmed ? (
              <span className="asaba-v2-confirmed-badge">✓ 清单已收藏到笔记</span>
            ) : (
              <Button size="small" variant="primary" disabled={confirming} onClick={() => void onConfirm(card.id)}>
                {confirming ? "正在收藏…" : "收藏这份精选到笔记"}
              </Button>
            )}
          </footer>
        )}
      </article>
    );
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
