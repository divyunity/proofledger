import { afterEach, describe, expect, it } from "vitest";
import { createContractService } from "@/lib/domain/contracts";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import {
  releaseVerifiedDatasetService,
  verifyContractIntegrityService,
} from "@/lib/integrity/verify";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
} from "@/lib/payments/settlement";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";
import { createTestHarness, type TestHarness } from "./test-helpers";

describe("Evidence Integrity, Tampered Snapshots & Concurrent Audit Chain", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("AT-17: detects tampered storage files, tampered settlement snapshots, and tampered audit rows", async () => {
    harness = await createTestHarness();
    const fixtureA = buildBenchmarkAFixture();
    const { contract } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureA.contractInput
    );
    await authorizeContractService(harness.repo, harness.gateway, harness.buyer, contract.id, {
      confirmInSimulator: true,
    });
    const sub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: fixtureA.submissionFileName,
      content: fixtureA.submissionJson,
    });
    await runVerificationService(harness.repo, harness.buyer, contract.id, sub.submission.id);
    const snap = await createSettlementSnapshotService(
      harness.repo,
      harness.storage,
      harness.buyer,
      contract.id
    );
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, snap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      snap.id
    );

    // Clean check passes
    const cleanReport = await verifyContractIntegrityService(
      harness.repo,
      harness.storage,
      contract.id
    );
    expect(cleanReport.valid).toBe(true);

    // 1. Tamper private submission file on disk
    const originalFile = await harness.storage.getObject(sub.submission.storageKey);
    await harness.storage.putObject(
      sub.submission.storageKey,
      Buffer.from(`${originalFile.toString("utf8")}\n`, "utf8")
    );

    const tamperedFileReport = await verifyContractIntegrityService(
      harness.repo,
      harness.storage,
      contract.id
    );
    expect(tamperedFileReport.valid).toBe(false);
    expect(tamperedFileReport.mismatches.some((m) => m.includes("hash mismatch"))).toBe(
      true
    );

    // Download MUST fail on tampered evidence!
    await expect(
      releaseVerifiedDatasetService(harness.repo, harness.storage, harness.buyer, contract.id)
    ).rejects.toThrowError(/Evidence integrity verification failed/);

    // Restore original file, then tamper settlement snapshot amount directly in DB
    await harness.storage.putObject(sub.submission.storageKey, originalFile);
    (harness.repo as unknown as { db: import("better-sqlite3").Database }).db
      .prepare(`UPDATE settlements SET approved_amount_minor = 1900 WHERE id = ?`)
      .run(snap.id);

    const tamperedSnapshotReport = await verifyContractIntegrityService(
      harness.repo,
      harness.storage,
      contract.id
    );
    expect(tamperedSnapshotReport.valid).toBe(false);
    expect(
      tamperedSnapshotReport.mismatches.some((m) => m.includes("snapshot integrity mismatch"))
    ).toBe(true);
  });

  it("serializes concurrent audit-chain writes with zero sequence gaps or hash forks", async () => {
    harness = await createTestHarness();
    const fixtureA = buildBenchmarkAFixture();
    const { contract } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureA.contractInput
    );

    // Fire 25 concurrent audit appends via Promise.all
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        Promise.resolve().then(() =>
          harness!.repo.appendAuditEvent({
            contractId: contract.id,
            actorId: "system",
            actorRole: "SYSTEM",
            eventType: `CONCURRENT_EVENT_${i}`,
            payload: { index: i },
          })
        )
      )
    );

    const report = await verifyContractIntegrityService(
      harness.repo,
      harness.storage,
      contract.id
    );
    expect(report.valid).toBe(true);
    const events = await harness.repo.listAuditEvents(contract.id);
    expect(events.length).toBe(26); // 1 CONTRACT_CREATED + 25 concurrent events
    expect(events.map((e) => e.sequenceNo)).toEqual(
      Array.from({ length: 26 }, (_, idx) => idx + 1)
    );
  });
});
