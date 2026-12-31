import {
  afterCutoff,
  balanceCutoff,
  movementAmount,
  type CashCheck,
  type Movement,
} from "./balance.ts";
import { isInvestment, type Account } from "./domain.ts";
import type { Transaction } from "./ledger.ts";

interface BalanceDay {
  date: string;
  balance: string;
  cutoff?: string;
}

export type BalanceDays = Record<string, BalanceDay[]>;

// Send daily balances to the editor, keeping other months' transaction details on the server.
export function buildBalanceDays(
  accounts: Pick<Account, "id" | "account_type">[],
  checks: CashCheck[],
  movements: Movement[],
  asOf: string,
): BalanceDays {
  const days: BalanceDays = {};
  for (const account of accounts) {
    if (isInvestment(account.account_type)) continue;
    const id = account.id;
    const bases = new Map(
      checks
        .filter((row) => row.account_id === id && row.as_of_date <= asOf)
        .map((row) => [row.as_of_date, row]),
    );
    const net = new Map<string, bigint>();
    for (const row of movements) {
      const date = row.occurred_on;
      if (date > asOf || (row.account_id !== id && row.destination_id !== id))
        continue;
      const base = bases.get(date);
      if (base && !afterCutoff(balanceCutoff(base), row.created_at)) continue;
      net.set(date, (net.get(date) ?? 0n) + movementAmount(row, id));
    }
    const dates = new Set([...bases.keys(), ...net.keys()]);
    const history: BalanceDay[] = [];
    let total: bigint | null = null;
    for (const date of [...dates].sort()) {
      const base = bases.get(date);
      if (base)
        total = BigInt(base.amount_krw) - BigInt(base.included_day_net ?? 0);
      if (total === null) continue;
      total += net.get(date) ?? 0n;
      history.push({
        date,
        balance: String(total),
        cutoff: base ? balanceCutoff(base) : undefined,
      });
    }
    days[id] = history;
  }
  return days;
}

export interface EntryPreview {
  kind: Transaction["kind"] | "transfer_then_expense";
  date: string;
  source: string;
  destination: string;
  amount: number;
  linked: boolean;
  editing?: Transaction;
  funding?: { date: string; amount: number };
}

export function previewBalance(days: BalanceDays, entry: EntryPreview) {
  const { kind, date, source, destination, amount, editing } = entry;
  // Connecting a transfer already in the ledger adds only the expense.
  const debit = kind === "income" ? "" : entry.linked ? destination : source;
  const credit =
    kind === "transfer" ? destination : kind === "income" ? source : "";

  const accounts = new Set([
    debit,
    credit,
    editing?.account_id,
    editing?.destination_id,
  ]);
  const start =
    editing && editing.occurred_on < date ? editing.occurred_on : date;
  let max: bigint | null = null;
  let limitingDate = date;
  let remaining: bigint | null = null;
  let excluded = false;
  let incoming: bigint | null = null;
  let blockedAccount: string | null = null;
  let unknown = false;
  const value = BigInt(amount);
  for (const id of accounts) {
    if (!id || !Object.hasOwn(days, id)) continue;
    const history = days[id];
    const old = editing ? movementAmount(editing, id) : 0n;
    const dates = new Set([
      entry.funding?.date ?? date,
      start,
      date,
      ...history.map((day) => day.date),
    ]);
    let current: bigint | null = null;
    let fundingActive = false;
    let oldActive = false;
    let newActive = false;
    let index = 0;
    for (const day of [...dates].sort()) {
      const point = history[index]?.date === day ? history[index++] : undefined;
      if (point) current = BigInt(point.balance);
      if (point?.cutoff) fundingActive = false;
      if (entry.funding && day === entry.funding.date)
        fundingActive =
          !point?.cutoff || afterCutoff(point.cutoff, new Date().toISOString());
      if (day < start) continue;
      if (point?.cutoff) {
        oldActive = false;
        newActive = false;
      }
      if (editing?.occurred_on === day)
        oldActive =
          !point?.cutoff || afterCutoff(point.cutoff, editing.created_at);
      if (day === date)
        newActive =
          !point?.cutoff ||
          afterCutoff(
            point.cutoff,
            editing?.created_at ?? new Date().toISOString(),
          );
      if (current === null) {
        if (id === debit && day === date) unknown = true;
        continue;
      }
      const available =
        current -
        (oldActive ? old : 0n) +
        (id === debit && fundingActive && entry.funding
          ? BigInt(entry.funding.amount)
          : 0n);
      if (day === date) {
        if (id === debit) {
          excluded = !newActive;
          remaining = available - (newActive ? value : 0n);
        }
        if (id === credit) incoming = available + (newActive ? value : 0n);
      }
      if (id === debit && (newActive || day === date)) {
        if (max === null || available < max) {
          max = available;
          limitingDate = day;
        }
      }
      // Moving or reducing a past credit can overdraw its original account.
      const result =
        available +
        (newActive ? (id === debit ? -value : id === credit ? value : 0n) : 0n);
      if (result < 0n && result < current && !(id === debit && newActive))
        blockedAccount = id;
    }
  }
  if (max !== null && max < 0n) max = 0n;
  const exceeds = max !== null && value > max;
  return {
    debit,
    max,
    limitingDate,
    remaining,
    excluded,
    incoming,
    blockedAccount,
    unknown,
    exceeds,
  };
}
