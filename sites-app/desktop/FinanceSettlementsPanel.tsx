import { useEffect, useState, type FormEvent } from "react";
import type { FinancePlanningRepository } from "../app/data/finance-planning-repository";
import { isSettlementOverdue, outstandingCents, settlementKinds, settlementLabel, type Settlement, type SettlementKind } from "../app/finance-planning";
import { Button, SelectMenu, useConfirmDialog } from "./DesktopControls";
import { financeMoney, parseFinanceAmount, useFinanceMutation } from "./finance-planning-controls";

type Props = {
  repository: FinancePlanningRepository;
  settlements: Settlement[];
  today: string;
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
};

export function FinanceSettlementsPanel({ repository, settlements, today, onChanged, onNotice }: Props) {
  const action = useFinanceMutation(onChanged, onNotice);
  const confirm = useConfirmDialog();
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<SettlementKind>("deposit");
  const [recording, setRecording] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState<string | null>(null);
  const open = settlements.filter((item) => item.status === "open");
  const history = settlements.filter((item) => item.status !== "open");
  const overdue = open.filter((item) => isSettlementOverdue(item, today));

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "");
    void action.run(() => repository.createSettlement({
      kind, title: field("title"), counterparty: field("counterparty"), amountCents: parseFinanceAmount(field("amount")),
      occurredAt: field("occurredAt"), expectedReturnDate: field("expected"), note: field("note"),
    }), "挂账已添加", () => setAdding(false));
  }

  async function closeUnpaid(item: Settlement) {
    if (!await confirm({ title: "标记无法收回", subject: item.title, description: "将结束跟进，保留已核销金额和原流水分类。", confirmLabel: "标记无法收回" })) return;
    await action.run(() => repository.writeOff(item), "已归入挂账历史");
  }

  async function undo(item: Settlement) {
    if (!await confirm({ title: "撤销挂账转换", subject: item.title, description: "将删除这条未核销挂账，并把原流水恢复到转换前的类型。", confirmLabel: "撤销转换" })) return;
    await action.run(() => repository.undoConversion(item), "已恢复原流水类型");
  }

  function settle(item: Settlement, cents: number, receiptId?: string) {
    void action.run(() => repository.settle(item, cents, receiptId), "已记录核销", () => setRecording(null));
  }

  function itemDetails(item: Settlement) {
    return <div><strong>{item.title}</strong><small className="wealth-muted">
      {settlementLabel(item.kind)} · {item.occurredAt}{item.counterparty && ` · ${item.counterparty}`}
      {item.expectedReturnDate && ` · 预计 ${item.expectedReturnDate} 收回`}
    </small>{item.note && <small className="wealth-muted">{item.note}</small>}</div>;
  }

  return <section className="wealth-panel wealth-planning" aria-label="挂账与押金">
    <header><div><span>挂账与押金</span><h2>未结清 {financeMoney(open.reduce((sum, item) => sum + outstandingCents(item), 0))}</h2></div>
      <Button variant="primary" size="small" onClick={() => setAdding(!adding)}>{adding ? "收起新增" : "新增挂账"}</Button></header>
    {overdue.length > 0 && <p className="wealth-followup">{overdue.length} 笔待跟进 · {financeMoney(overdue.reduce((sum, item) => sum + outstandingCents(item), 0))}</p>}
    {adding && <form className="wealth-planning-form" onSubmit={create}>
      <div><span>挂账类型</span><SelectMenu label="挂账类型" value={kind} onChange={(value) => setKind(value as SettlementKind)} options={Array.from(settlementKinds)} /></div>
      <label>事由<input name="title" required placeholder="租房押金、代垫餐费" maxLength={120} /></label>
      <label>金额（元）<input name="amount" inputMode="decimal" required /></label>
      <label>发生日期<input type="date" name="occurredAt" defaultValue={today} required /></label>
      <label>对方（可选）<input name="counterparty" maxLength={100} /></label>
      <label>预计收回日（可选）<input type="date" name="expected" /></label>
      <label>备注（可选）<input name="note" maxLength={300} /></label>
      <Button variant="primary" size="small" type="submit" disabled={action.busy}>保存挂账</Button>
    </form>}
    {!open.length && <p className="wealth-muted">暂无未结清挂账。</p>}
    <ul className="wealth-planning-list">{open.map((item) => <li key={item.id}>
      <div className="wealth-planning-row">{itemDetails(item)}<div><strong>{financeMoney(outstandingCents(item))}</strong>
        <small className="wealth-muted">{isSettlementOverdue(item, today) ? "待跟进 · " : ""}已核销 {financeMoney(item.settledCents)}</small></div></div>
      <div className="wealth-row-actions">
        <Button size="small" variant="secondary" disabled={action.busy} onClick={() => settle(item, outstandingCents(item))}>全额核销</Button>
        <Button size="small" variant="ghost" disabled={action.busy} onClick={() => setRecording(recording === item.id ? null : item.id)}>部分核销 / 关联入账</Button>
        <Button size="small" variant="ghost" disabled={action.busy} onClick={() => setScheduling(scheduling === item.id ? null : item.id)}>设预计收回日</Button>
        <Button size="small" variant="ghost" disabled={action.busy} onClick={() => void closeUnpaid(item)}>无法收回</Button>
        {item.sourceTransactionId && !item.settledCents && <Button size="small" variant="ghost" disabled={action.busy} onClick={() => void undo(item)}>撤销转换</Button>}
      </div>
      {scheduling === item.id && <form className="wealth-planning-form" onSubmit={(event) => {
        event.preventDefault();
        const date = String(new FormData(event.currentTarget).get("expected") ?? "");
        void action.run(() => repository.updateSettlementReminder(item, date), "已更新预计收回日", () => setScheduling(null));
      }}>
        <label>预计收回日<input type="date" name="expected" min={item.occurredAt} defaultValue={item.expectedReturnDate} /></label>
        <Button size="small" type="submit" disabled={action.busy}>保存预计收回日</Button>
      </form>}
      {recording === item.id && <SettlementReceipt repository={repository} item={item} busy={action.busy} onSettle={(cents, id) => settle(item, cents, id)} />}
    </li>)}</ul>
    {history.length > 0 && <details><summary>已结清与作废记录 · {history.length} 笔</summary>
      <ul className="wealth-planning-list">{history.map((item) => <li key={item.id}><div className="wealth-planning-row">{itemDetails(item)}
        <strong>{item.status === "settled" ? "已结清" : "无法收回"} · 已核销 {financeMoney(item.settledCents)}</strong></div>
        {item.sourceTransactionId && !item.settledCents && <Button size="small" variant="ghost" disabled={action.busy} onClick={() => void undo(item)}>撤销转换</Button>}
      </li>)}</ul></details>}
    {action.error && <p role="alert">{action.error}</p>}
  </section>;
}

