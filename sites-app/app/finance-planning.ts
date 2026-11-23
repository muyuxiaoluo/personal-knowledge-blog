import { calendarDayDifference, localDate } from "./date-helpers";
import type { FinanceCategory, FinanceTransaction } from "./finance-types";

export const settlementKinds = [
  { value: "deposit", label: "押金" }, { value: "lent", label: "借出" },
  { value: "advance", label: "代垫 AA" }, { value: "refundable", label: "拟退网购" },
] as const;
export type SettlementKind = typeof settlementKinds[number]["value"];
export type SettlementInput = {
  kind: SettlementKind; title: string; counterparty: string; amountCents: number;
  occurredAt: string; expectedReturnDate: string; note: string;
};
export type Settlement = SettlementInput & {
  id: string; settledCents: number; status: "open" | "settled" | "written_off";
  sourceTransactionId: string | null; settledTransactionId: string | null;
  settledAt: string | null;
};

export const billingCycles = [
  { value: "monthly", label: "月付" }, { value: "quarterly", label: "季付" }, { value: "yearly", label: "年付" },
] as const;
export type BillingCycle = typeof billingCycles[number]["value"];
export type SubscriptionInput = {
  name: string; amountCents: number; billingCycle: BillingCycle; nextBillingDate: string;
  paymentChannel: string; category: FinanceCategory; remindDaysBefore: number; note: string;
};
export type Subscription = SubscriptionInput & {
  id: string; active: boolean; billingDay: number; updatedAt: string;
};

export const monthsPerCycle: Record<BillingCycle, number> = { monthly: 1, quarterly: 3, yearly: 12 };
export const settlementLabel = (kind: SettlementKind) => settlementKinds.find((item) => item.value === kind)?.label ?? kind;
export const billingLabel = (cycle: BillingCycle) => billingCycles.find((item) => item.value === cycle)?.label ?? cycle;
export const outstandingCents = (item: Settlement) => item.amountCents - item.settledCents;

export function isFinanceDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && calendarDayDifference(value, value) === 0;
}

export function shiftFinanceDate(value: string, days: number) {
  const time = new Date(`${value}T00:00:00Z`);
  time.setUTCDate(time.getUTCDate() + days);
  return time.toISOString().slice(0, 10);
}

export function isSettlementOverdue(item: Settlement, today = localDate()) {
  if (item.status !== "open") return false;
  const days = calendarDayDifference(item.expectedReturnDate || item.occurredAt, today);
  return days !== null && days < (item.expectedReturnDate ? 0 : -30);
}

export function subscriptionDue(item: Subscription, today = localDate(), withinDays = item.remindDaysBefore) {
  const days = calendarDayDifference(item.nextBillingDate, today);
  return item.active && days !== null && days <= withinDays;
}

export function summarizeSubscriptions(items: Subscription[]) {
  const active = items.filter((item) => item.active);
  const yearlyCents = active.reduce((sum, item) => sum + item.amountCents * (12 / monthsPerCycle[item.billingCycle]), 0);
  return { activeCount: active.length, yearlyCents, monthlyCents: Math.round(yearlyCents / 12) };
}

export function advanceBillingDate(date: string, cycle: BillingCycle, billingDay = Number(date.slice(8))) {
  if (!isFinanceDate(date) || !Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31) {
    throw new Error("请输入有效的扣费日期");
  }
  const [year, month] = date.split("-").map(Number);
  const targetMonth = month - 1 + monthsPerCycle[cycle];
  const lastDay = new Date(Date.UTC(year, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, targetMonth, Math.min(billingDay, lastDay))).toISOString().slice(0, 10);
}

export type ReviewReason = "待确认分类" | "大额支出" | "个人转账" | "陌生商户";
export function quickFinanceReview(transactions: FinanceTransaction[], today: string, excluded: ReadonlySet<string>, knownMerchants: ReadonlySet<string>) {
  const personal = /个人转账|转账|红包|收钱码|二维码收款/;
  return transactions.flatMap((transaction) => {
    const age = calendarDayDifference(transaction.occurredAt, today);
    if (age === null || age < -6 || age > 0 || excluded.has(transaction.id)) return [];
    const outgoing = transaction.direction === "out";
    const reasons: ReviewReason[] = [];
    if (transaction.kind === "expense" && outgoing) {
      if (!transaction.categoryConfirmed) reasons.push("待确认分类");
      if (transaction.amountCents >= 10_000) reasons.push("大额支出");
      if (!transaction.categoryConfirmed && (!transaction.merchantNormalized || !knownMerchants.has(transaction.merchantNormalized))) {
        reasons.push("陌生商户");
      }
    }
    if ((transaction.kind === "transfer" && transaction.direction !== "neutral") ||
      ((transaction.kind === "income" || transaction.kind === "expense") && personal.test(`${transaction.merchant} ${transaction.description}`))) {
      reasons.push("个人转账");
    }
    return reasons.length ? [{ transaction, reasons }] : [];
  }).sort((a, b) => Number(b.reasons.includes("大额支出")) - Number(a.reasons.includes("大额支出"))
    || b.reasons.length - a.reasons.length || b.transaction.occurredAt.localeCompare(a.transaction.occurredAt));
}
