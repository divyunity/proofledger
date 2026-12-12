import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSqliteConnection, type SqliteDb } from "@/lib/db/sqlite-client";
import { SqliteProofLedgerRepository } from "@/lib/db/sqlite-repository";
import { SqliteV2Store } from "@/lib/db/v2-store";
import { LocalSandboxSimulatorGateway } from "@/lib/payments/gateway";
import { LocalPrivateStorage } from "@/lib/storage/private-storage";
import type { SessionActor } from "@/lib/types/domain";

export const TEST_SIM_WEBHOOK_SECRET = "whsec_test_proofledger_simulator_secret";

export interface TestHarness {
  tmpDir: string;
  dbPath: string;
  db: SqliteDb;
  repo: SqliteProofLedgerRepository;
  v2: SqliteV2Store;
  storage: LocalPrivateStorage;
  gateway: LocalSandboxSimulatorGateway;
  buyer: SessionActor;
  vendor: SessionActor;
  reviewer: SessionActor;
  admin: SessionActor;
  outsiderBuyer: SessionActor;
  cleanup: () => void;
}

export async function createTestHarness(): Promise<TestHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "proofledger-test-"));
  const dbPath = path.join(tmpDir, "test.sqlite");
  const storageDir = path.join(tmpDir, "private-storage");

  const db = createSqliteConnection(dbPath);
  const repo = new SqliteProofLedgerRepository(db);
  await repo.seedDemoWorkspace();
  const v2 = new SqliteV2Store(db);
  await v2.seedV2Defaults();

  const storage = new LocalPrivateStorage(storageDir);
  const gateway = new LocalSandboxSimulatorGateway(repo, TEST_SIM_WEBHOOK_SECRET);

  const toActor = async (userId: string, isDemoWorkspace = true): Promise<SessionActor> => {
    const u = (await repo.getUserById(userId))!;
    return {
      userId: u.id,
      organisationId: u.organisationId,
      role: u.role,
      email: u.email,
      displayName: u.displayName,
      isDemoWorkspace,
    };
  };

  return {
    tmpDir,
    dbPath,
    db,
    repo,
    v2,
    storage,
    gateway,
    buyer: await toActor("usr-buyer-demo", true),
    vendor: await toActor("usr-vendor-demo", true),
    reviewer: await toActor("usr-reviewer-demo", true),
    admin: await toActor("usr-admin-demo", true),
    outsiderBuyer: await toActor("usr-other-buyer", false),
    cleanup: () => {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}
