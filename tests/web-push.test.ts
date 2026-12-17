import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  eveningDates,
  scheduledJobs,
} from "../app/lib/push-schedule.server.ts";
import {
  isAppleEndpoint,
  pushConfiguration,
  sendWebPush,
} from "../app/lib/web-push.server.ts";
import {
  cardWithdrawalDate,
  statementWithdrawalDate,
} from "../app/lib/card-statement.ts";
import { reviewCardRevision } from "../app/lib/card-statements.server.ts";
import { scheduledHealthWithdrawal } from "../app/lib/health-notice.ts";
import { notificationPageData } from "../app/lib/notification-targets.server.ts";
import { testDb } from "./db-adapter.ts";

const endpoint = "https://web.push.apple.com/test";
const origin = "https://money.example";
const evening = Date.parse("2026-12-31T09:00:00Z");
const settings = {
  APP_ORIGIN: origin,
  AUTH_VERSION: "1",
  PUSH_VAPID_JWK: JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
      format: "jwk",
    }),
  ),
  PUSH_SCHEDULE_ENABLED: "1",
};

function receiver() {
  const key = createECDH("prime256v1");
  const publicKey = key.generateKeys();
  const auth = randomBytes(16);
  const subscription = {
    endpoint,
    p256dh: publicKey.toString("base64url"),
    auth: auth.toString("base64url"),
  };
  function decrypt(init: RequestInit) {
    const bytes = Buffer.from(init.body as Uint8Array);
    const salt = bytes.subarray(0, 16);
    assert.equal(bytes.readUInt32BE(16), 4096);
    assert.equal(bytes[20], 65);
    const sender = bytes.subarray(21, 86);
    const info = Buffer.concat([
      Buffer.from("WebPush: info\0"),
      publicKey,
      sender,
    ]);
    const ikm = Buffer.from(
      hkdfSync("sha256", key.computeSecret(sender), auth, info, 32),
    );
    const cek = Buffer.from(
      hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16),
    );
    const nonce = Buffer.from(
      hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12),
    );
    const decoder = createDecipheriv("aes-128-gcm", cek, nonce);
    decoder.setAuthTag(bytes.subarray(-16));
    const plaintext = Buffer.concat([
      decoder.update(bytes.subarray(86, -16)),
      decoder.final(),
    ]);
    assert.equal(plaintext.at(-1), 2);
    return JSON.parse(plaintext.subarray(0, -1).toString());
  }
  return { subscription, decrypt };
}

test("Apple push carries an interoperable encrypted payload and signed VAPID token", async () => {
  const { subscription, decrypt } = receiver();
  const config = pushConfiguration(settings)!;
  await sendWebPush(
    config,
    subscription,
    { kind: "test" },
    60,
    async (url, init) => {
      assert.equal(url, endpoint);
      assert.equal(init?.redirect, "manual");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("TTL"), "60");
      assert.equal(headers.get("Content-Encoding"), "aes128gcm");
      const match = /^vapid t=([^,]+), k=(.+)$/.exec(
        headers.get("Authorization")!,
      );
      assert.ok(match);
      const [, token, publicKey] = match;
      assert.equal(publicKey, config.publicKey);
      const [header, payload, signature] = token.split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
      assert.equal(claims.aud, "https://web.push.apple.com");
      assert.equal(claims.sub, origin);
      const { x, y, crv, kty } = config.jwk;
      const key = createPublicKey({ key: { x, y, crv, kty }, format: "jwk" });
      assert.ok(
        verify(
          "sha256",
          Buffer.from(`${header}.${payload}`),
          {
            key,
            dsaEncoding: "ieee-p1363",
          },
          Buffer.from(signature, "base64url"),
        ),
      );
      assert.deepEqual(decrypt(init!), { kind: "test" });
      return new Response(null, { status: 201 });
    },
  );
  for (const url of [
    "http://web.push.apple.com/test",
    "https://web.push.apple.com.evil.test/test",
    "https://web.push.apple.com@evil.test/test",
    "https://web.push.apple.com:444/test",
  ])
    assert.equal(isAppleEndpoint(url), false);
});

