import { advanceBillingDate, billingCycles, isFinanceDate, settlementKinds, type Settlement, type SettlementInput, type Subscription, type SubscriptionInput } from "../finance-planning";
import { FINANCE_CATEGORIES, type FinanceTransaction } from "../finance-types";
import { executeSqliteTransaction, type SqliteDatabase, type SqliteStatement } from "./sqlite-article-repository";

export const financePlanningSchema = [
  `CREATE TABLE IF NOT EXISTS finance_pending_settlements (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('deposit','lent','advance','refundable')),
    title TEXT NOT NULL, counterparty TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
    settled_cents INTEGER NOT NULL DEFAULT 0 CHECK(settled_cents BETWEEN 0 AND amount_cents),
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','settled','written_off')),
    occurred_at TEXT NOT NULL, expected_return_date TEXT NOT NULL DEFAULT '',
    source_transaction_id TEXT UNIQUE REFERENCES finance_transactions(id) ON DELETE RESTRICT,
    settled_transaction_id TEXT REFERENCES finance_transactions(id) ON DELETE RESTRICT,
    source_original_kind TEXT, receipt_ids_json TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, settled_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS finance_subscriptions (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
    billing_cycle TEXT NOT NULL CHECK(billing_cycle IN ('monthly','quarterly','yearly')),
    next_billing_date TEXT NOT NULL, billing_day INTEGER NOT NULL CHECK(billing_day BETWEEN 1 AND 31),
    payment_channel TEXT NOT NULL DEFAULT '', category TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    remind_days_before INTEGER NOT NULL DEFAULT 3 CHECK(remind_days_before BETWEEN 0 AND 30),
    note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
];

type SettlementRow = {
  id: string; kind: Settlement["kind"]; title: string; counterparty: string; amount_cents: number;
  settled_cents: number; status: Settlement["status"]; occurred_at: string; expected_return_date: string;
  source_transaction_id: string | null; settled_transaction_id: string | null; note: string; settled_at: string | null;
};

type SubscriptionRow = {
  id: string; name: string; amount_cents: number; billing_cycle: Subscription["billingCycle"];
  next_billing_date: string; billing_day: number; payment_channel: string;
  category: Subscription["category"]; active: number; remind_days_before: number; note: string; updated_at: string;
};

export const settlementTransactionUnlinked = `NOT EXISTS (SELECT 1 FROM finance_pending_settlements s
  WHERE s.source_transaction_id=finance_transactions.id
     OR finance_transactions.id IN (SELECT value FROM json_each(s.receipt_ids_json)))`;

const requireChange: SqliteStatement = { sql: "SELECT json_extract(CASE WHEN changes() = 1 THEN '{}' ELSE 'stale finance entry' END, '$')" };

function positiveAmount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 100_000_000_000) throw new Error("请输入有效的正金额");
  return value;
}

function validateSettlement(input: SettlementInput) {
  if (!settlementKinds.some(({ value }) => value === input.kind) || !input.title.trim()) throw new Error("请选择挂账类型并填写事由");
  positiveAmount(input.amountCents);
  if (!isFinanceDate(input.occurredAt) || (input.expectedReturnDate &&
    (!isFinanceDate(input.expectedReturnDate) || input.expectedReturnDate < input.occurredAt))) {
    throw new Error("请检查发生日期和预计收回日期");
  }
}

export class FinancePlanningRepository {
  constructor(private readonly db: SqliteDatabase, private readonly ready: () => Promise<void>, private readonly clock: () => Date) {}

  async listSettlements(): Promise<Settlement[]> {
    await this.ready();
    const rows = await this.db.select<SettlementRow>("SELECT * FROM finance_pending_settlements ORDER BY occurred_at DESC, created_at DESC, id");
    return rows.map((row) => ({
      id: row.id, kind: row.kind, title: row.title, counterparty: row.counterparty,
      amountCents: row.amount_cents, settledCents: row.settled_cents, status: row.status,
      occurredAt: row.occurred_at, expectedReturnDate: row.expected_return_date,
      sourceTransactionId: row.source_transaction_id, settledTransactionId: row.settled_transaction_id,
      note: row.note, settledAt: row.settled_at,
    }));
  }

  async createSettlement(input: SettlementInput) {
    await this.ready();
    validateSettlement(input);
    const timestamp = this.clock().toISOString();
    const id = crypto.randomUUID();
    await this.db.execute(`INSERT INTO finance_pending_settlements
      (id,kind,title,counterparty,amount_cents,occurred_at,expected_return_date,note,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, [id, input.kind, input.title.trim(), input.counterparty.trim(),
      input.amountCents, input.occurredAt, input.expectedReturnDate, input.note.trim(), timestamp, timestamp]);
    return id;
  }

  async convertTransaction(transaction: FinanceTransaction, kind: Settlement["kind"]) {
    await this.ready();
    if (transaction.direction !== "out" || !["expense", "transfer"].includes(transaction.kind)) {
      throw new Error("请选择真实的支出或转出流水");
    }
    const occurredAt = transaction.occurredAt.slice(0, 10);
    const title = (transaction.merchant || transaction.description).trim() || "未命名流水";
    validateSettlement({ kind, title, amountCents: transaction.amountCents, occurredAt, expectedReturnDate: "", counterparty: "", note: "" });
    const id = crypto.randomUUID();
    const timestamp = this.clock().toISOString();
    const existing = await this.db.select<{ total: number }>(`SELECT COUNT(*) AS total FROM finance_ledger
      WHERE kind='refund' AND related_transaction_id=?`, [transaction.id]);
    if (existing[0]?.total) throw new Error("原付款已关联退款，请先在流水中解除退款关联，再转为挂账");
    await this.atomic([
      { sql: `UPDATE finance_transactions SET kind='transfer',updated_at=?
        WHERE id=? AND kind=? AND direction='out' AND amount_cents=? AND occurred_at=?
        AND EXISTS (SELECT 1 FROM finance_ledger WHERE id=finance_transactions.id)
        AND NOT EXISTS (SELECT 1 FROM finance_pending_settlements WHERE source_transaction_id=?)
        AND NOT EXISTS (SELECT 1 FROM finance_ledger WHERE kind='refund' AND related_transaction_id=?)`,
        bindValues: [timestamp, transaction.id, transaction.kind, transaction.amountCents, transaction.occurredAt, transaction.id, transaction.id] },
      requireChange,
      { sql: `INSERT INTO finance_pending_settlements
        (id,kind,title,amount_cents,occurred_at,source_transaction_id,source_original_kind,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`, bindValues: [id, kind, title, transaction.amountCents, occurredAt, transaction.id, transaction.kind, timestamp, timestamp] },
      { sql: `UPDATE finance_capture_events SET kind='transfer',updated_at=? WHERE transaction_id=? AND state='completed'`,
        bindValues: [timestamp, transaction.id] },
    ]);
    return id;
  }

  async settle(item: Settlement, amountCents: number, receiptId: string | null = null) {
    await this.ready();
    positiveAmount(amountCents);
    if (item.status !== "open" || amountCents > item.amountCents - item.settledCents) throw new Error("核销金额不能超过未结清金额");
    const stamp = this.clock().toISOString();
    const statements: SqliteStatement[] = [];
    if (receiptId) {
      statements.push({
        sql: `UPDATE finance_transactions SET kind='transfer',related_transaction_id=NULL,updated_at=?
          WHERE id=? AND direction='in' AND kind IN ('transfer','refund','income') AND amount_cents=?
          AND substr(occurred_at,1,10)>=?
          AND (related_transaction_id IS NULL OR related_transaction_id=?)
          AND EXISTS (SELECT 1 FROM finance_ledger WHERE id=finance_transactions.id)
          AND NOT EXISTS (SELECT 1 FROM finance_pending_settlements, json_each(receipt_ids_json) WHERE value=?)`,
        bindValues: [stamp, receiptId, amountCents, item.occurredAt, item.sourceTransactionId, receiptId],
      }, requireChange, {
        sql: "UPDATE finance_capture_events SET kind='transfer',updated_at=? WHERE transaction_id=? AND state='completed'",
        bindValues: [stamp, receiptId],
      });
    }
    const balance = item.settledCents + amountCents;
    const closed = balance === item.amountCents;
    statements.push({ sql: `UPDATE finance_pending_settlements SET settled_cents=?,status=?,settled_at=?,updated_at=?,
        settled_transaction_id=COALESCE(?,settled_transaction_id),
        receipt_ids_json=CASE WHEN ? IS NULL THEN receipt_ids_json ELSE json_insert(receipt_ids_json,'$[#]',?) END
        WHERE id=? AND status='open' AND settled_cents=? AND amount_cents=?`,
      bindValues: [balance, closed ? "settled" : "open", closed ? stamp : null, stamp, receiptId, receiptId, receiptId,
        item.id, item.settledCents, item.amountCents] }, requireChange);
    await this.atomic(statements);
  }

  async updateSettlementReminder(item: Settlement, expectedDate: string) {
    await this.ready();
    if (expectedDate && (!isFinanceDate(expectedDate) || expectedDate < item.occurredAt)) {
      throw new Error("预计收回日应在发生日期当天或之后");
    }
    const result = await this.db.execute(`UPDATE finance_pending_settlements SET expected_return_date=?,updated_at=?
      WHERE id=? AND status='open'`, [expectedDate, this.clock().toISOString(), item.id]);
    if (result.rowsAffected !== 1) throw new Error("挂账已变化，请刷新后重试");
  }

  async writeOff(item: Settlement) {
    await this.ready();
    const stamp = this.clock().toISOString();
    const result = await this.db.execute(`UPDATE finance_pending_settlements SET status='written_off', settled_at=?, updated_at=?
      WHERE id=? AND status='open' AND settled_cents=?`, [stamp, stamp, item.id, item.settledCents]);
    if (result.rowsAffected !== 1) throw new Error("挂账已变化，请刷新后重试");
  }

  async undoConversion(item: Settlement) {
    await this.ready();
    if (!item.sourceTransactionId || item.settledCents !== 0) throw new Error("已核销或未关联原流水的挂账无法撤销转换");
    const stamp = this.clock().toISOString();
    await this.atomic([
      { sql: `UPDATE finance_transactions SET kind=(SELECT source_original_kind FROM finance_pending_settlements WHERE id=?),updated_at=?
        WHERE id=? AND direction='out' AND kind='transfer'
        AND EXISTS (SELECT 1 FROM finance_pending_settlements WHERE id=? AND source_transaction_id=? AND settled_cents=0)`,
        bindValues: [item.id, stamp, item.sourceTransactionId, item.id, item.sourceTransactionId] },
      requireChange,
      { sql: `UPDATE finance_capture_events SET kind=(SELECT source_original_kind FROM finance_pending_settlements WHERE id=?),updated_at=?
        WHERE transaction_id=? AND state='completed'`, bindValues: [item.id, stamp, item.sourceTransactionId] },
      { sql: "DELETE FROM finance_pending_settlements WHERE id=?", bindValues: [item.id] },
    ]);
  }

  async receiptCandidates(item: Settlement) {
    await this.ready();
    return this.db.select<{ id: string; occurred_at: string; label: string; amount_cents: number }>(
      `SELECT id,occurred_at,coalesce(nullif(merchant,''),nullif(description,''),'未命名入账') AS label,amount_cents
       FROM finance_ledger t WHERE direction='in' AND kind IN ('transfer','refund','income')
       AND substr(occurred_at,1,10)>=? AND amount_cents BETWEEN 1 AND ?
       AND (related_transaction_id IS NULL OR related_transaction_id=?)
       AND NOT EXISTS (SELECT 1 FROM finance_pending_settlements, json_each(receipt_ids_json) WHERE value=t.id)
       ORDER BY occurred_at DESC LIMIT 50`, [item.occurredAt, item.amountCents - item.settledCents, item.sourceTransactionId]);
  }

  async listSubscriptions(): Promise<Subscription[]> {
    await this.ready();
    return (await this.db.select<SubscriptionRow>("SELECT * FROM finance_subscriptions ORDER BY active DESC,next_billing_date,name,id")).map((row) => ({
      id: row.id, name: row.name, amountCents: row.amount_cents, billingCycle: row.billing_cycle,
      nextBillingDate: row.next_billing_date, billingDay: row.billing_day, paymentChannel: row.payment_channel,
      category: row.category, active: Boolean(row.active), remindDaysBefore: row.remind_days_before, note: row.note, updatedAt: row.updated_at,
    }));
  }

  async saveSubscription(input: SubscriptionInput, previous?: Subscription) {
    await this.ready();
    if (!input.name.trim() || !billingCycles.some(({ value }) => value === input.billingCycle) ||
      !FINANCE_CATEGORIES.some(({ value }) => value === input.category) || !isFinanceDate(input.nextBillingDate) ||
      !Number.isInteger(input.remindDaysBefore) || input.remindDaysBefore < 0 || input.remindDaysBefore > 30) {
      throw new Error("请检查订阅名称、分类、扣费日期和提醒天数（0–30）");
    }
    positiveAmount(input.amountCents);
    const stamp = this.clock().toISOString();
    const billingDay = input.nextBillingDate === previous?.nextBillingDate ? previous.billingDay : Number(input.nextBillingDate.slice(-2));
    const values = [input.name.trim(), input.amountCents, input.billingCycle, input.nextBillingDate, billingDay,
      input.paymentChannel.trim(), input.category, input.remindDaysBefore, input.note.trim(), stamp];
    if (previous) {
      const result = await this.db.execute(`UPDATE finance_subscriptions SET name=?,amount_cents=?,billing_cycle=?,next_billing_date=?,
        billing_day=?,payment_channel=?,category=?,remind_days_before=?,note=?,updated_at=? WHERE id=? AND updated_at=?`,
        [...values, previous.id, previous.updatedAt]);
      if (result.rowsAffected !== 1) throw new Error("订阅已变化，请刷新后重试");
      return previous.id;
    }
    const id = crypto.randomUUID();
    await this.db.execute(`INSERT INTO finance_subscriptions
      (name,amount_cents,billing_cycle,next_billing_date,billing_day,payment_channel,category,remind_days_before,note,updated_at,created_at,id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [...values, stamp, id]);
    return id;
  }

  async renewSubscription(item: Subscription) {
    await this.ready();
    const next = advanceBillingDate(item.nextBillingDate, item.billingCycle, item.billingDay);
    const result = await this.db.execute(`UPDATE finance_subscriptions SET next_billing_date=?,updated_at=?
      WHERE id=? AND active=1 AND next_billing_date=? AND billing_cycle=? AND billing_day=?`,
      [next, this.clock().toISOString(), item.id, item.nextBillingDate, item.billingCycle, item.billingDay]);
    if (result.rowsAffected !== 1) throw new Error("订阅已变化，请刷新后重试");
  }

  async toggleSubscription(item: Subscription) {
    await this.ready();
    const result = await this.db.execute("UPDATE finance_subscriptions SET active=?,updated_at=? WHERE id=? AND active=?",
      [Number(!item.active), this.clock().toISOString(), item.id, Number(item.active)]);
    if (result.rowsAffected !== 1) throw new Error("订阅已变化，请刷新后重试");
  }

  private async atomic(statements: SqliteStatement[]) {
    try {
      await executeSqliteTransaction(this.db, statements);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/malformed JSON|UNIQUE constraint failed.*source_transaction_id/i.test(message)) {
        throw new Error("流水或挂账已变化、已关联或已核销，请刷新后重试");
      }
      throw error;
    }
  }
}
