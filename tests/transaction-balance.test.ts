import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../app/lib/db.server.ts";
import { testDb } from "./db-adapter.ts";
import {
  ledgerFormData,
  saveLedgerEntry,
} from "../app/lib/ledger-form.server.ts";
import { previewBalance } from "../app/lib/transaction-balance.ts";
import {
  deleteTransaction,
  saveTransaction,
} from "../app/lib/ledger.server.ts";
import { today } from "../app/lib/domain.ts";

function setup() {
  const t = testDb();
  t.sql.exec(`
    INSERT INTO accounts(id,alias,institution,account_type,tracking_start_date,created_at,updated_at)
      VALUES ('bank','입출금','','checking','2026-10-31','',''),
        ('cma','CMA','','cma','2026-10-31','',''),
        ('empty','잔액 미입력','','checking','2026-10-31','','');
    INSERT INTO account_observations(id,account_id,metric,amount_krw,as_of_date,source,precision,recorded_at)
      VALUES ('opening','bank','cash_balance',500000,'2026-10-31','app','exact','2026-11-01'),
      ('confirmed','cma','cash_balance',0,'2026-10-31','app','exact','2026-11-01');
  `);
  function entry(props: Record<string, string | number>) {
    const form = new FormData();
    for (const [key, v] of Object.entries({
      request_key: crypto.randomUUID(),
      account_id: "bank",
      kind: "expense",
      occurred_on: "2026-11-02",
      transfer_category: "general",
      ...props,
    }))
      form.set(key, String(v));
    return form;
  }
  return {
    ...t,
    entry,
    save: (v: Record<string, string | number>) =>
      saveLedgerEntry(t.db, entry(v)),
  };
}

test("당일 전액 이체·중복 제출과 잔액 미등록 계좌의 출금을 처리한다", async () => {
  const { db, entry, close, save } = setup();
  try {
    const transfer = entry({
      kind: "transfer",
      destination_id: "cma",
      amount: "500,000",
      occurred_on: today(),
    });
    await assert.rejects(
      save({ kind: "transfer", destination_id: "cma", amount: 500001 }),
      /500,000원/,
    );
    await assert.rejects(save({ account_id: "empty", amount: 1 }), /잔액/);
    await saveLedgerEntry(db, transfer);
    await saveLedgerEntry(db, transfer);
    await assert.rejects(save({ amount: 1, occurred_on: today() }), /0원/);
    const page = await ledgerFormData(db, today().slice(0, 7));
    assert.equal(page.balanceDays.bank.at(-1)?.balance, "0");
    assert.equal(page.balanceDays.cma.at(-1)?.balance, "500000");
    assert.equal(page.rows.length, 1);
  } finally {
    close();
  }
});

test("과거 지출은 이후 최저 잔액으로 제한하고 다음 확인 잔액에서 구간을 끊는다", async () => {
  const { db, sql, close, save } = setup();
  try {
    await save({ amount: 400000, occurred_on: "2026-11-03" });
    await save({ kind: "income", amount: 400000, occurred_on: "2026-11-04" });
    await save({ amount: 490000, occurred_on: "2026-12-01" });
    await assert.rejects(save({ amount: 100001 }), /10,000원/);
    sql.exec(
      "INSERT INTO account_observations(id,account_id,metric,amount_krw,as_of_date,source,precision,recorded_at) VALUES('reset','bank','cash_balance',500000,'2026-11-05','app','exact','2026-11-06')",
    );
    const page = await ledgerFormData(db, "2026-11");
    const input = {
      kind: "expense" as const,
      date: "2026-11-02",
      source: "bank",
      destination: "",
      amount: 100000,
      linked: false,
    };
    const check = previewBalance(page.balanceDays, input);
    assert.equal(check.max, 100000n);
    assert.equal(check.limitingDate, "2026-11-03");
    await assert.rejects(save({ amount: 100001 }), /100,000원/);
    await save({ amount: 100000 });
    const edited = (await ledgerFormData(db, "2026-11")).rows.find(
      (row) => row.amount_krw === 100000,
    )!;
    await assert.rejects(
      save({ transaction_id: edited.id, version: 1, amount: 100001 }),
      /100,000원/,
    );
    await save({ transaction_id: edited.id, version: 1, amount: 90000 });
    assert.equal(
      (await ledgerFormData(db, "2026-11")).balanceDays.bank.at(-1)?.balance,
      "10000",
    );
  } finally {
    close();
  }
});

