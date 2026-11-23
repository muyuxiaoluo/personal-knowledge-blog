import { useEffect, useState } from "react";
import { errorMessage } from "../app/data/error-message";
import type { FinanceRepository } from "../app/data/finance-repository";
import { quickFinanceReview, settlementKinds, type SettlementKind } from "../app/finance-planning";
import type { FinanceTransaction } from "../app/finance-types";
import { Button, SelectMenu } from "./DesktopControls";
import { financeMoney, useFinanceMutation } from "./finance-planning-controls";

type Props = {
  repository: FinanceRepository; today: string; revision: number;
  onClassify: (transaction: FinanceTransaction) => void;
  onChanged: () => Promise<void>; onNotice: (message: string) => void;
};

const reviewKey = "mind-garden:finance-weekly-review:v1";
const fingerprint = (item: FinanceTransaction) => JSON.stringify([item.id, item.updatedAt]);

function readReviewed() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(reviewKey) ?? "[]");
    return new Set<string>(Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []);
  } catch { return new Set<string>(); }
}

export function FinanceWeeklyReview({ repository, today, revision, onClassify, onChanged, onNotice }: Props) {
  const action = useFinanceMutation(onChanged, onNotice);
  const [data, setData] = useState<Awaited<ReturnType<FinanceRepository["listWeeklyReview"]>> | null>(null);
  const [error, setError] = useState("");
  const [reviewed, setReviewed] = useState(readReviewed);
  const [converting, setConverting] = useState<string | null>(null);
  const [kind, setKind] = useState<SettlementKind>("deposit");
  const [limit, setLimit] = useState(8);

  useEffect(() => {
    let active = true;
    void repository.listWeeklyReview(today).then((result) => {
      if (active) { setData(result); setError(""); }
    }).catch((reason) => { if (active) setError(errorMessage(reason, "最近七天的流水暂时无法读取")); });
    return () => { active = false; };
  }, [repository, revision, today]);

  function acknowledge(item: FinanceTransaction) {
    const next = new Set(reviewed).add(fingerprint(item));
    try { localStorage.setItem(reviewKey, JSON.stringify([...next].slice(-500))); } catch { /* The current view still updates. */ }
    setReviewed(next);
  }

  const list = data ? quickFinanceReview(data.transactions, today, new Set(), data.knownMerchants)
    .filter(({ transaction }) => !reviewed.has(fingerprint(transaction))) : [];
  return <section className="wealth-panel wealth-planning" aria-label="最近 7 天快速过账">
    <header><div><span>最近 7 天快速过账</span><h2>{data ? `${list.length} 笔需要看一眼` : "正在读取流水…"}</h2></div></header>
    <p className="wealth-muted">优先处理 ¥100 及以上支出，其次确认新商户、分类和个人转账。已核对的流水会移出待看列表。</p>
    {data && !list.length && <p className="wealth-muted">最近七天没有需要优先核对的流水。以往流水可在「按月整理」查看。</p>}
    <ul className="wealth-planning-list">{list.slice(0, limit).map(({ transaction: item, reasons }) => <li key={item.id}>
      <div className="wealth-planning-row"><div><strong>{item.merchant || item.description || "未命名流水"}</strong>
        <small className="wealth-muted">{item.occurredAt.slice(0, 10)} · {reasons.join(" · ")}</small></div>
        <strong>{item.direction === "out" ? "−" : "+"}{financeMoney(item.amountCents)}</strong></div>
      <div className="wealth-row-actions">
        <Button size="small" variant="secondary" disabled={action.busy} onClick={() => onClassify(item)}>调整分类</Button>
        {item.direction === "out" && (item.kind === "expense" || item.kind === "transfer") &&
          <Button size="small" variant="ghost" disabled={action.busy} onClick={() => { setKind("deposit"); setConverting(converting === item.id ? null : item.id); }}>转为挂账</Button>}
        <Button size="small" variant="ghost" disabled={action.busy} onClick={() => acknowledge(item)}>已核对</Button>
      </div>
      {converting === item.id && <div className="wealth-planning-form">
        <div><span>选择挂账类型</span><SelectMenu label="选择挂账类型" value={kind} onChange={(value) => setKind(value as SettlementKind)} options={Array.from(settlementKinds)} /></div>
        <Button size="small" variant="primary" disabled={action.busy}
          onClick={() => void action.run(() => repository.planning.convertTransaction(item, kind), "已转为挂账，流水不再计入消费", () => setConverting(null))}>确认转为挂账</Button>
        <small className="wealth-muted">原流水将归为资金往来，可在首次核销前撤销转换。</small>
      </div>}
    </li>)}</ul>
    {list.length > limit && <Button size="small" variant="secondary" onClick={() => setLimit(limit + 8)}>再看 8 笔</Button>}
    {(error || action.error) && <p role="alert">{error || action.error}</p>}
  </section>;
}