test("service worker displays generic notices and only opens the two app destinations", async () => {
  const handlers = new Map<string, (event: object) => void>();
  const script = readFileSync(
    new URL("../public/push-worker.js", import.meta.url),
    "utf8",
  );
  let notice: { body: string; data: { path: string } } | undefined;
  const opened: string[] = [];
  runInNewContext(script, {
    URL,
    self: {
      location: { origin },
      addEventListener(name: string, handler: (event: object) => void) {
        handlers.set(name, handler);
      },
      registration: {
        async showNotification(_title: string, options: typeof notice) {
          notice = options;
        },
      },
      clients: {
        async matchAll() {
          return [];
        },
        async openWindow(url: string) {
          opened.push(url);
        },
      },
    },
  });
  for (const message of [
    { kind: "test", path: "https://example.com" },
    { kind: "recurring", month: "2027-01" },
  ]) {
    let pending: Promise<unknown> | undefined;
    const waitUntil = (task: Promise<unknown>) => {
      pending = task;
    };
    handlers.get("push")!({ data: { json: () => message }, waitUntil });
    await pending;
    assert.equal(
      notice?.body,
      message.kind === "test" ? "테스트 알림이에요." : "확인할 일이 있어요.",
    );
    handlers.get("notificationclick")!({
      notification: { data: notice?.data, close() {} },
      waitUntil,
    });
    await pending;
  }
  assert.deepEqual(opened, [
    `${origin}/ledger/withdrawals`,
    `${origin}/recurring?month=2027-01`,
  ]);
});