test("기존 이체를 연결하면 지출 계좌만 차감하고 새 이체 후 지출은 원자적으로 저장한다", async () => {
  const { db, close, save, sql } = setup();
  try {
    const pair = {
      kind: "transfer_then_expense",
      destination_id: "cma",
      amount: 300000,
    };
    await assert.rejects(save({ ...pair, amount: 500001 }), /500,000원/);
    await save({ ...pair, amount: 200000 });
    const key = crypto.randomUUID();
    await save({ ...pair, kind: "transfer", request_key: key });
    await save({ ...pair, funding_choice: key });
    assert.equal(
      sql.prepare("SELECT COUNT(*) n FROM ledger_transactions").get()?.n,
      4,
    );
    const { balanceDays } = await ledgerFormData(db, "2026-11");
    assert.equal(balanceDays.bank.at(-1)?.balance, "0");
    assert.equal(balanceDays.cma.at(-1)?.balance, "0");
  } finally {
    close();
  }
});

test("동일한 잔액을 읽은 두 번째 기기의 거래는 저장하지 않는다", async () => {
  const { db, entry, close, save } = setup();
  try {
    const stale = { revision: 0, accountVersions: 3 };
    await save({ amount: 400000 });
    await assert.rejects(
      saveTransaction(db, entry({ amount: 400000 }), undefined, stale),
      /잔액/,
    );
  } finally {
    close();
  }
});

test("이미 사용한 입금이나 이체를 수정할 때 기존 입금 계좌까지 검사한다", async () => {
  const { db, save, close } = setup();
  try {
    const key = crypto.randomUUID();
    const transfer = {
      kind: "transfer",
      destination_id: "cma",
      amount: 300000,
      request_key: key,
    };
    await save(transfer);
    await save({
      account_id: "cma",
      amount: 250000,
      occurred_on: "2026-11-03",
    });
    await assert.rejects(
      save({ ...transfer, transaction_id: key, version: 1, amount: 249999 }),
      /잔액/,
    );
    await save({
      ...transfer,
      transaction_id: key,
      version: 1,
      amount: 250000,
    });
    const data = await ledgerFormData(db, "2026-11");
    assert.equal(data.balanceDays.bank.at(-1)?.balance, "250000");
    assert.equal(data.balanceDays.cma.at(-1)?.balance, "0");
  } finally {
    close();
  }
});

test("잔액 확인 이후 당일 거래만 반영하며 홈과 가계부가 같은 한도를 표시한다", async () => {
  const { db, sql, save, close } = setup();
  try {
    const date = today();
    await save({ kind: "income", amount: 200000, occurred_on: date });
    sql
      .prepare(
        "INSERT INTO account_observations(id,account_id,metric,amount_krw,as_of_date,source,precision,recorded_at,included_day_net) VALUES ('live','bank','cash_balance',700000,?,'app','exact',?,'200000')",
      )
      .run(date, new Date().toISOString());
    await assert.rejects(
      save({ amount: 700001, occurred_on: date }),
      /700,000원/,
    );
    await save({ amount: 700000, occurred_on: date });
    const monthly = await ledgerFormData(db, date.slice(0, 7));
    const state = await snapshot(db, date, "all", false);
    const home = await ledgerFormData(db, date.slice(0, 7), {
      ...state,
      transactions: state.transactions ?? [],
    });
    assert.deepEqual(monthly.balanceDays, home.balanceDays);
    assert.equal(monthly.balanceDays.bank.at(-1)?.balance, "0");
  } finally {
    close();
  }
});

test("지출에 사용한 이체를 삭제하면 입금 계좌의 부족액을 표시하고 기존 거래를 유지한다", async (t) => {
  const { db, save, entry, close, sql } = setup();
  t.after(close);
  const inbound = crypto.randomUUID();
  await save({
    kind: "transfer",
    destination_id: "cma",
    amount: 10000,
    request_key: inbound,
  });
  await save({ account_id: "cma", amount: 10000 });
  await assert.rejects(
    deleteTransaction(db, entry({ transaction_id: inbound, version: 1 })),
    /CMA.*10,000원/,
  );
  assert.ok(
    sql.prepare("SELECT id FROM ledger_transactions WHERE id=?").get(inbound),
  );
});

test("납입 한도에 같은 날 들어온 충당 이체만 더하고 이후 확인 잔액에서 끊는다", () => {
  const entry = {
    kind: "expense" as const,
    source: "bank",
    destination: "",
    date: "2026-11-03",
    amount: 11000,
    linked: false,
    funding: { date: "2026-11-03", amount: 10000 },
  };
  const days = {
    bank: [
      { date: "2026-11-01", balance: "1000" },
      { date: "2026-11-04", balance: "0", cutoff: "opening" },
    ],
  };
  assert.equal(previewBalance(days, entry).max, 11000n);
  assert.equal(previewBalance(days, { ...entry, amount: 11001 }).exceeds, true);
  assert.equal(previewBalance(days, { ...entry, date: "2026-11-04" }).max, 0n);
});
