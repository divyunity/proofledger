import { afterEach, describe, expect, it } from "vitest";
import { computeLiveAnalytics } from "@/lib/analytics/reporting";
import { createContractService } from "@/lib/domain/contracts";
import { verifyContractIntegrityService } from "@/lib/integrity/verify";
import { authorizeContractService } from "@/lib/payments/settlement";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";
import { createTestHarness, type TestHarness } from "./test-helpers";

function generateSyntheticBatch(count: number) {
  const labels = ["POS", "NEG", "NEU"];
  const referenceItems: Array<{ sourceId: string; expectedLabel: string | null }> = [];
  const submissionRows: Array<Record<string, unknown>> = [];

  for (let i = 1; i <= count; i += 1) {
    const sourceId = `perf-item-${i}`;
    const expectedLabel = i % 20 === 0 ? null : labels[i % 3];
    referenceItems.push({ sourceId, expectedLabel });
    submissionRows.push({
      record_id: `perf-rec-${i}`,
      source_id: sourceId,
      label: expectedLabel ?? labels[i % 3],
      confidence: 0.95,
      metadata: { seq: i },
    });
  }

  return {
    referenceItems,
    submissionJson: JSON.stringify(submissionRows),
  };
}

describe("Performance Benchmarks (100, 1,000, and 10,000 records)", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("benchmarks ingestion, deterministic verification, 6-layer integrity check, and live analytics at 100 and 1,000 records", async () => {
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor } = harness;

    for (const count of [100, 1000]) {
      const batch = generateSyntheticBatch(count);
      const { contract } = await createContractService(repo, buyer, {
        title: `Perf Benchmark ${count}`,
        orderedQuantity: count,
        unitPriceMinor: 10,
        currency: "usd",
        rules: {
          permittedLabels: ["POS", "NEG", "NEU"],
          minConfidence: 0.8,
          requireReferenceMatch: true,
          caseSensitiveIdentity: true,
          maxUploadRecords: 10000,
        },
        referenceItems: batch.referenceItems,
      });

      await authorizeContractService(repo, gateway, buyer, contract.id, {
        confirmInSimulator: true,
      });

      const tSub0 = performance.now();
      const sub = await submitDatasetService(repo, storage, vendor, {
        contractId: contract.id,
        fileName: `perf-${count}.json`,
        content: batch.submissionJson,
      });
      const ingestMs = Math.round((performance.now() - tSub0) * 100) / 100;

      const tVer0 = performance.now();
      const ver = await runVerificationService(
        repo,
        buyer,
        contract.id,
        sub.submission.id
      );
      const verifyMs = Math.round((performance.now() - tVer0) * 100) / 100;

      const tInt0 = performance.now();
      const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
      const integrityMs = Math.round((performance.now() - tInt0) * 100) / 100;

      const tAna0 = performance.now();
      const analytics = await computeLiveAnalytics(repo, v2, buyer);
      const analyticsMs = Math.round((performance.now() - tAna0) * 100) / 100;

      console.info(
        `[PERF ${count}] ingest=${ingestMs}ms verify=${verifyMs}ms integrity=${integrityMs}ms analytics=${analyticsMs}ms`
      );

      expect(sub.deliverableCount).toBe(count);
      expect(ver.accepted + ver.reviewRequired).toBe(count);
      expect(integrity.valid).toBe(true);
      expect(analytics.totals.totalContracts).toBeGreaterThanOrEqual(1);
      expect(verifyMs).toBeLessThan(count === 100 ? 3000 : 12000);
    }
  });

  it("benchmarks 10,000-record dataset ingestion and deterministic verification cleanly", async () => {
    harness = await createTestHarness();
    const { repo, storage, gateway, buyer, vendor } = harness;
    const count = 10000;
    const batch = generateSyntheticBatch(count);

    const tCtr0 = performance.now();
    const { contract } = await createContractService(repo, buyer, {
      title: "Perf Benchmark 10000",
      orderedQuantity: count,
      unitPriceMinor: 10,
      currency: "usd",
      rules: {
        permittedLabels: ["POS", "NEG", "NEU"],
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 10000,
      },
      referenceItems: batch.referenceItems,
    });
    const contractCreateMs = Math.round((performance.now() - tCtr0) * 100) / 100;

    await authorizeContractService(repo, gateway, buyer, contract.id, {
      confirmInSimulator: true,
    });

    const tSub0 = performance.now();
    const sub = await submitDatasetService(repo, storage, vendor, {
      contractId: contract.id,
      fileName: "perf-10000.json",
      content: batch.submissionJson,
    });
    const ingestMs = Math.round((performance.now() - tSub0) * 100) / 100;

    const tVer0 = performance.now();
    const ver = await runVerificationService(repo, buyer, contract.id, sub.submission.id);
    const verifyMs = Math.round((performance.now() - tVer0) * 100) / 100;

    const tInt0 = performance.now();
    const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
    const integrityMs = Math.round((performance.now() - tInt0) * 100) / 100;

    console.info(
      `[PERF 10000] create=${contractCreateMs}ms ingest=${ingestMs}ms verify=${verifyMs}ms integrity=${integrityMs}ms`
    );

    expect(sub.deliverableCount).toBe(10000);
    expect(ver.accepted).toBe(9500);
    expect(ver.reviewRequired).toBe(500);
    expect(integrity.valid).toBe(true);
    expect(verifyMs).toBeLessThan(20000);
  }, 30000);
});
