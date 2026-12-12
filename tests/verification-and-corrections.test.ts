import { afterEach, describe, expect, it } from "vitest";
import { createContractService } from "@/lib/domain/contracts";
import {
  buildBenchmarkAFixture,
  buildBenchmarkBFixture,
} from "@/lib/fixtures/datasets";
import { authorizeContractService } from "@/lib/payments/settlement";
import { DomainError } from "@/lib/types/domain";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";
import { reviewReceiptService } from "@/lib/verification/review";
import { createTestHarness, type TestHarness } from "./test-helpers";

describe("Contracts, Verification, Human Review, Corrections & Fixtures", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("AT-01 & AT-02: creates valid contract with integer minor units and rejects invalid contracts", async () => {
    harness = await createTestHarness();
    const fixtureA = buildBenchmarkAFixture();

    const { contract, policy, manifestCount } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureA.contractInput
    );
    expect(contract.orderedQuantity).toBe(100);
    expect(contract.unitPriceMinor).toBe(20);
    expect(contract.maximumAmountMinor).toBe(2000);
    expect(policy.lockedAt).toBeTruthy();
    expect(manifestCount).toBe(100);

    // Negative price rejected
    await expect(
      createContractService(harness!.repo, harness!.buyer, {
        ...fixtureA.contractInput,
        unitPriceMinor: -50,
      })
    ).rejects.toThrowError(DomainError);

    // Unsupported currency rejected
    await expect(
      createContractService(harness!.repo, harness!.buyer, {
        ...fixtureA.contractInput,
        currency: "eur",
      })
    ).rejects.toThrowError(DomainError);

    // Non-buyer cannot create contract
    await expect(
      createContractService(harness!.repo, harness!.vendor, fixtureA.contractInput)
    ).rejects.toThrowError(/Buyer/);
  });

  it("AT-04, AT-05, AT-06, AT-21: verifies Benchmark A (85/8/4/3) in < 3s, rejects duplicate upload inflation, works with no AI key", async () => {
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

    // Submission 1 (Benchmark A JSON)
    const sub1 = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: fixtureA.submissionFileName,
      content: fixtureA.submissionJson,
    });
    expect(sub1.deliverableCount).toBe(100);

    // Benchmark deterministic verification duration < 3,000ms (with no OpenAI key AT-21)
    const start = Date.now();
    const summary = await runVerificationService(
      harness.repo,
      harness.buyer,
      contract.id,
      sub1.submission.id
    );
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(3000);

    expect(summary.accepted).toBe(85);
    expect(summary.rejected).toBe(8);
    expect(summary.duplicate).toBe(4);
    expect(summary.reviewRequired).toBe(3);
    expect(summary.totalAcceptedContractUnits).toBe(85);
    expect(summary.eligibleSettlementMinor).toBe(1700);

    // AT-06: Upload exact same dataset a second time -> 0 additional billable units
    const sub2 = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: "duplicate_upload.json",
      content: fixtureA.submissionJson,
    });
    const summary2 = await runVerificationService(
      harness.repo,
      harness.buyer,
      contract.id,
      sub2.submission.id
    );
    expect(summary2.accepted).toBe(0);
    expect(summary2.totalAcceptedContractUnits).toBe(85);
    expect(summary2.eligibleSettlementMinor).toBe(1700);
  });

  it("supports CSV upload and prevents unknown source identities and ground-truth leakage", async () => {
    harness = await createTestHarness();
    const { contract } = await createContractService(harness.repo, harness.buyer, {
      title: "CSV Ground Truth Privacy Test",
      orderedQuantity: 5,
      unitPriceMinor: 50,
      currency: "usd",
      rules: {
        permittedLabels: ["GOOD", "BAD"],
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
      },
      referenceItems: [
        { sourceId: "src-1", expectedLabel: "GOOD" },
        { sourceId: "src-2", expectedLabel: "BAD" },
        { sourceId: "src-3", expectedLabel: "GOOD" },
      ],
    });

    await authorizeContractService(harness.repo, harness.gateway, harness.buyer, contract.id, {
      confirmInSimulator: true,
    });

    const csv = [
      "record_id,source_id,label,confidence",
      "r1,src-1,GOOD,0.95",
      "r2,src-2,GOOD,0.95", // mismatches private expectedLabel 'BAD'
      "r3,vendor-invented-99,GOOD,0.99", // unknown source identity
    ].join("\n");

    const sub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: "batch.csv",
      content: csv,
    });

    const summary = await runVerificationService(
      harness.repo,
      harness.vendor,
      contract.id,
      sub.submission.id
    );
    expect(summary.accepted).toBe(1);
    expect(summary.rejected).toBe(2);

    const receipts = await harness.repo.listVerificationReceipts(contract.id, false);
    const mismatchReceipt = receipts.find((r) => r.billableIdentity === "src-2")!;
    expect(mismatchReceipt.reasonCodes).toContain("REFERENCE_MISMATCH");
    // Ensure expected ground truth 'BAD' NEVER leaks into vendor-visible rejection reason!
    expect(mismatchReceipt.reasonSummary).not.toContain("BAD");

    const unknownReceipt = receipts.find(
      (r) => r.billableIdentity === "vendor-invented-99"
    )!;
    expect(unknownReceipt.reasonCodes).toContain("UNKNOWN_SOURCE_IDENTITY");
  });

  it("AT-20: verifies second independent Benchmark B fixture cleanly from input", async () => {
    harness = await createTestHarness();
    const fixtureB = buildBenchmarkBFixture();
    const { contract } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureB.contractInput
    );

    await authorizeContractService(harness.repo, harness.gateway, harness.buyer, contract.id, {
      confirmInSimulator: true,
    });
    const sub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: fixtureB.submissionFileName,
      content: fixtureB.submissionJson,
    });
    const summary = await runVerificationService(
      harness.repo,
      harness.buyer,
      contract.id,
      sub.submission.id
    );

    expect(summary.accepted).toBe(fixtureB.expectedSummary.accepted);
    expect(summary.rejected).toBe(fixtureB.expectedSummary.rejected);
    expect(summary.duplicate).toBe(fixtureB.expectedSummary.duplicate);
    expect(summary.reviewRequired).toBe(fixtureB.expectedSummary.reviewRequired);
    expect(summary.eligibleSettlementMinor).toBe(
      fixtureB.expectedSummary.expectedSettlementMinor
    );
  });

  it("enforces reviewer assignment and supports human review & versioned corrections", async () => {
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
    const sub1 = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: fixtureA.submissionFileName,
      content: fixtureA.submissionJson,
    });
    await runVerificationService(harness.repo, harness.buyer, contract.id, sub1.submission.id);

    // 1. Vendor submits versioned correction fixing 5 rejected records (item-086..090)
    const corrSub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: contract.id,
      fileName: fixtureA.correctionFileName!,
      content: fixtureA.correctionJson!,
      isCorrection: true,
    });
    expect(corrSub.supersededCount).toBe(5);

    const corrSummary = await runVerificationService(
      harness.repo,
      harness.buyer,
      contract.id,
      corrSub.submission.id
    );
    expect(corrSummary.accepted).toBe(5);
    expect(corrSummary.totalAcceptedContractUnits).toBe(90);

    // Original historical receipts preserved with superseded link
    const historyReceipts = await harness.repo.listVerificationReceipts(contract.id, true);
    const superseded86 = historyReceipts.find(
      (r) => r.billableIdentity === "item-086" && !r.isCurrent
    );
    expect(superseded86?.verdict).toBe("REJECTED");
    expect(superseded86?.supersededByReceiptId).toBeTruthy();

    // 2. Human review on one REVIEW_REQUIRED record (item-098)
    const reviewTargets = (await harness.repo.listVerificationReceipts(contract.id, false))
      .filter((r) => r.isCurrent && r.verdict === "REVIEW_REQUIRED");
    expect(reviewTargets.length).toBe(3);

    // Buyer & Vendor cannot review!
    await expect(
      reviewReceiptService(harness!.repo, harness!.buyer, reviewTargets[0].id, {
        decision: "ACCEPTED",
        justification: "Buyer trying to approve QA directly",
      })
    ).rejects.toThrowError(DomainError);

    // Assigned reviewer approves item-098
    const newReceipt = await reviewReceiptService(
      harness.repo,
      harness.reviewer,
      reviewTargets[0].id,
      {
        decision: "ACCEPTED",
        justification: "Verified manually against domain rubric.",
      }
    );
    expect(newReceipt.verdict).toBe("ACCEPTED");
    expect(newReceipt.verificationMethod).toBe("HUMAN_REVIEW");
  });
});
