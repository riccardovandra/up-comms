import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

const MIGRATIONS = new URL("../../../migrations/", import.meta.url);

const migrationFiles = () =>
  NodeFS.readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .toSorted();

/**
 * The subset of D1 the services use, backed by an in-memory node:sqlite
 * database with the real migrations.
 */
export function makeTestD1(): D1Database {
  const sqlite = new NodeSqlite.DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of migrationFiles()) {
    sqlite.exec(NodeFS.readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }

  const statement = (sql: string, params: Array<NodeSqlite.SQLInputValue> = []) => ({
    bind: (...values: Array<unknown>) => statement(sql, values as Array<NodeSqlite.SQLInputValue>),
    first: async () => (sqlite.prepare(sql).get(...params) as unknown) ?? null,
    rows: () => sqlite.prepare(sql).all(...params),
    all: async () => ({
      results: sqlite.prepare(sql).all(...params),
      success: true,
      meta: {},
    }),
    run: async () => {
      const prepared = sqlite.prepare(sql);
      // RETURNING statements must be stepped with all() to apply.
      if (/\breturning\b/i.test(sql)) {
        const rows = prepared.all(...params);
        return { results: [], success: true, meta: { changes: rows.length } };
      }
      const result = prepared.run(...params);
      return {
        results: [],
        success: true,
        meta: { changes: Number(result.changes) },
      };
    },
  });

  const db = {
    prepare: (sql: string) => statement(sql),
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    batch: async (statements: Array<ReturnType<typeof statement>>) => {
      // Runs without yielding, so an overlapping batch never lands inside this transaction.
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((item) => ({
          results: item.rows(),
          success: true,
          meta: {},
        }));
        sqlite.exec("COMMIT");
        return results;
      } catch (cause) {
        sqlite.exec("ROLLBACK");
        throw cause;
      }
    },
  };
  return db as unknown as D1Database;
}
