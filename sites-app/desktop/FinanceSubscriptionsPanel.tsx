import { useState, type FormEvent } from "react";
import type { FinancePlanningRepository } from "../app/data/finance-planning-repository";
import { billingCycles, billingLabel, subscriptionDue, summarizeSubscriptions, type BillingCycle, type Subscription } from "../app/finance-planning";
import { FINANCE_CATEGORIES, FINANCE_CATEGORY_LABELS, type FinanceCategory } from "../app/finance-types";
import { Button, SelectMenu } from "./DesktopControls";
import { financeMoney, parseFinanceAmount, useFinanceMutation } from "./finance-planning-controls";

type Props = {
  repository: FinancePlanningRepository;
  subscriptions: Subscription[];
  today: string;
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
};

export function FinanceSubscriptionsPanel({ repository, subscriptions, today, onChanged, onNotice }: Props) {
  const action = useFinanceMutation(onChanged, onNotice);
  const [editing, setEditing] = useState<Subscription | "new" | null>(null);
  const totals = summarizeSubscriptions(subscriptions);
  const due = subscriptions.filter((item) => subscriptionDue(item, today));
  return <section className="wealth-panel wealth-planning" aria-label="周期订阅">
    <header><div><span>周期订阅</span><h2>{totals.activeCount} 项启用</h2></div>
      <Button variant="primary" size="small" onClick={() => setEditing(editing === "new" ? null : "new")}>{editing === "new" ? "收起新增" : "新增订阅"}</Button></header>
    <div className="wealth-planning-totals">
      <div><span>折合每月</span><strong>{financeMoney(totals.monthlyCents)}</strong></div>
      <div><span>折合每年</span><strong>{financeMoney(totals.yearlyCents)}</strong></div>
    </div>
    {due.length > 0 && <p className="wealth-followup">即将续费 · {due.map(({ name }) => name).join("、")}</p>}
    {editing === "new" && <SubscriptionEditor today={today} busy={action.busy}
      onSave={(input) => void action.run(() => repository.saveSubscription(input), "订阅已添加", () => setEditing(null))} />}
    {!subscriptions.length && <p className="wealth-muted">暂无订阅。</p>}
    <ul className="wealth-planning-list">{subscriptions.map((item) => <li key={item.id}>
      <div className="wealth-planning-row">
        <div><strong>{item.name}</strong><small className="wealth-muted">
          下次扣费 {item.nextBillingDate}{item.paymentChannel && ` · ${item.paymentChannel}`} · {FINANCE_CATEGORY_LABELS[item.category]}
        </small>{item.note && <small className="wealth-muted">{item.note}</small>}</div>
        <div><strong>{financeMoney(item.amountCents)} · {billingLabel(item.billingCycle)}</strong>
          <small className={subscriptionDue(item, today) ? "wealth-followup" : "wealth-muted"}>{!item.active ? "已停用" : subscriptionDue(item, today) ? "即将续费" : "启用中"}</small></div>
      </div>
      <div className="wealth-row-actions">
        {item.active && <Button variant="secondary" size="small" disabled={action.busy} onClick={() => void action.run(() => repository.renewSubscription(item), "已顺延至下一周期")}>已续费，顺延</Button>}
        <Button variant="ghost" size="small" disabled={action.busy} onClick={() => setEditing(editing === item ? null : item)}>编辑</Button>
        <Button variant="ghost" size="small" disabled={action.busy} onClick={() => void action.run(() => repository.toggleSubscription(item), item.active ? "已停用订阅" : "已恢复订阅")}>{item.active ? "停用" : "恢复"}</Button>
      </div>
      {typeof editing === "object" && editing?.id === item.id && <SubscriptionEditor key={item.id} item={editing} today={today} busy={action.busy}
        onSave={(input) => void action.run(() => repository.saveSubscription(input, editing), "订阅已更新", () => setEditing(null))} />}
    </li>)}</ul>
    {action.error && <p role="alert">{action.error}</p>}
  </section>;
}

function SubscriptionEditor({ item, today, busy, onSave }: {
  item?: Subscription; today: string; busy: boolean;
  onSave: (input: Omit<Subscription, "id" | "active" | "billingDay" | "updatedAt">) => void;
}) {
  const [cycle, setCycle] = useState<BillingCycle>(item?.billingCycle ?? "monthly");
  const [category, setCategory] = useState<FinanceCategory>(item?.category ?? "other");
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "");
    setError("");
    try {
      onSave({ name: field("name"), amountCents: parseFinanceAmount(field("amount")),
        billingCycle: cycle, nextBillingDate: field("nextBilling"), paymentChannel: field("channel"),
        category, remindDaysBefore: Number(field("remind")), note: field("note") });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "请检查订阅信息"); }
  }
  return <form className="wealth-planning-form" onSubmit={submit}>
    <label>订阅名称<input name="name" defaultValue={item?.name} maxLength={120} required /></label>
    <label>每期金额（元）<input name="amount" defaultValue={item ? (item.amountCents / 100).toFixed(2) : ""} inputMode="decimal" required /></label>
    <div><span>扣费周期</span><SelectMenu label="扣费周期" value={cycle} onChange={(value) => setCycle(value as BillingCycle)} options={Array.from(billingCycles)} /></div>
    <label>下次扣费日<input type="date" name="nextBilling" defaultValue={item?.nextBillingDate ?? today} required /></label>
    <label>扣款渠道<input name="channel" defaultValue={item?.paymentChannel} maxLength={100} /></label>
    <div><span>分类</span><SelectMenu label="订阅分类" value={category} onChange={(value) => setCategory(value as FinanceCategory)} options={FINANCE_CATEGORIES} /></div>
    <label>提前提醒天数<input type="number" name="remind" min={0} max={30} defaultValue={item?.remindDaysBefore ?? 3} required /></label>
    <label>备注（可选）<input name="note" defaultValue={item?.note} maxLength={300} /></label>
    <Button variant="primary" size="small" type="submit" disabled={busy}>保存订阅</Button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
