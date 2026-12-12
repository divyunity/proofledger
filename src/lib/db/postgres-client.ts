import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

export function isPostgresConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.DATABASE_URL?.trim());
}

const globalForPg = globalThis as unknown as {
  __proofledgerPgPool?: Pool;
  __proofledgerPgUrl?: string;
  __proofledgerPgMigratedPromise?: Promise<string[]>;
};

function resolveSslOption(connectionString: string) {
  if (/sslmode=disable/i.test(connectionString)) {
    return undefined;
  }
  if (
    /supabase\.(co|com)|pooler\.supabase\.com|sslmode=(require|verify-full|verify-ca|no-verify)/i.test(
      connectionString
    ) ||
    process.env.POSTGRES_SSL === "true"
  ) {
    return {
      rejectUnauthorized: process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === "true",
    };
  }
  return undefined;
}

export function getPostgresPool(
  connectionString: string | undefined = process.env.DATABASE_URL?.trim()
): Pool {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }
  if (
    globalForPg.__proofledgerPgPool &&
    globalForPg.__proofledgerPgUrl === connectionString
  ) {
    return globalForPg.__proofledgerPgPool;
  }
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: resolveSslOption(connectionString),
  });
  pool.on("error", (err) => {
    console.error("[ProofLedger Postgres Pool Error]", err.message);
  });
  globalForPg.__proofledgerPgPool = pool;
  globalForPg.__proofledgerPgUrl = connectionString;
  return pool;
}

function resolveMigrationsDir(): string {
  const cwdPath = path.join(/*turbopackIgnore: true*/ process.cwd(), "supabase", "migrations");
  if (fs.existsSync(cwdPath)) {
    return cwdPath;
  }
  const relativeFallback = path.resolve(
    /*turbopackIgnore: true*/ __dirname,
    "..",
    "..",
    "..",
    "supabase",
    "migrations"
  );
  if (fs.existsSync(relativeFallback)) {
    return relativeFallback;
  }
  throw new Error(`Supabase migrations directory not found (checked ${cwdPath})`);
}

export async function runPostgresMigrations(pool: Pool): Promise<string[]> {
  const migrationsDir = resolveMigrationsDir();
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const applied: string[] = [];
  const client = await pool.connect();
  try {
    // Advisory lock serializes migration runs across concurrent serverless/Node workers
    await client.query(`SELECT pg_advisory_lock(783001)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS _proofledger_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const existing = await client.query<{ name: string }>(
      `SELECT name FROM _proofledger_migrations`
    );
    const doneSet = new Set(existing.rows.map((r) => r.name));

    for (const file of files) {
      if (doneSet.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO _proofledger_migrations (name) VALUES ($1)`,
          [file]
        );
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(783001)`).catch(() => {});
    client.release();
  }
  return applied;
}

export async function ensurePostgresSchemaReady(pool: Pool): Promise<void> {
  if (!globalForPg.__proofledgerPgMigratedPromise) {
    globalForPg.__proofledgerPgMigratedPromise = runPostgresMigrations(pool).catch((err) => {
      globalForPg.__proofledgerPgMigratedPromise = undefined;
      throw err;
    });
  }
  await globalForPg.__proofledgerPgMigratedPromise;
}

const RETRYABLE_PG_CODES = new Set(["40001", "40P01"]);

export async function withPostgresTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  maxAttempts = 4
): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      const pgCode =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (RETRYABLE_PG_CODES.has(pgCode) && attempt < maxAttempts) {
        const delayMs = 15 * attempt + Math.floor(Math.random() * 20);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