function SettlementReceipt({ repository, item, busy, onSettle }: {
  repository: FinancePlanningRepository; item: Settlement; busy: boolean; onSettle: (cents: number, id?: string) => void;
}) {
  const [amount, setAmount] = useState("");
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [receipts, setReceipts] = useState<Awaited<ReturnType<FinancePlanningRepository["receiptCandidates"]>>>([]);
  useEffect(() => {
    let active = true;
    void repository.receiptCandidates(item).then((rows) => { if (active) setReceipts(rows); })
      .catch(() => { if (active) setError("入账流水暂时无法读取，仍可手动核销。"); });
    return () => { active = false; };
  }, [item, repository]);
  const receipt = receipts.find((row) => row.id === id);
  return <form className="wealth-planning-form" onSubmit={(event) => {
    event.preventDefault();
    setError("");
    try { onSettle(receipt ? receipt.amount_cents : parseFinanceAmount(amount), receipt?.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "请检查核销金额"); }
  }}>
    <div><span>关联退款或转入</span><SelectMenu label="关联退款或转入" value={id} onChange={setId} options={[
      { value: "", label: "手动核销" },
      ...receipts.map((row) => ({ value: row.id, label: `${row.occurred_at.slice(0, 10)} · ${row.label} · ${financeMoney(row.amount_cents)}` })),
    ]} /></div>
    <label>收回金额（元）<input inputMode="decimal" value={receipt ? (receipt.amount_cents / 100).toFixed(2) : amount}
      onChange={(event) => setAmount(event.target.value)} readOnly={!!receipt} required /></label>
    <Button size="small" variant="primary" type="submit" disabled={busy}>确认核销</Button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
