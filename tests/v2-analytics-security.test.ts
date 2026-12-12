import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeLiveAnalytics } from "@/lib/analytics/reporting";
import { createContractService } from "@/lib/domain/contracts";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import { issueSettlementRefundService } from "@/lib/payments/refunds-and-connect";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
} from "@/lib/payments/settlement";
import {
  runVerificationService,
  submitDatasetService,
} from "@/lib/verification/engine";
import { createTestHarness, type TestHarness } from "./test-helpers";

describe("v2 Live Analytics, Background Jobs, Security & Schema Parity", () => {
  let harness: TestHarness | null = null;
  let prevSim: string | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    if (prevSim === undefined) {
      delete process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    } else {
      process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = prevSim;
    }
  });

  it("computes real database-derived analytics across buyer, vendor, and outsider scopes without leakage", async () => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor, outsiderBuyer } = harness;
    const bench = buildBenchmarkAFixture();

    // Initially zero contracts
    const emptyAnalytics = await computeLiveAnalytics(repo, v2, buyer);
    expect(emptyAnalytics.totals.totalContracts).toBe(0);
    expect(emptyAnalytics.totals.totalSettledMinor).toBe(0);

    const created = await createContractService(repo, buyer, bench.contractInput);
    await authorizeContractService(repo, gateway, buyer, created.contract.id, {
      confirmInSimulator: true,
      simulatorOutcome: "SUCCEEDED_AUTH",
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: created.contract.id,
      content: bench.submissionJson,
      fileName: "bench-a.json",
    });
    await runVerificationService(repo, buyer, created.contract.id);

    const snap = await createSettlementSnapshotService(repo, storage, buyer, created.contract.id);
    await approveSettlementService(repo, storage, buyer, snap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyer, snap.id);

    await issueSettlementRefundService(repo, v2, buyer, {
      settlementId: snap.id,
      amountMinor: 200,
      reason: "Verified analytics refund adjustment.",
    });

    const buyerAnalytics = await computeLiveAnalytics(repo, v2, buyer);
    expect(buyerAnalytics.totals.totalContracts).toBe(1);
    expect(buyerAnalytics.totals.totalVerifiedBillableMinor).toBe(1700);
    expect(buyerAnalytics.totals.totalSettledMinor).toBe(1700);
    expect(buyerAnalytics.totals.totalRefundedMinor).toBe(200);
    expect(buyerAnalytics.totals.vendorNetEarningsMinor).toBe(1500);
    expect(buyerAnalytics.qualityRates.acceptedCount).toBe(85);
    expect(buyerAnalytics.qualityRates.rejectedCount).toBe(8);
    expect(buyerAnalytics.qualityRates.duplicateCount).toBe(4);
    expect(buyerAnalytics.qualityRates.reviewRequiredCount).toBe(3);

    const vendorAnalytics = await computeLiveAnalytics(repo, v2, vendor);
    expect(vendorAnalytics.totals.vendorNetEarningsMinor).toBe(1500);

    // Unrelated buyer sees zero metrics
    const outsiderAnalytics = await computeLiveAnalytics(repo, v2, outsiderBuyer);
    expect(outsiderAnalytics.totals.totalContracts).toBe(0);
    expect(outsiderAnalytics.totals.totalSettledMinor).toBe(0);

    // Background job lifecycle transitions cleanly
    const job = await v2.createBackgroundJob({
      jobType: "BATCH_VERIFICATION",
      contractId: created.contract.id,
      payload: { test: true },
    });
    expect(job.status).toBe("QUEUED");
    const completed = await v2.updateBackgroundJob({
      id: job.id,
      status: "COMPLETED",
      progressPct: 100,
      result: { ok: true },
    });
    expect(completed.status).toBe("COMPLETED");
    expect(completed.progressPct).toBe(100);
  });

  it("keeps Supabase PostgreSQL v2 migration SQL aligned with v2 domain entities", () => {
    const mig1 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/001_initial_schema.sql"),
      "utf8"
    );
    const mig2 = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/002_v2_ecosystem.sql"),
      "utf8"
    );

    expect(mig1).toContain("CREATE TABLE IF NOT EXISTS billable_identity_allocations");
    expect(mig1).toContain("CREATE TABLE IF NOT EXISTS reference_items");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS user_sessions");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS disputes");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS billing_usage_reports");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS refunds_and_adjustments");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS connect_transfers_and_payouts");
    expect(mig2).toContain("CREATE TABLE IF NOT EXISTS email_outbox");
  });
});
