import { balanceWon } from "./balance";
import { dashboard } from "./dashboard";
import { snapshot } from "./db.server";
import { today } from "./domain";
import { saveTransaction, saveTransferThenExpense } from "./ledger.server";
import { savingsPageData } from "./recurring-savings.server";

export async function ledgerFormData(db: D1Database, month: string) {
  const { accounts, rows, plans } = await savingsPageData(db, month, true);
  return {
    month,
    accounts,
    rows,
    pendingSavings: plans.filter((plan) => !plan.transaction && !plan.blocked)
      .length,
    requestKey: crypto.randomUUID(),
  };
}

export async function saveLedgerEntry(db: D1Database, form: FormData) {
  const asOf = today();
  const before = dashboard(await snapshot(db, asOf, "all", false));
  const combined = form.get("kind") === "transfer_then_expense";
  if (combined) await saveTransferThenExpense(db, form);
  else await saveTransaction(db, form);
  const after = dashboard(await snapshot(db, asOf, "all", false));
  const previous = new Map([
    ...before.balances.map((row) => [row.id, row.calculated] as const),
    ...before.investments.map((row) => [row.id, row.amount] as const),
  ]);
  const current = [
    ...after.balances.map((row) => ({ ...row, value: row.calculated })),
    ...after.investments.map((row) => ({ ...row, value: row.amount })),
  ];
  const format = (value: string | null | undefined) =>
    value == null ? "미확인" : balanceWon(value);
  const changes = current
    .filter((row) => previous.get(row.id) !== row.value)
    .map(
      (row) =>
        `${row.name} ${format(previous.get(row.id))} → ${format(row.value)}`,
    );
  return {
    success: combined ? "이체와 지출을 저장했습니다." : "거래를 저장했습니다.",
    changes,
  };
}