test("evening jobs wait for imported withdrawals, isolate Gmail failure, and deduplicate per subscription", async (t) => {
  const { db, sql, close } = testDb();
  t.after(close);
  for (const migration of [
    "0007_card_statements",
    "0008_card_statement_revisions",
    "0009_health_insurance_notices",
    "0010_web_push",
    "0011_card_withdrawal_dates",
  ])
    sql.exec(
      readFileSync(
        new URL(`../migrations/${migration}.sql`, import.meta.url),
        "utf8",
      ),
    );

  const { subscription, decrypt } = receiver();
  sql
    .prepare(
      "INSERT INTO push_subscriptions(endpoint,p256dh,auth,auth_version) VALUES (?,?,?,'1')",
    )
    .run(subscription.endpoint, subscription.p256dh, subscription.auth);
  sql.exec(`
    INSERT INTO accounts(id,alias,institution,account_type,tracking_start_date,created_at,updated_at)
    VALUES ('source','source','','cma','2026-11-01','x','x'),
           ('pending','pending','','savings','2026-11-01','x','x'),
           ('confirmed','confirmed','','housing','2026-11-01','x','x'),
           ('other-day','other-day','','savings','2026-11-01','x','x');
    INSERT INTO recurring_savings VALUES
      ('pending','2026-12','source',31,100,NULL),
      ('pending','2027-01','source',1,100,NULL),
      ('confirmed','2026-12','source',1,100,NULL),
      ('other-day','2026-12','source',2,100,NULL);
    INSERT INTO ledger_transactions(id,occurred_on,kind,amount_krw,account_id,destination_id,category)
    VALUES ('saving:2027-01:confirmed','2026-12-30','transfer',100,'source','confirmed','saving');
    INSERT INTO card_statements(id,issuer,due_on,amount,detail_total,detail_json,source_id,fingerprint)
    VALUES ('zero','hyundai','2026-12-31',0,0,'[]','zero','zero');
    INSERT INTO health_notice_imports(source_id,status)
    VALUES ('actual','done'),('due-only','done'),('linked','done'),('zero','done');
    INSERT INTO health_notices(billing_month,due_on,amount,source_id,withdrawal_on,transaction_id)
    VALUES ('2026-12','2027-01-10',100,'actual','2026-12-31',NULL),
           ('2026-11','2026-12-31',100,'due-only',NULL,NULL),
           ('2026-10','2026-12-31',100,'linked','2026-12-31','saving:2027-01:confirmed'),
           ('2026-09','2026-12-31',0,'zero','2026-12-31',NULL);
  `);
  assert.deepEqual(eveningDates(evening), {
    today: "2026-12-31",
    tomorrow: "2027-01-01",
  });
  assert.equal(eveningDates(evening - 9 * 3_600_000), undefined);
  const sent: unknown[] = [];
  const request: typeof fetch = async (_url, init) => {
    sent.push(decrypt(init!));
    return new Response(null, { status: 201 });
  };
  const env = { ...settings, DB: db };
  const noGmail = async () => {};
  async function run(time: number, enabled: string, sync = noGmail) {
    await Promise.all(
      scheduledJobs(
        { ...env, PUSH_SCHEDULE_ENABLED: enabled },
        time,
        sync,
        request,
      ).map(({ job }) => job),
    );
  }
  await run(evening, "0");
  await run(evening - 9 * 3_600_000, "1");
  assert.deepEqual(sent, []);

  const gmail = Promise.withResolvers<void>();
  const jobs = scheduledJobs(env, evening, () => gmail.promise, request);
  const settled = Promise.allSettled(jobs.map(({ job }) => job));
  await jobs.find(({ name }) => name === "recurring")!.job;
  assert.deepEqual(sent, [{ kind: "recurring", month: "2027-01" }]);
  sql.exec(`
    INSERT INTO card_statements(id,issuer,due_on,amount,detail_total,detail_json,source_id,fingerprint)
    VALUES ('pending','woori','2026-12-31',100,100,'[]','pending','pending');
  `);
  gmail.reject(new Error("Gmail failed"));
  assert.deepEqual(
    (await settled).map(({ status }) => status),
    ["rejected", "fulfilled", "fulfilled"],
  );
  assert.deepEqual(sent, [
    { kind: "recurring", month: "2027-01" },
    { kind: "withdrawal" },
  ]);
  const claims = sql
    .prepare("SELECT target_id FROM push_deliveries ORDER BY target_id")
    .all();
  assert.deepEqual(
    claims.map((row) => row.target_id),
    ["card:pending", "health:2026-12", "pending"],
  );
  await Promise.all([run(evening, "1"), run(evening, "1")]);
  assert.equal(sent.length, 2);
  const before = await notificationPageData(
    db,
    env.AUTH_VERSION,
    evening - 1000,
  );
  assert.equal(before.subscriptions, 1);
  assert.deepEqual(
    before.upcoming.map(({ sendOn }) => sendOn),
    ["2026-12-31", "2026-12-31", "2026-12-31", "2027-01-01", "2027-01-31"],
  );
  assert.deepEqual(
    before.upcoming
      .filter(({ sendOn }) => sendOn === "2026-12-31")
      .map(({ id }) => id)
      .sort(),
    ["card:pending", "health:2026-12", "pending"],
  );
  assert.equal(
    before.upcoming.find(({ id }) => id === "pending")?.href,
    "/recurring?month=2027-01#saving-pending",
  );
  assert.equal(
    before.upcoming.find(({ id }) => id === "card:pending")?.href,
    "/ledger/withdrawals#withdrawal-card%3Apending",
  );
  assert.deepEqual(
    before.awaitingDates.map(({ month }) => month),
    ["2026-11"],
  );
  const after = await notificationPageData(db, env.AUTH_VERSION, evening);
  assert.deepEqual(
    after.upcoming.map(({ id, due, sendOn }) => [id, due, sendOn]),
    [
      ["other-day", "2027-01-02", "2027-01-01"],
      ["confirmed", "2027-02-01", "2027-01-31"],
      ["pending", "2027-02-01", "2027-01-31"],
    ].sort(
      (a, b) => a[2].localeCompare(b[2]) || a[0].localeCompare(b[0], "ko"),
    ),
  );
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM ledger_transactions").get()?.n,
    1,
  );

  sql.exec(`
    INSERT INTO card_statements(id,issuer,due_on,withdrawal_on,amount,detail_total,detail_json,source_id,fingerprint)
    VALUES ('new-year','woori','2027-01-01',NULL,100,100,'[]','new-year','new-year'),
           ('explicit','hyundai','2027-02-06','2027-02-09',100,100,'[]','explicit','explicit');
  `);
  const adjusted = await notificationPageData(db, env.AUTH_VERSION, evening);
  assert.equal(
    adjusted.upcoming.find(({ id }) => id === "card:new-year")?.sendOn,
    "2027-01-04",
  );
  assert.equal(
    adjusted.upcoming.find(({ id }) => id === "card:explicit")?.sendOn,
    "2027-02-09",
  );
  const beforeNewYear = sent.length;
  await run(Date.parse("2027-01-01T09:00:00Z"), "1");
  const newYearPushes = sent.slice(beforeNewYear);
  assert.ok(
    !newYearPushes.some(
      (message) => (message as { kind: string }).kind === "withdrawal",
    ),
  );
  await run(Date.parse("2027-01-04T09:00:00Z"), "1");
  assert.deepEqual(sent.at(-1), { kind: "withdrawal" });
  await run(Date.parse("2027-02-09T09:00:00Z"), "1");
  assert.deepEqual(sent.at(-1), { kind: "withdrawal" });

  sql.exec(`
    INSERT INTO card_statement_revisions(statement_id,fingerprint,source_id,due_on,withdrawal_on,amount,detail_total,detail_json)
    VALUES ('explicit','change','revision','2027-02-06','2027-02-11',100,100,'[]');
  `);
  const form = new FormData();
  form.set("intent", "apply-revision");
  form.set("statement_id", "explicit");
  form.set("fingerprint", "change");
  await reviewCardRevision(db, form);
  assert.equal(
    sql
      .prepare("SELECT withdrawal_on FROM card_statements WHERE id='explicit'")
      .get()?.withdrawal_on,
    "2027-02-11",
  );
  assert.equal(
    sql
      .prepare(
        "SELECT withdrawal_on FROM card_statement_revisions WHERE fingerprint='explicit'",
      )
      .get()?.withdrawal_on,
    "2027-02-09",
  );
});

