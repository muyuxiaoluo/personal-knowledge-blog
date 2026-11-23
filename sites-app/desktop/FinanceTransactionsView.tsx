import { useState } from "react";
import { financeNeedsConfirmation } from "../app/finance-consumption";
import { financeQuickRole, isManualFinanceTransaction } from "../app/finance-classification";
import { FINANCE_CATEGORY_LABELS, type FinanceImportSource, type FinanceTransaction } from "../app/finance-types";
import { Button } from "./DesktopControls";
import { financeMoney as money, sourceLabels, transactionKindLabels } from "./finance-planning-controls";

export function FinanceTransactionsView({ transactions, consumption, onImport, onManual, onClassify, onDelete, onConvert, linked }: {
  transactions: FinanceTransaction[];
  consumption: FinanceTransaction[];
  onImport: (source: FinanceImportSource) => void;
  onManual: () => void;
  onClassify: (transaction: FinanceTransaction) => void;
  onDelete: (transaction: FinanceTransaction) => void;
  onConvert: (transaction: FinanceTransaction) => void;
  linked: ReadonlySet<string>;
}) {
  const [filter, setFilter] = useState<"all" | "expense" | "pending" | "manual">("all");
  const netAmounts = new Map(consumption.map(transaction => [transaction.id, transaction.amountCents]));
  const pending = transactions.filter(transaction => financeNeedsConfirmation(transaction) && (netAmounts.get(transaction.id) ?? 0) > 0);
  const shown = filter === "pending" ? pending : filter === "expense" ? transactions.filter(transaction => (netAmounts.get(transaction.id) ?? 0) > 0) : filter === "manual" ? transactions.filter(isManualFinanceTransaction) : transactions;
  return <div className="wealth-content"><section className="wealth-panel wealth-table-panel">
    <header><div><span>标准化流水</span><h2>{transactions.length ? `${shown.length} 笔` : "这个月还没有流水"}</h2></div>
      <div className="wealth-transaction-filters" aria-label="流水筛选">
        <Button variant={filter === "all" ? "primary" : "secondary"} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部流水</Button>
        <Button variant={filter === "expense" ? "primary" : "secondary"} aria-pressed={filter === "expense"} onClick={() => setFilter("expense")}>实际消费</Button>
        <Button variant={filter === "manual" ? "primary" : "secondary"} aria-pressed={filter === "manual"} onClick={() => setFilter("manual")}>手工补记</Button>
        <Button variant={filter === "pending" ? "primary" : "secondary"} aria-pressed={filter === "pending"} onClick={() => setFilter("pending")}>待确认 {pending.length}</Button>
      </div>
    </header>
    {transactions.length > 0 && <p className="wealth-muted wealth-table-note">借还款可点“调整”设为“资金往来”。实际消费按关联退款抵扣后的金额展示。</p>}
    {shown.length ? <div className="wealth-table-wrap"><table><thead><tr><th>时间</th><th>说明</th><th>类型</th><th>分类</th><th>消费性质</th><th>金额</th><th>操作</th></tr></thead><tbody>{shown.map(transaction => {
      const netAmount = netAmounts.get(transaction.id) ?? 0;
      const needsConfirmation = financeNeedsConfirmation(transaction) && netAmount > 0;
      const refunded = transaction.kind === "expense" ? transaction.amountCents - netAmount : 0;
      return <tr key={transaction.id}>
        <td>{formatDateTime(transaction.occurredAt)}</td>
        <td><strong>{transaction.merchant || transaction.description || "未命名流水"}</strong><small>{sourceLabels[transaction.source]}{isManualFinanceTransaction(transaction) ? " · 手工补记" : ""}{transaction.projectId ? " · 已关联项目" : ""}{transaction.relatedTransactionId ? " · 已关联原付款" : ""}</small></td>
        <td>{transactionKindLabels[transaction.kind]}</td><td>{FINANCE_CATEGORY_LABELS[transaction.category]}{needsConfirmation && <small>待分类</small>}</td>
        <td><span className="confirmed-role">{transaction.kind === "expense" ? netAmount === 0 ? "已全额退回" : financeQuickRole(transaction.budgetRole).label : "不计消费"}</span></td>
        <td className={`money-cell ${transaction.direction === "in" ? "income" : ""}`}>{transaction.direction === "in" ? "+" : transaction.direction === "out" ? "−" : ""}{money(filter === "expense" ? netAmount : transaction.amountCents)}{refunded > 0 && <small>{filter === "expense" ? `原付 ${money(transaction.amountCents)} · 已退 ${money(refunded)}` : `已退 ${money(refunded)} · 实际 ${money(netAmount)}`}</small>}</td>
        <td><div className="wealth-row-actions"><Button variant="secondary" type="button" onClick={() => onClassify(transaction)}>{needsConfirmation ? "确认" : "调整"}</Button>{!linked.has(transaction.id) && transaction.status !== "通知待补全" && transaction.direction === "out" && (transaction.kind === "expense" || transaction.kind === "transfer") && <Button size="small" variant="ghost" onClick={() => onConvert(transaction)}>转为挂账</Button>}{isManualFinanceTransaction(transaction) && !linked.has(transaction.id) && <Button variant="danger" size="small" aria-label={`删除补记：${transaction.merchant || transaction.description}`} onClick={() => onDelete(transaction)}>删除</Button>}</div></td>
      </tr>;
    })}</tbody></table></div> : <div className="wealth-table-empty"><p className="wealth-muted">{transactions.length ? filter === "manual" ? "这个月还没有手工补记的账单。" : filter === "pending" ? "当前没有待确认的消费。退款和资金往来可在全部流水中调整。" : "当前没有实际消费，资金往来和已全额退回的付款已排除。" : "可以导入支付宝或微信账单；银行卡等低频消费直接补记即可。"}</p>{!transactions.length && <div><Button variant="secondary" onClick={() => onImport("alipay")}>导入支付宝</Button><Button variant="secondary" onClick={() => onImport("wechat")}>导入微信</Button><Button variant="primary" onClick={onManual}>补记银行卡 / 其他</Button></div>}</div>}
  </section></div>;
}
function formatDateTime(value: string) { if (!value) return "无法识别"; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
