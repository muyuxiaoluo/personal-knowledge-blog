import { useState } from "react";
import type { FinancePlanningRepository } from "../app/data/finance-planning-repository";
import { settlementKinds, type SettlementKind } from "../app/finance-planning";
import type { FinanceTransaction } from "../app/finance-types";
import { Button, SelectMenu } from "./DesktopControls";
import { financeMoney, useFinanceMutation } from "./finance-planning-controls";

export function FinanceConvertDialog({ item, repository, onClose, onChanged, onNotice }: {
  item: FinanceTransaction; repository: FinancePlanningRepository; onClose: () => void;
  onChanged: () => Promise<void>; onNotice: (message: string) => void;
}) {
  const [kind, setKind] = useState<SettlementKind>("deposit");
  const action = useFinanceMutation(onChanged, onNotice);
  return <div className="wealth-modal-backdrop">
    <section className="wealth-dialog compact wealth-planning" role="dialog" aria-modal="true" aria-label="转为挂账">
      <header><div><span>{item.merchant || item.description} · {financeMoney(item.amountCents)}</span><h2>转为挂账</h2></div></header>
      <SelectMenu label="选择挂账类型" value={kind} onChange={(value) => setKind(value as SettlementKind)} options={Array.from(settlementKinds)} />
      <p className="wealth-muted">原流水将归为资金往来，可在首次核销前撤销转换。</p>
      {action.error && <p role="alert">{action.error}</p>}
      <footer><Button variant="ghost" disabled={action.busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={action.busy}
          onClick={() => void action.run(() => repository.convertTransaction(item, kind), "已转为挂账，流水不再计入消费", onClose)}>确认转为挂账</Button></footer>
    </section>
  </div>;
}