test("health withdrawal defaults to the regular 10th arrangement and respects adjusted dates", () => {
  const regular = {
    billingMonth: "2026-12",
    dueOn: "2027-01-10",
    amount: 1000,
  };
  assert.equal(scheduledHealthWithdrawal(regular, "10"), "2027-01-11");
  assert.equal(
    scheduledHealthWithdrawal({ ...regular, dueOn: "2027-01-12" }, "10"),
    "2027-01-12",
  );
  assert.equal(
    scheduledHealthWithdrawal(
      { ...regular, billingMonth: "2027-01", dueOn: "2027-02-10" },
      "10",
    ),
    "2027-02-10",
  );
  assert.equal(scheduledHealthWithdrawal(regular), null);
  assert.equal(
    scheduledHealthWithdrawal({ ...regular, amount: 0 }, "10"),
    null,
  );
  assert.equal(
    scheduledHealthWithdrawal({ ...regular, dueOn: "2027-02-10" }, "10"),
    null,
  );
});

test("card date fallback skips weekends, public holidays and substitute holidays", () => {
  assert.equal(cardWithdrawalDate("2026-12-25", null), "2026-12-28");
  assert.equal(cardWithdrawalDate("2027-02-06", null), "2027-02-10");
  assert.equal(cardWithdrawalDate("2027-07-19", null), "2027-07-20");
  assert.equal(cardWithdrawalDate("2027-01-13", null), "2027-01-13");
  assert.equal(cardWithdrawalDate("2027-02-06", "2027-02-09"), "2027-02-09");
  assert.equal(
    statementWithdrawalDate(
      "결제일 2026년 12월 31일 실제 출금 예정일: 2027년 1월 4일",
      "2026-12-31",
    ),
    "2027-01-04",
  );
  assert.equal(
    statementWithdrawalDate("자동이체 예정일 01.04", "2026-12-31"),
    "2027-01-04",
  );
  assert.equal(
    statementWithdrawalDate("출금일 4일", "2026-12-31"),
    "2027-01-04",
  );
  assert.equal(
    statementWithdrawalDate("결제일 2027년 2월 6일", "2027-02-06"),
    null,
  );
  assert.equal(
    statementWithdrawalDate("출금 예정일 2027-02-30", "2027-02-06"),
    null,
  );
  assert.equal(
    statementWithdrawalDate(
      "출금 예정일 2월 8일 출금 예정일 2월 9일",
      "2027-02-06",
    ),
    null,
  );
});
