import { balanceWon } from "./balance.ts";
import { buildBalanceDays, previewBalance } from "./transaction-balance.ts";
import { dashboard } from "./dashboard.ts";
import { snapshot } from "./db.server.ts";
import {
  today,
  InputError,
  money,
  textValue,
  choice,
  type Observation,
} from "./domain.ts";
import { ledgerKinds, type Transaction } from "./ledger.ts";
import {
  transactionDate,
  saveTransaction,
  saveTransferThenExpense,
} from "./ledger.server.ts";
import { savingsPageData } from "./recurring-savings.server.ts";

export async function ledgerFormData(
  db: D1Database,
  month: string,
  home?: {
    observations: Observation[];
    transactions: Transaction[];
    asOf: string;
  },
) {
  const { accounts, rows, plans, checks, movements } = await savingsPageData(
    db,
    month,
    home ? true : "editor",
  );
  const balanceDays = buildBalanceDays(
    accounts,
    home
      ? home.observations.filter(
          (o) => !o.superseded_by && o.metric === "cash_balance",
        )
      : checks,
    home?.transactions ?? movements,
    home?.asOf ?? today(),
  );
  return {
    month,
    balanceDays,
    accounts,
    rows,
    pendingSavings: plans.filter((plan) => !plan.transaction && !plan.blocked)
      .length,
    requestKey: crypto.randomUUID(),
  };
}

export async function saveLedgerEntry(db: D1Database, form: FormData) {
  const asOf = today();
  const state = await snapshot(db, asOf, "all", false);
  const rows = state.transactions ?? [];

  const kind = choice(textValue(form, "kind"), {
    ...ledgerKinds,
    transfer_then_expense: "이체 후 지출",
  });
  const combined = kind === "transfer_then_expense";
  const editingId = textValue(form, "transaction_id");
  const editing = editingId
    ? rows.find((row) => row.id === editingId)
    : undefined;
  const requestKey = textValue(form, "request_key");
  if (
    !editingId &&
    requestKey &&
    rows.some(
      (row) =>
        row.id === (combined ? "funded-expense:" + requestKey : requestKey),
    )
  )
    return { success: "이미 저장한 거래입니다.", changes: [] as string[] };
  const source = textValue(form, "account_id", true);
  const destination = textValue(form, "destination_id");
  const amount = money(textValue(form, "amount"));
  if (!amount) throw new InputError("거래 금액을 1원 이상 입력해 주세요.");
  const date = transactionDate(form);
  const funding = combined ? textValue(form, "funding_choice") : "";
  const days = buildBalanceDays(
    state.accounts,
    state.observations.filter(
      (o) => o.metric === "cash_balance" && !o.superseded_by,
    ),
    rows,
    asOf,
  );
  const preview = previewBalance(days, {
    kind,
    date,
    source,
    destination,
    amount,
    editing,
    linked: !!funding && funding !== "new",
  });
  if (preview.unknown)
    throw new InputError("거래일 기준 잔액을 먼저 입력해 주세요.");
  if (preview.blockedAccount)
    throw new InputError(
      "수정하면 기존 계좌의 잔액이 부족해요. 거래 내역을 확인해 주세요.",
    );
  if (preview.exceeds)
    throw new InputError(
      `최대 ${balanceWon(String(preview.max))}까지 입력할 수 있어요.`,
    );
  if (state.ledgerRevision == null)
    throw new InputError("거래에 사용할 계좌를 먼저 등록해 주세요.");
  const guard = {
    revision: state.ledgerRevision,
    accountVersions: state.accounts.reduce((sum, a) => sum + a.version, 0),
  };
  if (combined) await saveTransferThenExpense(db, form, guard);
  else await saveTransaction(db, form, undefined, guard);
  const before = dashboard(state);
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
