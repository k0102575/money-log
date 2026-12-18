import assert from "node:assert/strict";
import { test } from "node:test";
import { readGmailLabel } from "../app/lib/gmail-statements.server.ts";

const settings = {
  GMAIL_CLIENT_ID: "id",
  GMAIL_CLIENT_SECRET: "secret",
  GMAIL_REFRESH_TOKEN: "refresh",
};

test("Gmail imports skip recorded sources and yield each message before fetching the next", async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.hostname === "oauth2.googleapis.com")
      return Response.json({ access_token: "test" });
    if (url.pathname.endsWith("/labels"))
      return Response.json({
        labels: [{ id: "label-id", name: "카드명세서" }],
      });
    if (url.pathname.endsWith("/messages")) {
      assert.equal(url.searchParams.get("labelIds"), "label-id");
      return Response.json({
        messages: [{ id: "done" }, { id: "first" }, { id: "second" }],
      });
    }
    if (url.pathname.endsWith("/first"))
      return Response.json({ raw: "first-raw" });
    return new Response(null, { status: 503 });
  };
  const messages = readGmailLabel(
    settings,
    "카드명세서",
    request,
    new Set(["done"]),
  );
  assert.deepEqual(await messages.next(), {
    value: { id: "first", raw: "first-raw" },
    done: false,
  });
  assert.equal(calls.length, 4);
  await assert.rejects(messages.next(), /명세서를 읽지 못했습니다/);
  assert.equal(
    calls.some((path) => path.endsWith("/done")),
    false,
  );
});

test("a malformed message does not stop the remaining card imports", async (t) => {
  const { testDb } = await import("./db-adapter.ts");
  const { syncCardStatements } =
    await import("../app/lib/card-statements.server.ts");
  const { db, sql, close } = testDb();
  t.after(close);
  const visited: string[] = [];
  const request: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth2.googleapis.com")
      return Response.json({ access_token: "test" });
    if (url.pathname.endsWith("/labels"))
      return Response.json({ labels: [{ id: "card", name: "카드명세서" }] });
    if (url.pathname.endsWith("/messages"))
      return Response.json({
        messages: [{ id: "malformed" }, { id: "empty" }],
      });
    const id = url.pathname.split("/").at(-1)!;
    visited.push(id);
    return Response.json({
      raw: id === "malformed" ? "!invalid!" : btoa("No attachment"),
    });
  };
  const result = await syncCardStatements(
    db,
    { ...settings, CARD_STATEMENT_PASSWORD: "test" },
    request,
  );
  assert.deepEqual(visited, ["malformed", "empty"]);
  assert.equal(result.issues.length, 2);
  assert.equal(result.imported, 0);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM card_statement_imports").get()?.n,
    0,
  );
});

test("the new import migration preserves existing card source IDs and revisions", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readdirSync, readFileSync } = await import("node:fs");
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const directory = new URL("../migrations/", import.meta.url);
  const migrations = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const migration = migrations.find((name) => name.startsWith("0012_"))!;
  for (const name of migrations.filter((name) => name < migration))
    sql.exec(readFileSync(new URL(name, directory), "utf8"));
  sql.exec(`
    INSERT INTO card_statements(id,issuer,due_on,amount,detail_total,detail_json,source_id,fingerprint)
    VALUES ('card','woori','2026-11-10',100,100,'[]','original','original-hash');
    INSERT INTO card_statement_revisions(statement_id,fingerprint,source_id,due_on,amount,detail_total,detail_json)
    VALUES ('card','revised-hash','revision','2026-11-10',200,200,'[]');
  `);
  sql.exec(readFileSync(new URL(migration, directory), "utf8"));
  assert.deepEqual(
    sql
      .prepare(
        "SELECT source_id FROM card_statement_imports ORDER BY source_id",
      )
      .all()
      .map(({ source_id }) => source_id),
    ["original", "revision"],
  );
  assert.equal(
    sql.prepare("SELECT amount FROM card_statements WHERE id='card'").get()
      ?.amount,
    100,
  );
  assert.equal(
    sql
      .prepare(
        "SELECT amount FROM card_statement_revisions WHERE statement_id='card'",
      )
      .get()?.amount,
    200,
  );
});
