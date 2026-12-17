import { cardWithdrawalDate, type CardIssuer } from "./card-statement.ts";
import { cardName } from "./card-statements.server.ts";
import type { Account } from "./domain.ts";
import type { Transaction } from "./ledger.ts";
import {
  projectSavings,
  savingsId,
  savingsRulesQuery,
} from "./recurring-savings.server.ts";
import type { SavingsRule } from "./recurring-savings.ts";

const dayMs = 86_400_000;
const koreaOffsetMs = 9 * 3_600_000;

function offsetDate(date: string, days: number) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

function nextNotificationDate(now: number) {
  const korea = new Date(now + koreaOffsetMs);
  const date = korea.toISOString().slice(0, 10);
  return korea.getUTCHours() < 18 ? date : offsetDate(date, 1);
}

type WithdrawalTarget = {
  id: string;
  due: string;
  issuer: CardIssuer | null;
};

export async function withdrawalTargets(
  db: D1Database,
  first: string,
  last: string,
) {
  const { results } = await db
    .prepare(
      `
      SELECT 'card:' || id AS id, due_on AS due, issuer, withdrawal_on FROM card_statements
      WHERE amount>0 AND transaction_id IS NULL AND (
        withdrawal_on BETWEEN ? AND ? OR (withdrawal_on IS NULL AND due_on<=?)
      )
      UNION ALL
      SELECT 'health:' || billing_month, withdrawal_on, NULL, NULL FROM health_notices
      WHERE withdrawal_on BETWEEN ? AND ? AND amount>0 AND transaction_id IS NULL
    `,
    )
    .bind(first, last, last, first, last)
    .all<WithdrawalTarget & { withdrawal_on: string | null }>();
  return results
    .map(({ id, due, issuer, withdrawal_on }) => ({
      id,
      due: issuer ? cardWithdrawalDate(due, withdrawal_on) : due,
      issuer,
    }))
    .filter(({ due }) => due >= first && due <= last);
}

export function pendingSavings({
  rule,
  transaction,
  blocked,
}: ReturnType<typeof projectSavings>[number]) {
  return rule.amount_krw > 0 && !transaction && !blocked;
}

function nextMonth(month: string) {
  const [year, number] = month.split("-").map(Number);
  if (month === "9999-12") return "9999-13";
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
}

type ConfirmedSaving = Pick<
  Transaction,
  "id" | "occurred_on" | "amount_krw" | "account_id"
>;

function upcomingSavings(
  accounts: Pick<Account, "id" | "alias" | "archived_at">[],
  rules: SavingsRule[],
  transactions: ConfirmedSaving[],
  first: string,
) {
  const byDestination = new Map<string, SavingsRule[]>();
  for (const rule of rules) {
    const versions = byDestination.get(rule.destination_id) ?? [];
    versions.push(rule);
    byDestination.set(rule.destination_id, versions);
  }
  const confirmed = new Map(transactions.map((row) => [row.id, row]));
  const names = new Map(accounts.map(({ id, alias }) => [id, alias]));
  const soonest = [];
  const firstMonth = first.slice(0, 7);

  for (const [destination, versions] of byDestination) {
    // Rules arrive newest first. Start with the earliest applicable version,
    // and stop using it when a newer version takes effect.
    let upcoming;
    for (let index = versions.length - 1; index >= 0 && !upcoming; index--) {
      const rule = versions[index];
      const endMonth = versions[index - 1]?.effective_month ?? "9999-13";
      let month =
        rule.effective_month < firstMonth ? firstMonth : rule.effective_month;
      while (month < endMonth) {
        const paid = confirmed.get(savingsId(destination, month));
        const [plan] = projectSavings(
          [rule],
          month,
          paid ? [paid] : [],
          accounts,
        );
        if (!plan || plan.blocked || rule.amount_krw <= 0) break;
        if (plan.due >= first && pendingSavings(plan)) {
          upcoming = {
            id: destination,
            due: plan.due,
            name: names.get(destination) ?? "정기납입",
          };
          break;
        }
        month = nextMonth(month);
      }
    }
    if (upcoming) soonest.push(upcoming);
  }
  return soonest;
}

export async function notificationPageData(
  db: D1Database,
  authVersion: string,
  now = Date.now(),
) {
  const first = nextNotificationDate(now);
  const firstDeposit = offsetDate(first, 1);
  const [withdrawals, results] = await Promise.all([
    withdrawalTargets(db, first, "9999-12-31"),
    db.batch([
      db.prepare("SELECT id,alias,archived_at FROM accounts"),
      savingsRulesQuery(db),
      db
        .prepare(
          `SELECT id,occurred_on,amount_krw,account_id FROM ledger_transactions
        WHERE id>=? AND id<'saving;'`,
        )
        .bind(`saving:${firstDeposit.slice(0, 7)}:`),
      db.prepare(`SELECT billing_month FROM health_notices
        WHERE withdrawal_on IS NULL AND amount>0 AND transaction_id IS NULL
        ORDER BY billing_month DESC`),
      db
        .prepare(
          "SELECT count(*) AS count FROM push_subscriptions WHERE auth_version=?",
        )
        .bind(authVersion),
    ]),
  ]);
  const [accounts, rules, confirmed, unknown, subscriptions] = results;
  const recurring = upcomingSavings(
    accounts.results as Pick<Account, "id" | "alias" | "archived_at">[],
    rules.results as unknown as SavingsRule[],
    confirmed.results as ConfirmedSaving[],
    firstDeposit,
  );

  const upcoming = [
    ...withdrawals.map(({ id, issuer, due }) => ({
      kind: "withdrawal" as const,
      id,
      label: issuer ? `${cardName[issuer]} 출금 확인` : "건강보험료 출금 확인",
      due,
      sendOn: due,
      href: `/ledger/withdrawals#withdrawal-${encodeURIComponent(id)}`,
    })),
    ...recurring.map(({ id, due, name }) => ({
      kind: "recurring" as const,
      id,
      label: `${name} 납입 준비`,
      due,
      sendOn: offsetDate(due, -1),
      href: `/recurring?month=${due.slice(0, 7)}#saving-${encodeURIComponent(id)}`,
    })),
  ].sort(
    (a, b) =>
      a.sendOn.localeCompare(b.sendOn) || a.label.localeCompare(b.label, "ko"),
  );

  return {
    upcoming,
    awaitingDates: (unknown.results as { billing_month: string }[]).map(
      ({ billing_month }) => ({
        month: billing_month,
        href: `/ledger/withdrawals#withdrawal-health:${billing_month}`,
      }),
    ),
    subscriptions: (subscriptions.results[0] as { count: number }).count,
  };
}
