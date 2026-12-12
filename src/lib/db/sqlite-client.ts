import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { assertPersistentRuntimeSafe } from "@/lib/config/env";
import {
  SQLITE_SCHEMA_SQL,
  SQLITE_STRIPE_FIRST_SCHEMA_SQL,
  SQLITE_V2_ALTER_COLUMNS,
  SQLITE_V2_SCHEMA_SQL,
} from "@/lib/db/sqlite-schema";

export type SqliteDb = Database.Database;

function applySqliteV2Migrations(db: SqliteDb): void {
  const columnCache = new Map<string, Set<string>>();
  for (const item of SQLITE_V2_ALTER_COLUMNS) {
    let cols = columnCache.get(item.table);
    if (!cols) {
      const info = db.prepare(`PRAGMA table_info(${item.table})`).all() as Array<{ name: string }>;
      cols = new Set(info.map((c) => c.name));
      columnCache.set(item.table, cols);
    }
    if (!cols.has(item.column)) {
      db.exec(item.ddl);
      cols.add(item.column);
    }
  }
  db.exec(SQLITE_V2_SCHEMA_SQL);
  db.exec(SQLITE_STRIPE_FIRST_SCHEMA_SQL);
}

export function createSqliteConnection(dbPath: string): SqliteDb {
  if (dbPath !== ":memory:") {
    const resolved = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  if (dbPath !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("busy_timeout = 5000");
  db.exec(SQLITE_SCHEMA_SQL);
  applySqliteV2Migrations(db);
  return db;
}

const globalForDb = globalThis as unknown as {
  __proofledgerSqliteDb?: SqliteDb;
  __proofledgerSqlitePath?: string;
};

export function getDefaultSqliteDb(): SqliteDb {
  assertPersistentRuntimeSafe();
  const dbPath =
    process.env.PROOFLEDGER_DB_PATH?.trim() ||
    path.join(process.cwd(), ".data", "proofledger.sqlite");

  if (
    globalForDb.__proofledgerSqliteDb &&
    globalForDb.__proofledgerSqlitePath === dbPath
  ) {
    return globalForDb.__proofledgerSqliteDb;
  }

  const db = createSqliteConnection(dbPath);
  globalForDb.__proofledgerSqliteDb = db;
  globalForDb.__proofledgerSqlitePath = dbPath;
  return db;
}

export function runImmediateTransaction<T>(
  db: SqliteDb,
  fn: (conn: SqliteDb) => T
): T {
  const tx = db.transaction(fn);
  return tx.immediate(db);
}
