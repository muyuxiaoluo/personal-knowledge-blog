import { useRef, useState } from "react";
import { errorMessage } from "../app/data/error-message";
import type { FinanceSource, FinanceTransaction } from "../app/finance-types";

export const transactionKindLabels: Record<FinanceTransaction["kind"], string> = {
  expense: "支出",
  income: "收入",
  transfer: "资金往来",
  refund: "退款",
  repayment: "还款",
  adjustment: "调整",
};

export const sourceLabels: Record<FinanceSource, string> = {
  alipay: "支付宝",
  wechat: "微信",
  cash: "现金",
  custom: "银行卡 / 其他",
};

export const financeMoney = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

export function parseFinanceAmount(value: string) {
  const amount = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) throw new Error("请输入金额，最多两位小数");
  const [integer, decimal = ""] = amount.split(".");
  const cents = Number(integer) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("请输入有效的正金额");
  return cents;
}

export function useFinanceMutation(onChanged: () => Promise<void>, onNotice: (message: string) => void) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<unknown>, message: string, onSaved?: () => void) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      onSaved?.();
      onNotice(message);
      await onChanged();
    } catch (reason) {
      setError(errorMessage(reason, "保存失败，请重试"));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}
