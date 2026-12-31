import type { Observation } from "./domain.ts";
import { ledgerStart, type Transaction } from "./ledger.ts";

export type CashCheck = Pick<
  Observation,
  | "account_id"
  | "amount_krw"
  | "as_of_date"
  | "recorded_at"
  | "before_day_transactions"
  | "included_day_net"
>;
export type Movement = Pick<
  Transaction,
  | "occurred_on"
  | "account_id"
  | "destination_id"
  | "kind"
  | "amount_krw"
  | "created_at"
>;

// An opening balance includes no transactions. An end-of-day balance includes all of them.
export function balanceCutoff(confirmation: CashCheck) {
  if (
    confirmation.included_day_net != null ||
    confirmation.before_day_transactions === 1
  )
    return "opening";
  const recorded = Date.parse(confirmation.recorded_at);
  if (!Number.isFinite(recorded)) return "closing";
  const seoulDate = new Date(recorded + 9 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return seoulDate === confirmation.as_of_date
    ? confirmation.recorded_at
    : "closing";
}

export function afterCutoff(cutoff: string, createdAt?: string) {
  if (cutoff === "opening") return true;
  if (cutoff === "closing" || !createdAt) return false;
  // D1 CURRENT_TIMESTAMP is UTC without a zone.
  const created = createdAt.includes(" ")
    ? createdAt.replace(" ", "T") + "Z"
    : createdAt;
  return Date.parse(created) > Date.parse(cutoff);
}

function afterConfirmation(row: Transaction, confirmation: Observation) {
  if (row.occurred_on !== confirmation.as_of_date)
    return row.occurred_on > confirmation.as_of_date;
  return afterCutoff(balanceCutoff(confirmation), row.created_at);
}

export function movementAmount(row: Movement, accountId: string) {
  const amount = BigInt(row.amount_krw);
  if (row.account_id === accountId)
    return row.kind === "income" ? amount : -amount;
  return row.destination_id === accountId && row.kind === "transfer"
    ? amount
    : 0n;
}

export function balanceHistory(
  accountId: string,
  observations: Observation[],
  transactions: Transaction[],
  asOf: string,
  reconcile: boolean,
) {
  const confirmations = observations
    .filter(
      (row) =>
        row.account_id === accountId &&
        row.metric === "cash_balance" &&
        !row.superseded_by &&
        row.as_of_date <= asOf,
    )
    .sort((a, b) => a.as_of_date.localeCompare(b.as_of_date));
  const movements = transactions.filter(
    (row) =>
      row.occurred_on <= asOf &&
      (row.account_id === accountId || row.destination_id === accountId),
  );
  const netAfter = (start: Observation, end?: Observation) => {
    // Subtract the movements already included at the start. At the end
    // include only the movements known when that balance was checked.
    let net =
      BigInt(end?.included_day_net ?? 0) - BigInt(start.included_day_net ?? 0);
    for (const row of movements) {
      if (
        !afterConfirmation(row, start) ||
        (end && afterConfirmation(row, end))
      )
        continue;
      net += movementAmount(row, accountId);
    }
    return net;
  };

  const base = confirmations.at(-1);
  const calculated = base ? BigInt(base.amount_krw) + netAfter(base) : null;
  const adjustments = reconcile
    ? confirmations
        .slice(1)
        .map((row, index) => {
          const previous = confirmations[index];
          const expected =
            BigInt(previous.amount_krw) + netAfter(previous, row);
          return {
            date: row.as_of_date,
            previousDate: previous.as_of_date,
            expected: expected.toString(),
            confirmed: row.amount_krw,
            difference: (BigInt(row.amount_krw) - expected).toString(),
            partial:
              previous.as_of_date < "2026-10-31" &&
              row.as_of_date >= ledgerStart,
          };
        })
        .reverse()
    : [];

  return {
    calculated: calculated?.toString() ?? null,
    dayNet: movements
      .reduce(
        (sum, row) =>
          row.occurred_on === asOf ? sum + movementAmount(row, accountId) : sum,
        0n,
      )
      .toString(),

    baseDate: base?.as_of_date ?? null,
    partial: !!base && base.as_of_date < "2026-10-31" && asOf >= ledgerStart,
    adjustments,
  };
}

export function balanceWon(value: string | null) {
  return value === null
    ? "기준 잔액 미입력"
    : `${BigInt(value).toLocaleString("ko-KR")}원`;
}
