import { checkLedgerChange, unchangedBalance } from "./ledger.server.ts";
import { dateValue, InputError, money, textValue } from "./domain.ts";
import { ledgerStart } from "./ledger.ts";
import {
  readGmailLabel,
  type GmailSettings,
} from "./gmail-statements.server.ts";
import {
  extractHealthNotice,
  healthNoticeLink,
  scheduledHealthWithdrawal,
} from "./health-notice.ts";

const expenseAccounts = "'checking','cma','cash','other'";
const matchingExpense = `
  t.kind='expense' AND t.amount_krw=n.amount
  AND t.occurred_on BETWEEN date(coalesce(n.withdrawal_on,n.due_on),'-7 days')
    AND date(coalesce(n.withdrawal_on,n.due_on),'+14 days')
  AND NOT EXISTS (SELECT 1 FROM card_statements WHERE transaction_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM health_notices WHERE transaction_id=t.id)
`;

type HealthRow = {
  billing_month: string;
  due_on: string;
  withdrawal_on: string | null;
  amount: number;
  transaction_id: string | null;
  occurred_on: string | null;
  amount_krw: number | null;
};

export async function syncHealthNotices(
  db: D1Database,
  env: GmailSettings & {
    CARD_STATEMENT_PASSWORD?: string;
    HEALTH_WITHDRAWAL_DAY?: string;
  },
  request = fetch,
) {
  const password = env.CARD_STATEMENT_PASSWORD;
  if (!password) throw new InputError("고지서 암호가 설정되어 있지 않습니다.");
  const state = await db
    .prepare("SELECT source_id FROM health_notice_imports")
    .all<{ source_id: string }>();
  const messages = readGmailLabel(
    env,
    "보험명세서",
    request,
    new Set(state.results.map((x) => x.source_id)),
  );
  let issues = 0;
  for await (const { id, raw } of messages) {
    let link;
    try {
      link = healthNoticeLink(raw);
    } catch {
      // Malformed MIME data cannot provide a safe download target.
    }
    if (!link) {
      await db
        .prepare(
          "INSERT OR IGNORE INTO health_notice_imports (source_id, status) VALUES (?, 'failed')",
        )
        .bind(id)
        .run();
      continue;
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(link),
    );
    const hash = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const claim = await db
      .prepare(
        "INSERT OR IGNORE INTO health_notice_imports (source_id, link_hash, status) VALUES (?, ?, 'claimed')",
      )
      .bind(id, hash)
      .run();
    if (!claim.meta.changes) continue;

    let pdf: ArrayBuffer;
    try {
      const response = await request(link, {
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error("Download failed");
      pdf = await response.arrayBuffer();
      if (
        pdf.byteLength > 1_000_000 ||
        new TextDecoder().decode(pdf.slice(0, 5)) !== "%PDF-"
      )
        throw new Error("Invalid notice PDF");
    } catch {
      await db
        .prepare(
          "UPDATE health_notice_imports SET status='failed', updated_at=CURRENT_TIMESTAMP WHERE source_id=?",
        )
        .bind(id)
        .run();
      continue;
    }
    await db
      .prepare(
        "UPDATE health_notice_imports SET status='downloaded', pdf=?, updated_at=CURRENT_TIMESTAMP WHERE source_id=?",
      )
      .bind(pdf, id)
      .run();
  }

  const pending = await db
    .prepare(
      "SELECT source_id,pdf FROM health_notice_imports WHERE status='downloaded'",
    )
    .all<{ source_id: string; pdf: number[] }>();
  let imported = 0;
  for (const { source_id, pdf } of pending.results) {
    let notice;
    try {
      notice = await extractHealthNotice(new Uint8Array(pdf), password);
    } catch {
      issues++;
      continue;
    }
    const [saved] = await db.batch([
      db
        .prepare(
          `
        INSERT INTO health_notices (billing_month,due_on,amount,source_id,withdrawal_on) VALUES (?,?,?,?,?)
        ON CONFLICT(billing_month) DO UPDATE SET due_on=excluded.due_on, amount=excluded.amount,
          source_id=excluded.source_id, withdrawal_on=coalesce(health_notices.withdrawal_on,excluded.withdrawal_on)
        WHERE health_notices.transaction_id IS NULL AND health_notices.amount=0 AND excluded.amount>0
      `,
        )
        .bind(
          notice.billingMonth,
          notice.dueOn,
          notice.amount,
          source_id,
          scheduledHealthWithdrawal(notice, env.HEALTH_WITHDRAWAL_DAY),
        ),
      db
        .prepare(
          "UPDATE health_notice_imports SET status='done',pdf=NULL,updated_at=CURRENT_TIMESTAMP WHERE source_id=?",
        )
        .bind(source_id),
    ]);
    imported += saved.meta.changes;
  }

  const blocked = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM health_notice_imports
    WHERE status='failed' OR (status='claimed' AND updated_at < datetime('now','-5 minutes'))`,
    )
    .first<{ n: number }>();
  return { imported, issues: issues + (blocked?.n ?? 0) };
}

export async function healthNoticePage(db: D1Database) {
  const [notices, accounts, matches, blocked] = await db.batch([
    db.prepare(`SELECT n.*, t.occurred_on, t.amount_krw FROM health_notices n
      LEFT JOIN ledger_transactions t ON n.transaction_id=t.id ORDER BY n.billing_month DESC`),
    db.prepare(`SELECT id,alias,account_type FROM accounts
      WHERE archived_at IS NULL AND account_type IN (${expenseAccounts}) ORDER BY (account_type='cma') DESC, alias`),
    db.prepare(`SELECT n.billing_month,t.id,t.occurred_on,t.note,t.category,t.amount_krw,a.alias
      FROM health_notices n JOIN ledger_transactions t ON ${matchingExpense}
      JOIN accounts a ON t.account_id=a.id WHERE n.amount>0 AND n.transaction_id IS NULL
      ORDER BY t.occurred_on DESC`),
    db.prepare(`SELECT status,COUNT(*) AS count FROM health_notice_imports
      WHERE status IN ('downloaded','failed') OR (status='claimed' AND updated_at < datetime('now','-5 minutes'))
      GROUP BY status`),
  ]);
  return {
    notices: notices.results as HealthRow[],
    accounts: accounts.results as {
      id: string;
      alias: string;
      account_type: string;
    }[],
    matches: matches.results as {
      billing_month: string;
      id: string;
      occurred_on: string;
      note: string;
      category: string;
      amount_krw: number;
      alias: string;
    }[],
    blocked: blocked.results as { status: string; count: number }[],
  };
}

export async function saveHealthWithdrawalDate(db: D1Database, form: FormData) {
  const month = textValue(form, "billing_month", true, 7);
  const date = textValue(form, "withdrawal_on", false, 10);
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      date < ledgerStart)
  )
    throw new InputError("자동출금 예정일을 확인해 주세요.");
  const saved = await db
    .prepare(
      "UPDATE health_notices SET withdrawal_on=? WHERE billing_month=? AND amount>0 AND transaction_id IS NULL",
    )
    .bind(date || null, month)
    .run();
  if (!saved.meta.changes)
    throw new InputError("예정일을 저장할 확인 대기 보험료가 없습니다.");
}

export async function confirmHealthNotice(db: D1Database, form: FormData) {
  const month = textValue(form, "billing_month", true, 7);
  const row = await db
    .prepare(
      "SELECT amount,transaction_id FROM health_notices WHERE billing_month=?",
    )
    .bind(month)
    .first<HealthRow>();
  if (!row || row.amount <= 0)
    throw new InputError("확정할 보험료가 없습니다.");
  if (row.transaction_id) return;
  const existing = textValue(form, "existing_id", false, 100);
  const transactionId = `health:${month}`;
  if (existing) {
    await db
      .prepare(
        `UPDATE health_notices AS n SET transaction_id=?
      WHERE billing_month=? AND transaction_id IS NULL AND amount>0
      AND EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.id=? AND ${matchingExpense})`,
      )
      .bind(existing, month, existing)
      .run();
  } else {
    const date = dateValue(textValue(form, "occurred_on"), ledgerStart);
    const amount = money(textValue(form, "amount"));
    const account = textValue(form, "account_id");
    if (!amount || !account)
      throw new InputError("실제 출금액과 계좌를 확인해 주세요.");
    const guard = await checkLedgerChange(
      db,
      [],
      [{ account: account, date, amount }],
    );
    await db.batch([
      db
        .prepare(
          `INSERT INTO ledger_transactions (id,occurred_on,kind,amount_krw,account_id,category,note)
        SELECT ?,?,'expense',?,?,'건강보험료',? FROM health_notices n
        WHERE billing_month=? AND transaction_id IS NULL AND amount>0
          AND ${unchangedBalance} AND EXISTS (SELECT 1 FROM accounts WHERE id=? AND archived_at IS NULL AND account_type IN (${expenseAccounts}))
          AND NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE occurred_on=? AND amount_krw=? AND account_id=? AND kind='expense')
        ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          transactionId,
          date,
          amount,
          account,
          `${month} 건강보험료`,
          month,
          guard.revision,
          guard.accountVersions,
          account,
          date,
          amount,
          account,
        ),
      db
        .prepare(
          `UPDATE health_notices SET transaction_id=? WHERE billing_month=? AND transaction_id IS NULL
        AND amount>0 AND EXISTS (SELECT 1 FROM ledger_transactions WHERE id=? AND kind='expense')
        AND NOT EXISTS (SELECT 1 FROM card_statements WHERE transaction_id=?)`,
        )
        .bind(transactionId, month, transactionId, transactionId),
    ]);
  }
  const saved = await db
    .prepare("SELECT transaction_id FROM health_notices WHERE billing_month=?")
    .bind(month)
    .first<HealthRow>();
  if (!saved?.transaction_id)
    throw new InputError("계좌 또는 기존 지출을 다시 확인해 주세요.");
}
