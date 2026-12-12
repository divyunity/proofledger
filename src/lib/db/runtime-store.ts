import {
  ensurePostgresSchemaReady,
  getPostgresPool,
  isPostgresConfigured,
} from "@/lib/db/postgres-client";
import { PostgresProofLedgerRepository } from "@/lib/db/postgres-repository";
import { PostgresV2Store } from "@/lib/db/postgres-v2-store";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import { getDefaultSqliteDb } from "@/lib/db/sqlite-client";
import { SqliteProofLedgerRepository } from "@/lib/db/sqlite-repository";
import {
  PostgresStripeFirstStore,
  SqliteStripeFirstStore,
  type StripeFirstStore,
} from "@/lib/db/stripe-first-store";
import { SqliteV2Store, type V2EcosystemStore } from "@/lib/db/v2-store";

let postgresSeededUrl: string | null = null;
let postgresSeedPromise: Promise<void> | null = null;

export interface RuntimeStores {
  databaseBackend: "postgresql" | "sqlite_local_adapter";
  repo: ProofLedgerRepository;
  v2: V2EcosystemStore;
  stripeFirst: StripeFirstStore;
}

export async function getRuntimeStores(): Promise<RuntimeStores> {
  if (isPostgresConfigured()) {
    const dbUrl = process.env.DATABASE_URL!.trim();
    const pool = getPostgresPool(dbUrl);
    await ensurePostgresSchemaReady(pool);
    const repo = new PostgresProofLedgerRepository(pool);
    const v2 = new PostgresV2Store(pool);
    const stripeFirst = new PostgresStripeFirstStore(pool);

    if (postgresSeededUrl !== dbUrl) {
      if (!postgresSeedPromise) {
        postgresSeedPromise = (async () => {
          await repo.seedDemoWorkspace();
          await v2.seedV2Defaults();
          postgresSeededUrl = dbUrl;
        })().catch((err) => {
          postgresSeedPromise = null;
          throw err;
        });
      }
      await postgresSeedPromise;
    }

    return {
      databaseBackend: "postgresql",
      repo,
      v2,
      stripeFirst,
    };
  }

  const db = getDefaultSqliteDb();
  const repo = new SqliteProofLedgerRepository(db);
  const v2 = new SqliteV2Store(db);
  const stripeFirst = new SqliteStripeFirstStore(db);
  await repo.seedDemoWorkspace();
  await v2.seedV2Defaults();

  return {
    databaseBackend: "sqlite_local_adapter",
    repo,
    v2,
    stripeFirst,
  };
}
