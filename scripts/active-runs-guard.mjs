import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { assertSafePath } from "./autostart.mjs";

const require = createRequire(import.meta.url);

/**
 * Resolves the local SQLite database path from `DATABASE_URL`, or `null` when
 * configured for an in-memory or non-file database.
 * @param {string} root
 * @param {Record<string, string | undefined>} [environment]
 */
export function resolveSqliteDatabasePath(root, environment = process.env) {
  const rawDatabaseUrl = String(environment.DATABASE_URL ?? "file:./dev.db").trim();
  if (!rawDatabaseUrl.toLowerCase().startsWith("file:")) return null;
  const filePart = rawDatabaseUrl.slice("file:".length).split("?")[0]?.trim();
  if (!filePart || filePart === ":memory:") return null;
  return path.isAbsolute(filePart) ? path.resolve(filePart) : path.resolve(root, filePart);
}

/**
 * Counts active or queued Runs (`PENDING` / `RUNNING`) directly from the local SQLite database
 * in read-only mode. Returns `0` when the database or `Run` table has not been created yet.
 * Throws if an existing database cannot be safely opened or queried (fail-closed).
 * @param {string} root
 * @param {Record<string, string | undefined>} [environment]
 * @returns {number}
 */
export function countActiveRunsInDatabase(root, environment = process.env) {
  const dbPath = resolveSqliteDatabasePath(root, environment);
  if (!dbPath) return 0;
  assertSafePath(dbPath);
  if (!existsSync(dbPath)) return 0;

  const Database = require("better-sqlite3");
  const db = new Database(dbPath, {
    readonly: true,
    fileMustExist: true,
    timeout: 2_000,
  });
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'Run'")
      .get();
    if (!table) return 0;
    const columns = db.prepare('PRAGMA table_info("Run")').all();
    const hasTrigger = columns.some((column) => column.name === "trigger");
    const row = hasTrigger
      ? db
          .prepare(
            "SELECT COUNT(*) AS count FROM \"Run\" WHERE status IN ('PENDING', 'RUNNING') AND trigger NOT IN ('TERMINAL_START', 'TERMINAL_RESUME')",
          )
          .get()
      : db
          .prepare("SELECT COUNT(*) AS count FROM \"Run\" WHERE status IN ('PENDING', 'RUNNING')")
          .get();
    const count = Number(row?.count ?? 0);
    if (!Number.isInteger(count) || count < 0) {
      throw new Error("SQLite returned an invalid active Run count.");
    }
    return count;
  } finally {
    db.close();
  }
}
