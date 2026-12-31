import { balanceQuery, splitBalances } from "./recurring-savings.server.ts";
import { checkLedgerChange, unchangedBalance } from "./ledger.server.ts";
import {
  cardWithdrawalDate,
  extractCardStatement,
  extractGmailAttachments,
  type CardDetail,
  type CardIssuer,
} from "./card-statement.ts";
import {
  ConflictError,
  dateValue,
  InputError,
  money,
  textValue,
} from "./domain.ts";
import { ledgerStart } from "./ledger.ts";
import {
  readGmailLabel,
  type GmailSettings,
} from "./gmail-statements.server.ts";

export type StatementRow = {
  id: string;
  issuer: CardIssuer;
  due_on: string;
  withdrawal_on: string | null;
  amount: number;
  detail_total: number;
  detail_json: string;
  transaction_id: string | null;
  revision_pending: number;
};

export const cardName = { woori: "우리카드", hyundai: "현대카드" };

async function importCardStatements(
  db: D1Database,
  env: GmailSettings & { CARD_STATEMENT_PASSWORD?: string },
  request?: typeof fetch,
  importedIds?: ReadonlySet<string>,
) {
  const password = env.CARD_STATEMENT_PASSWORD;
  if (!password)
    throw new InputError("명세서 비밀번호가 서버에 설정되어 있지 않습니다.");
  const messages = readGmailLabel(env, "카드명세서", request, importedIds);
  let imported = 0;
  let revisions = 0;
  const issues: string[] = [];
  for await (const { id, raw } of messages) {
    let files;
    try {
      files = extractGmailAttachments(raw);
    } catch {
      issues.push("첨부 형식을 읽지 못한 카드 명세서가 있습니다.");
      continue;
    }
    let complete = files.length > 0;
    if (!files.length)
      issues.push("지원되는 명세서 첨부를 찾지 못한 메일이 있습니다.");
    for (const { issuer, bytes } of files) {
      let statement;
      try {
        statement = await extractCardStatement(issuer, bytes, password);
      } catch (error) {
        complete = false;
        issues.push(
          `${cardName[issuer]} · ${error instanceof Error ? error.message : "명세서를 읽지 못했습니다."}`,
        );
        continue;
      }
      const details = JSON.stringify(statement.details);
      const { withdrawalOn, ...originalFields } = statement;
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          JSON.stringify(withdrawalOn ? statement : originalFields),
        ),
      );
      const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const result = await db
        .prepare(
          `
        INSERT OR IGNORE INTO card_statements
          (id, issuer, due_on, amount, detail_total, detail_json, source_id, fingerprint, withdrawal_on)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .bind(
          crypto.randomUUID(),
          issuer,
          statement.dueOn,
          statement.amount,
          statement.detailTotal,
          details,
          id,
          fingerprint,
          statement.withdrawalOn,
        )
        .run();
      if (result.meta.changes) imported++;
      else {
        const [changed] = await db.batch([
          db
            .prepare(
              `
            INSERT OR IGNORE INTO card_statement_revisions
              (statement_id,fingerprint,source_id,due_on,amount,detail_total,detail_json,withdrawal_on)
            SELECT id, ?, ?, ?, ?, ?, ?, ? FROM card_statements
            WHERE issuer=? AND substr(due_on,1,7)=? AND fingerprint<>? AND source_id<>?
          `,
            )
            .bind(
              fingerprint,
              id,
              statement.dueOn,
              statement.amount,
              statement.detailTotal,
              details,
              statement.withdrawalOn,
              issuer,
              statement.dueOn.slice(0, 7),
              fingerprint,
              id,
            ),
          db
            .prepare(
              `UPDATE card_statements SET revision_pending=1
            WHERE issuer=? AND substr(due_on,1,7)=? AND EXISTS (
              SELECT 1 FROM card_statement_revisions WHERE statement_id=card_statements.id AND reviewed=0
            )`,
            )
            .bind(issuer, statement.dueOn.slice(0, 7)),
        ]);
        if (changed.meta.changes) revisions++;
      }
    }
    if (complete)
      await db
        .prepare(
          "INSERT OR IGNORE INTO card_statement_imports(source_id) VALUES (?)",
        )
        .bind(id)
        .run();
  }
  return { imported, revisions, issues: [...new Set(issues)] };
}

export async function syncCardStatements(
  db: D1Database,
  env: GmailSettings & { CARD_STATEMENT_PASSWORD?: string },
  request = fetch,
) {
  const { results } = await db
    .prepare(
      `
    SELECT source_id FROM card_statement_imports
  `,
    )
    .all<{ source_id: string }>();
  return importCardStatements(
    db,
    env,
    request,
    new Set(results.map(({ source_id }) => source_id)),
  );
}

export async function cardStatementPage(db: D1Database) {
  const [statements, accounts, candidates, revisions, history] = await db.batch(
    [
      db.prepare(`SELECT s.id,s.issuer,s.due_on,s.withdrawal_on,s.amount,s.detail_total,s.detail_json,s.transaction_id,s.revision_pending,
      t.occurred_on AS confirmed_on, t.amount_krw AS confirmed_amount
      FROM card_statements s LEFT JOIN ledger_transactions t ON t.id=s.transaction_id
      ORDER BY s.due_on DESC, s.issuer`),
      db.prepare(`SELECT id, alias, account_type, archived_at FROM accounts
      WHERE account_type IN ('checking','cma','cash','other')
      ORDER BY (account_type='cma') DESC, alias`),
      db.prepare(`SELECT t.id, t.occurred_on, t.amount_krw, t.account_id, t.category, t.note, s.id AS statement_id
      FROM ledger_transactions t
      JOIN card_statements s ON t.amount_krw=s.amount
        AND t.occurred_on BETWEEN date(coalesce(s.withdrawal_on,s.due_on),'-7 days') AND date(coalesce(s.withdrawal_on,s.due_on),'+14 days')
      WHERE s.transaction_id IS NULL AND s.amount>0 AND t.kind='expense'
        AND NOT EXISTS (SELECT 1 FROM card_statements used WHERE used.transaction_id=t.id)
        AND NOT EXISTS (SELECT 1 FROM health_notices used WHERE used.transaction_id=t.id)
      ORDER BY t.occurred_on DESC`),
      db.prepare(`SELECT statement_id,fingerprint,due_on,withdrawal_on,amount,detail_total,detail_json
      FROM card_statement_revisions WHERE reviewed=0`),
      balanceQuery(db),
    ],
  );
  return {
    ...splitBalances(history.results),
    statements: (
      statements.results as (StatementRow & {
        confirmed_on: string | null;
        confirmed_amount: number | null;
      })[]
    ).map(({ detail_json, ...row }) => ({
      ...row,
      issuerName: cardName[row.issuer],
      expectedWithdrawal: cardWithdrawalDate(row.due_on, row.withdrawal_on),
      details: JSON.parse(detail_json) as CardDetail[],
    })),
    revisions: (
      revisions.results as {
        statement_id: string;
        fingerprint: string;
        due_on: string;
        withdrawal_on: string | null;
        amount: number;
        detail_total: number;
        detail_json: string;
      }[]
    ).map(({ detail_json, ...row }) => ({
      ...row,
      expectedWithdrawal: cardWithdrawalDate(row.due_on, row.withdrawal_on),
      details: JSON.parse(detail_json) as CardDetail[],
    })),
    accounts: accounts.results as {
      id: string;
      alias: string;
      account_type: string;
      archived_at: string | null;
    }[],
    candidates: candidates.results as {
      id: string;
      occurred_on: string;
      amount_krw: number;
      account_id: string;
      category: string;
      note: string;
      statement_id: string;
    }[],
  };
}

export async function confirmCardStatement(db: D1Database, form: FormData) {
  const id = textValue(form, "statement_id", true, 36);
  const row = await db
    .prepare("SELECT * FROM card_statements WHERE id=?")
    .bind(id)
    .first<StatementRow>();
  if (!row) throw new InputError("명세서를 찾을 수 없습니다.");
  if (row.transaction_id) return;
  if (
    row.amount <= 0 ||
    row.revision_pending ||
    row.amount !== row.detail_total
  )
    throw new InputError("청구액이나 정정 명세서를 먼저 확인해 주세요.");
  const existing = textValue(form, "existing_id", false, 100);
  if (existing) {
    const result = await db
      .prepare(
        `
      UPDATE card_statements SET transaction_id=?
      WHERE id=? AND transaction_id IS NULL AND revision_pending=0 AND amount>0 AND amount=detail_total
        AND EXISTS (SELECT 1 FROM ledger_transactions WHERE id=? AND kind='expense'
          AND amount_krw=card_statements.amount
          AND occurred_on BETWEEN date(coalesce(card_statements.withdrawal_on,card_statements.due_on),'-7 days')
            AND date(coalesce(card_statements.withdrawal_on,card_statements.due_on),'+14 days'))
        AND NOT EXISTS (SELECT 1 FROM card_statements occupied WHERE occupied.transaction_id=?)
        AND NOT EXISTS (SELECT 1 FROM health_notices occupied WHERE occupied.transaction_id=?)
    `,
      )
      .bind(existing, id, existing, existing, existing)
      .run();
    if (!result.meta.changes) {
      const current = await db
        .prepare("SELECT transaction_id FROM card_statements WHERE id=?")
        .bind(id)
        .first<{ transaction_id: string | null }>();
      if (current?.transaction_id === existing) return;
      throw new ConflictError(
        "지출 거래가 변경됐거나 다른 명세서에 연결됐습니다.",
      );
    }
    return;
  }

  const date = dateValue(textValue(form, "occurred_on"), ledgerStart);
  const amount = money(textValue(form, "amount"));
  const accountId = textValue(form, "account_id");
  if (!amount || !accountId)
    throw new InputError("실제 출금액과 계좌를 확인해 주세요.");
  const transactionId = `card:${id}`;
  const guard = await checkLedgerChange(
    db,
    [],
    [{ account: accountId, date, amount }],
  );
  const [insert, link] = await db.batch([
    db
      .prepare(
        `
      INSERT INTO ledger_transactions (id, occurred_on, kind, amount_krw, account_id, category, note)
      SELECT ?, ?, 'expense', ?, ?, '카드대금', ?
      FROM card_statements s WHERE s.id=? AND s.transaction_id IS NULL AND s.revision_pending=0 AND s.amount>0 AND s.amount=s.detail_total
        AND ${unchangedBalance} AND EXISTS (SELECT 1 FROM accounts WHERE id=? AND archived_at IS NULL AND account_type IN ('checking','cma','cash','other'))
        AND NOT EXISTS (SELECT 1 FROM ledger_transactions t WHERE t.kind='expense'
          AND t.occurred_on=? AND t.amount_krw=? AND t.account_id=?)
    `,
      )
      .bind(
        transactionId,
        date,
        amount,
        accountId,
        cardName[row.issuer],
        id,
        guard.revision,
        guard.accountVersions,
        accountId,
        date,
        amount,
        accountId,
      ),
    db
      .prepare(
        `UPDATE card_statements SET transaction_id=?
      WHERE id=? AND transaction_id IS NULL AND revision_pending=0 AND amount>0 AND amount=detail_total
        AND EXISTS (SELECT 1 FROM ledger_transactions WHERE id=? AND kind='expense')
        AND NOT EXISTS (SELECT 1 FROM health_notices WHERE transaction_id=?)`,
      )
      .bind(transactionId, id, transactionId, transactionId),
  ]);
  if (!insert.meta.changes && !link.meta.changes) {
    const current = await db
      .prepare("SELECT transaction_id FROM card_statements WHERE id=?")
      .bind(id)
      .first<{ transaction_id: string | null }>();
    if (current?.transaction_id) return;
    throw new InputError(
      "같은 출금이 이미 있거나 계좌를 사용할 수 없습니다. 기존 거래와 계좌를 확인해 주세요.",
    );
  }
}

export async function reviewCardRevision(db: D1Database, form: FormData) {
  const id = textValue(form, "statement_id", true, 36);
  const fingerprint = textValue(form, "fingerprint", true, 64);
  const apply = form.get("intent") === "apply-revision";
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO card_statement_revisions
      (statement_id,fingerprint,source_id,due_on,amount,detail_total,detail_json,withdrawal_on,reviewed)
      SELECT id,fingerprint,source_id,due_on,amount,detail_total,detail_json,withdrawal_on,1
      FROM card_statements WHERE id=? AND ?=1 AND EXISTS (
        SELECT 1 FROM card_statement_revisions WHERE statement_id=? AND fingerprint=? AND reviewed=0
      )`,
      )
      .bind(id, Number(apply), id, fingerprint),
    db
      .prepare(
        `UPDATE card_statements SET
        (fingerprint,source_id,due_on,amount,detail_total,detail_json,withdrawal_on) =
          (SELECT fingerprint,source_id,due_on,amount,detail_total,detail_json,withdrawal_on
           FROM card_statement_revisions WHERE statement_id=? AND fingerprint=?)
      WHERE id=? AND ?=1 AND EXISTS (
        SELECT 1 FROM card_statement_revisions WHERE statement_id=? AND fingerprint=? AND reviewed=0
      )`,
      )
      .bind(id, fingerprint, id, Number(apply), id, fingerprint),
    db
      .prepare(
        `UPDATE card_statement_revisions SET reviewed=1
      WHERE statement_id=? AND fingerprint=?`,
      )
      .bind(id, fingerprint),
    db
      .prepare(
        `UPDATE card_statements SET revision_pending=EXISTS (
      SELECT 1 FROM card_statement_revisions WHERE statement_id=? AND reviewed=0
    ) WHERE id=?`,
      )
      .bind(id, id),
  ]);
}
