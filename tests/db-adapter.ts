import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
export function testDb(seedLegacyData?: (sql: DatabaseSync) => void) {
  const sql = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const migration of readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    if (migration.startsWith("0005_")) seedLegacyData?.(sql);
    sql.exec(readFileSync(new URL(migration, migrations), "utf8"));
  }
  const prepare = (text: string) => {
    let args: unknown[] = [];
    const query = {
      bind(...values: unknown[]) {
        args = values;
        return query;
      },
      async first<T>() {
        return (sql.prepare(text).get(...(args as never[])) ??
          null) as T | null;
      },
      async all<T>() {
        return { results: sql.prepare(text).all(...(args as never[])) as T[] };
      },
      async run() {
        const result = sql.prepare(text).run(...(args as never[]));
        return { success: true, meta: { changes: Number(result.changes) } };
      },
      execute() {
        const statement = sql.prepare(text);
        if (statement.columns().length) {
          const results = statement.all(...(args as never[]));
          return {
            results,
            meta: {
              changes: /^\s*SELECT/i.test(text)
                ? 0
                : Number(sql.prepare("SELECT changes() AS n").get()?.n),
            },
          };
        }
        const result = statement.run(...(args as never[]));
        return { results: [], meta: { changes: Number(result.changes) } };
      },
    };
    return query;
  };
  const db = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sql.exec("BEGIN");
      try {
        const results = statements.map((s) => s.execute());
        sql.exec("COMMIT");
        return results;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { db: db as unknown as D1Database, sql, close: () => sql.close() };
}
