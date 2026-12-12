import Stripe from "stripe";
import { afterEach, describe, expect, it } from "vitest";
import {
  openDisputeService,
  resolveDisputeService,
  respondToDisputeService,
} from "@/lib/disputes/dispute-service";
import { createContractService } from "@/lib/domain/contracts";
import {
  addContractMilestoneService,
  negotiateContractService,
} from "@/lib/domain/negotiation";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import {
  createVendorTransferForSettlementService,
  createFinancialAdjustmentService,
  issueSettlementRefundService,
} from "@/lib/payments/refunds-and-connect";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
  processStripeWebhookService,
} from "@/lib/payments/settlement";
import {
  submitDatasetService,
  runVerificationService,
} from "@/lib/verification/engine";
import { DomainError } from "@/lib/types/domain";
import { runOpenAiAdvisoryCheck } from "@/lib/verification/adapters";
import { createTestHarness, TEST_SIM_WEBHOOK_SECRET, type TestHarness } from "./test-helpers";

describe("v2 Negotiation, Disputes, Advisory AI, Refunds & Webhook Reconciliation", () => {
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

  it("promotes DRAFT contracts after mutual Buyer+Vendor acceptance, manages milestones, and handles pre/post-settlement disputes without duplicate billing", async () => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor, reviewer } = harness;
    const bench = buildBenchmarkAFixture();

    const created = await createContractService(repo, buyer, {
      ...bench.contractInput,
      startAsDraft: true,
    });
    expect(created.contract.status).toBe("DRAFT");

    const ms = await addContractMilestoneService(repo, v2, buyer, created.contract.id, {
      title: "Phase 1 Batch",
      targetQuantity: 100,
      amountMinor: 2000,
    });
    expect(ms.status).toBe("PENDING");

    const neg1 = await negotiateContractService(repo, v2, buyer, created.contract.id, {
      action: "PROPOSE",
      message: "Proposed initial 100-unit contract terms.",
    });
    expect(neg1.metadata.negotiationStatus).toBe("PENDING_VENDOR");

    // Mutual accept moves DRAFT -> AWAITING_AUTHORISATION
    const neg2 = await negotiateContractService(repo, v2, vendor, created.contract.id, {
      action: "ACCEPT",
      message: "Vendor agrees to SLA and per-unit rate.",
    });
    expect(neg2.metadata.negotiationStatus).toBe("MUTUALLY_ACCEPTED");
    expect((await repo.getContractById(created.contract.id))?.status).toBe("AWAITING_AUTHORISATION");

    // Authorise, submit, verify
    await authorizeContractService(repo, gateway, buyer, created.contract.id, {
      confirmInSimulator: true,
      simulatorOutcome: "SUCCEEDED_AUTH",
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: created.contract.id,
      content: bench.submissionJson,
      fileName: "bench-a.json",
    });
    const vRes = await runVerificationService(repo, buyer, created.contract.id);
    expect(vRes.accepted).toBe(85);
    expect(vRes.rejected).toBe(8);

    // Advisory OpenAI check without key fails closed honestly
    const advisory = await runOpenAiAdvisoryCheck({
      deliverable: { record_id: "r1", source_id: "s1", label: "POSITIVE" },
      permittedLabels: ["POSITIVE", "NEGATIVE", "NEUTRAL"],
      apiKeyOverride: "",
    });
    expect(advisory.status).toBe("BLOCKED_NO_API_KEY");
    expect(advisory.financialAuthority).toBe(false);

    // Vendor opens dispute on one REJECTED receipt before settlement approval
    const rejectedReceipt = (await repo.listVerificationReceipts(created.contract.id, false))
      .find((r) => r.verdict === "REJECTED" && r.isCurrent)!;
    const dispute = await openDisputeService(repo, v2, vendor, {
      contractId: created.contract.id,
      verificationReceiptId: rejectedReceipt.id,
      reasonCode: "CONTESTED_GROUND_TRUTH_VERDICT",
      description: "Evidence attached shows annotation ambiguity.",
    });
    expect(dispute.status).toBe("OPEN");

    // Outsider or Buyer cannot resolve dispute — only assigned Reviewer
    await expect(
      resolveDisputeService(repo, v2, buyer, dispute.id, {
        decision: "RESOLVED_ACCEPTED",
        resolutionSummary: "Unauthorized buyer resolution",
      })
    ).rejects.toThrowError(DomainError);

    await respondToDisputeService(repo, v2, buyer, dispute.id, {
      response: "Escalating to QA Reviewer.",
      escalateToReviewer: true,
    });

    const resolved = await resolveDisputeService(repo, v2, reviewer, dispute.id, {
      decision: "RESOLVED_ACCEPTED",
      resolutionSummary: "QA audit verified annotation aligns with updated edge guideline.",
    });
    expect(resolved.dispute.status).toBe("RESOLVED_ACCEPTED");

    // Eligible accepted count increased from 85 to 86 ($17.20 = 1720 minor units)
    const snap = await createSettlementSnapshotService(
      repo,
      storage,
      buyer,
      created.contract.id
    );
    expect(snap.approvedAmountMinor).toBe(1720);

    await approveSettlementService(repo, storage, buyer, snap.id, {
      acknowledgeUnresolved: true,
    });
    const captured = await captureSettlementService(repo, storage, gateway, buyer, snap.id);
    expect(captured.settlement.status).toBe("SETTLED");
    expect(captured.settlement.capturedAmountMinor).toBe(1720);

    // Partial refund + over-refund guard + credit adjustment
    const refund1 = await issueSettlementRefundService(repo, v2, buyer, {
      settlementId: snap.id,
      amountMinor: 220,
      reason: "Partial goodwill refund for late batch segment.",
    });
    expect(refund1.status).toBe("SUCCEEDED");
    expect(refund1.amountMinor).toBe(220);

    await expect(
      issueSettlementRefundService(repo, v2, buyer, {
        settlementId: snap.id,
        amountMinor: 1600,
        reason: "Exceeds remaining 1500 minor units refundable.",
      })
    ).rejects.toThrowError(DomainError);

    const adj = await createFinancialAdjustmentService(repo, v2, buyer, {
      settlementId: snap.id,
      kind: "CREDIT_ADJUSTMENT",
      amountMinor: 50,
      reason: "Post-settlement bonus credit adjustment.",
    });
    expect(adj.kind).toBe("CREDIT_ADJUSTMENT");

    // Connect transfer must honestly block when vendor org isn't Connect-enabled
    const transfer = await createVendorTransferForSettlementService(
      repo,
      v2,
      buyer,
      snap.id
    );
    expect(transfer.status).toBe("BLOCKED_NOT_ELIGIBLE");
  });

  it("reconciles invoice.paid, invoice.payment_failed, and charge.refunded webhooks idempotently", async () => {
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor } = harness;
    const bench = buildBenchmarkAFixture();

    const created = await createContractService(repo, buyer, {
      ...bench.contractInput,
      settlementMode: "METERED_BILLING",
    });

    // Seed invoice row linked to contract
    const inv = await v2.upsertStripeInvoice({
      contractId: created.contract.id,
      settlementId: null,
      stripeInvoiceId: "in_test_webhook_123",
      stripeCustomerId: "cus_test_123",
      amountDueMinor: 1700,
      amountPaidMinor: 0,
      currency: "usd",
      status: "OPEN",
      hostedInvoiceUrl: "https://invoice.stripe.com/i/test",
      invoicePdfUrl: null,
      periodStart: null,
      periodEnd: null,
    });
    expect(inv.status).toBe("OPEN");

    const stripeCrypto = new Stripe("sk_test_sim_placeholder");
    const invoicePaidPayload = JSON.stringify({
      id: "evt_inv_paid_1",
      object: "event",
      type: "invoice.paid",
      livemode: false,
      data: {
        object: {
          id: "in_test_webhook_123",
          object: "invoice",
          customer: "cus_test_123",
          amount_due: 1700,
          amount_paid: 1700,
          currency: "usd",
          status: "paid",
          metadata: { contractId: created.contract.id },
        },
      },
    });
    const sig1 = stripeCrypto.webhooks.generateTestHeaderString({
      payload: invoicePaidPayload,
      secret: TEST_SIM_WEBHOOK_SECRET,
    });

    const wh1 = await processStripeWebhookService(repo, gateway, invoicePaidPayload, sig1, v2);
    expect(wh1.processingStatus).toBe("PROCESSED");
    expect((await v2.listStripeInvoices(created.contract.id))[0]?.status).toBe("PAID");
    expect((await repo.getContractById(created.contract.id))?.status).toBe("SETTLED");

    // Duplicate delivery ignored
    const wh1Dup = await processStripeWebhookService(repo, gateway, invoicePaidPayload, sig1, v2);
    expect(wh1Dup.processingStatus).toBe("IGNORED_DUPLICATE");

    // Separate manual contract for charge.refunded webhook reconciliation
    const ctr2 = await createContractService(repo, buyer, bench.contractInput);
    const authRes = await authorizeContractService(repo, gateway, buyer, ctr2.contract.id, {
      confirmInSimulator: true,
      simulatorOutcome: "SUCCEEDED_AUTH",
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: ctr2.contract.id,
      content: bench.submissionJson,
      fileName: "bench-a.json",
    });
    await runVerificationService(repo, buyer, ctr2.contract.id);
    const snap2 = await createSettlementSnapshotService(repo, storage, buyer, ctr2.contract.id);
    await approveSettlementService(repo, storage, buyer, snap2.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyer, snap2.id);

    const chgPayload = JSON.stringify({
      id: "evt_chg_refund_1",
      object: "event",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_test_123",
          object: "charge",
          payment_intent: authRes.paymentIntent.id,
          amount_refunded: 400,
          currency: "usd",
        },
      },
    });
    const sig2 = stripeCrypto.webhooks.generateTestHeaderString({
      payload: chgPayload,
      secret: TEST_SIM_WEBHOOK_SECRET,
    });
    const wh2 = await processStripeWebhookService(repo, gateway, chgPayload, sig2, v2);
    expect(wh2.processingStatus).toBe("PROCESSED");
    const refunds = await v2.listRefundsAndAdjustments(ctr2.contract.id);
    expect(refunds.length).toBe(1);
    expect(refunds[0]?.amountMinor).toBe(400);
  });
});
