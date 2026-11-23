import { outstandingCents, subscriptionDue, type Settlement, type Subscription } from "../app/finance-planning";
import { Button } from "./DesktopControls";
import { financeMoney } from "./finance-planning-controls";

export function FinancePlanningOverview({ settlements, subscriptions, today, onReview, onPlanning }: {
  settlements: Settlement[]; subscriptions: Subscription[]; today: string;
  onReview: () => void; onPlanning: () => void;
}) {
  const remaining = settlements.filter((item) => item.status === "open").reduce((sum, item) => sum + outstandingCents(item), 0);
  const due = subscriptions.filter((item) => subscriptionDue(item, today, 3));
  const dueLabel = due.length ? ` · 3 天内扣费或已到期 ${due.length} 项` : "";
  return <section className="wealth-panel wealth-monthly-launcher">
    <div><strong>每周快速过账</strong><p className="wealth-muted">优先核对最近七天的大额支出、个人转账和待分类商户。</p></div>
    <div className="wealth-row-actions">
      <Button size="small" variant="secondary" onClick={onReview}>开始快速过账</Button>
      <Button size="small" variant="ghost" onClick={onPlanning}>未结清 {financeMoney(remaining)}{dueLabel}</Button>
    </div>
  </section>;
}
