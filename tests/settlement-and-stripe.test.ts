import Stripe from "stripe";
import { afterEach, describe, expect, it } from "vitest";
import { registerUserService } from "@/lib/auth/auth-service";
import { createContractService } from "@/lib/domain/contracts";
import {
  buildBenchmarkAFixture,
  buildSubMinimumFixture,
  buildZeroAcceptanceFixture,
} from "@/lib/fixtures/datasets";
import { releaseVerifiedDatasetService } from "@/lib/integrity/verify";
import { StripeSandboxGateway, type PaymentGateway } from "@/lib/payments/gateway";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
  processStripeWebhookService,
  reauthorizeContractService,
} from "@/lib/payments/settlement";
import { DomainError } from "@/lib/types/domain";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";
import {
  createTestHarness,
  TEST_SIM_WEBHOOK_SECRET,
  type TestHarness,
} from "./test-helpers";

function buildSignedWebhook(
  secret: string,
  eventPayload: Record<string, unknown>
): { rawBody: string; sig: string } {
  const stripe = new Stripe("sk_test_webhook_builder");
  const rawBody = JSON.stringify(eventPayload);
  const sig = stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
  });
  return { rawBody, sig };
}

describe("Settlement, Stripe Partial Capture, Webhooks & Isolation", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  async function setupBenchmarkASettlement(h: TestHarness) {
    const fixtureA = buildBenchmarkAFixture();
    const { contract } = await createContractService(h.repo, h.buyer, fixtureA.contractInput);
    const authRes = await authorizeContractService(
      h.repo,
      h.gateway,
      h.buyer,
      contract.id,
      { confirmInSimulator: true }
    );
    const sub = await submitDatasetService(h.repo, h.storage, h.vendor, {
      contractId: contract.id,
      fileName: fixtureA.submissionFileName,
      content: fixtureA.submissionJson,
    });
    await runVerificationService(h.repo, h.buyer, contract.id, sub.submission.id);
    const snapshot = await createSettlementSnapshotService(h.repo, h.storage, h.buyer, contract.id);
    return { contract, authRes, snapshot };
  }

  it("AT-03, AT-07, AT-09, AT-10, AT-11, AT-15, AT-16, AT-19: full partial-capture lifecycle ($17 of $20)", async () => {
    harness = await createTestHarness();
    const { contract, authRes, snapshot } = await setupBenchmarkASettlement(harness);

    expect(authRes.paymentIntent.status).toBe("requires_capture");
    expect(authRes.paymentIntent.amountCapturableMinor).toBe(2000);
    expect(snapshot.approvedAmountMinor).toBe(1700);
    expect(snapshot.excludedUnresolvedCount).toBe(3);

    // AT-15: Download before payment must fail!
    await expect(
      releaseVerifiedDatasetService(harness.repo, harness.storage, harness.buyer, contract.id)
    ).rejects.toThrowError(DomainError);

    // AT-09: Approving without acknowledging 3 unresolved records fails
    await expect(
      approveSettlementService(harness.repo, harness.storage, harness.buyer, snapshot.id, {
        acknowledgeUnresolved: false,
      })
    ).rejects.toThrowError(/REVIEW_REQUIRED/);

    // Approve with acknowledgement -> freezes snapshot
    const approved = await approveSettlementService(
      harness.repo,
      harness.storage,
      harness.buyer,
      snapshot.id,
      { acknowledgeUnresolved: true }
    );
    expect(approved.status).toBe("APPROVED");

    // Post-approval corrections are strictly rejected!
    await expect(
      submitDatasetService(harness.repo, harness.storage, harness.vendor, {
        contractId: contract.id,
        fileName: "late_fix.json",
        content: JSON.stringify([
          { record_id: "r", source_id: "item-086", label: "SENTIMENT_POSITIVE" },
        ]),
        isCorrection: true,
      })
    ).rejects.toThrowError(/cannot receive submissions in status APPROVED/i);

    // AT-19: Unauthorised capture by Vendor, Reviewer, or Admin is denied
    await expect(
      captureSettlementService(
        harness.repo,
        harness.storage,
        harness.gateway,
        harness.vendor,
        snapshot.id
      )
    ).rejects.toThrowError(/FORBIDDEN_FINANCIAL_ACTION|not permitted/);

    await expect(
      captureSettlementService(
        harness.repo,
        harness.storage,
        harness.gateway,
        harness.admin,
        snapshot.id
      )
    ).rejects.toThrowError(/not permitted/);

    // AT-08: Overcapture / tampered client capture amount rejected
    await expect(
      captureSettlementService(
        harness.repo,
        harness.storage,
        harness.gateway,
        harness.buyer,
        snapshot.id,
        { amountToCaptureMinor: 2000 }
      )
    ).rejects.toThrowError(/Client capture amount \(2000\) rejected/);

    // AT-10: Capture exact verified $17.00 (1,700 cents)
    const captureRes = await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      snapshot.id
    );
    expect(captureRes.settlement.status).toBe("SETTLED");
    expect(captureRes.settlement.capturedAmountMinor).toBe(1700);
    expect(captureRes.idempotentReplay).toBe(false);

    // AT-11: Replay capture request -> idempotent, zero duplicate charge
    const replayRes = await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      snapshot.id
    );
    expect(replayRes.idempotentReplay).toBe(true);
    expect(replayRes.settlement.capturedAmountMinor).toBe(1700);

    // AT-16: Download after reconciliation exports exactly 85 accepted records
    const exported = await releaseVerifiedDatasetService(
      harness.repo,
      harness.storage,
      harness.buyer,
      contract.id
    );
    expect(exported.recordCount).toBe(85);
    expect(exported.capturedAmountMinor).toBe(1700);
    expect(exported.records.every((r) => r.billableAmountMinor === 20)).toBe(true);
  });

  it("AT-12, AT-13, AT-14 & out-of-order webhooks: validates signatures, deduplicates events, and locks dataset on mismatch", async () => {
    harness = await createTestHarness();
    const { contract, snapshot } = await setupBenchmarkASettlement(harness);
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, snapshot.id, {
      acknowledgeUnresolved: true,
    });

    // AT-12: Invalid webhook signature rejected
    await expect(
      processStripeWebhookService(
        harness!.repo,
        harness!.gateway,
        JSON.stringify({ id: "evt_bad", type: "payment_intent.succeeded" }),
        "t=1,v1=invalid"
      )
    ).rejects.toThrowError(/signature verification failed/);

    // Capture in deferred webhook mode -> stays CAPTURE_PENDING
    const pendingRes = await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      snapshot.id,
      { deferWebhookReconciliation: true }
    );
    expect(pendingRes.settlement.status).toBe("CAPTURE_PENDING");

    // Download still blocked while CAPTURE_PENDING
    await expect(
      releaseVerifiedDatasetService(harness.repo, harness.storage, harness.buyer, contract.id)
    ).rejects.toThrowError(/Dataset download is gated until verified payment capture/);

    // AT-14: Webhook reports wrong amount (1500 instead of 1700) -> RECONCILIATION_REQUIRED
    const mismatchPayload = {
      id: "evt_mismatch_01",
      object: "event",
      type: "payment_intent.succeeded",
      livemode: false,
      data: {
        object: {
          id: snapshot.stripePaymentIntentId,
          object: "payment_intent",
          amount_received: 1500,
          currency: "usd",
          status: "succeeded",
        },
      },
    };
    const signedMismatch = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, mismatchPayload);
    const mismatchRes = await processStripeWebhookService(
      harness.repo,
      harness.gateway,
      signedMismatch.rawBody,
      signedMismatch.sig
    );
    expect(mismatchRes.processingStatus).toBe("RECONCILIATION_MISMATCH");

    // Dataset MUST remain locked!
    await expect(
      releaseVerifiedDatasetService(harness.repo, harness.storage, harness.buyer, contract.id)
    ).rejects.toThrowError(/payment reconciliation detected a mismatch/);

    // Valid reconciliation webhook arrives with exact 1700 cents
    const validPayload = {
      id: "evt_valid_02",
      object: "event",
      type: "payment_intent.succeeded",
      livemode: false,
      data: {
        object: {
          id: snapshot.stripePaymentIntentId,
          object: "payment_intent",
          amount_received: 1700,
          currency: "usd",
          status: "succeeded",
        },
      },
    };
    const signedValid = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, validPayload);
    const okRes = await processStripeWebhookService(
      harness.repo,
      harness.gateway,
      signedValid.rawBody,
      signedValid.sig
    );
    expect(okRes.processingStatus).toBe("PROCESSED");

    // AT-13: Replaying exact same valid webhook -> IGNORED_DUPLICATE, zero duplicate effect
    const replayWebhook = await processStripeWebhookService(
      harness.repo,
      harness.gateway,
      signedValid.rawBody,
      signedValid.sig
    );
    expect(replayWebhook.processingStatus).toBe("IGNORED_DUPLICATE");

    // Out-of-order delayed payment_failed arriving after SETTLED -> ignored safely
    const lateFail = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_late_fail_03",
      object: "event",
      type: "payment_intent.payment_failed",
      livemode: false,
      data: {
        object: {
          id: snapshot.stripePaymentIntentId,
          object: "payment_intent",
          currency: "usd",
          status: "requires_payment_method",
        },
      },
    });
    const lateFailRes = await processStripeWebhookService(
      harness.repo,
      harness.gateway,
      lateFail.rawBody,
      lateFail.sig
    );
    expect(lateFailRes.processingStatus).toBe("IGNORED_DUPLICATE");
    expect((await harness.repo.getSettlementById(snapshot.id))?.status).toBe("SETTLED");
  });

  it("AT-18 & sub-minimum: cancels $0.00 authorisation and blocks $0.40 positive settlement", async () => {
    harness = await createTestHarness();

    // 1. Zero acceptance -> cancels authorisation
    const zeroFix = buildZeroAcceptanceFixture();
    const { contract: zeroCtr } = await createContractService(
      harness.repo,
      harness.buyer,
      zeroFix.contractInput
    );
    await authorizeContractService(harness.repo, harness.gateway, harness.buyer, zeroCtr.id, {
      confirmInSimulator: true,
    });
    const zSub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: zeroCtr.id,
      fileName: zeroFix.submissionFileName,
      content: zeroFix.submissionJson,
    });
    await runVerificationService(harness.repo, harness.buyer, zeroCtr.id, zSub.submission.id);
    const zSnap = await createSettlementSnapshotService(
      harness.repo,
      harness.storage,
      harness.buyer,
      zeroCtr.id
    );
    expect(zSnap.approvedAmountMinor).toBe(0);
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, zSnap.id);
    const zCapture = await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      zSnap.id
    );
    expect(zCapture.cancelledZeroValue).toBe(true);
    expect(zCapture.contract.status).toBe("CANCELLED");

    // 2. Sub-minimum positive ($0.40) -> blocks capture with actionable explanation
    const subFix = buildSubMinimumFixture();
    const { contract: subCtr } = await createContractService(
      harness.repo,
      harness.buyer,
      subFix.contractInput
    );
    await authorizeContractService(harness.repo, harness.gateway, harness.buyer, subCtr.id, {
      confirmInSimulator: true,
    });
    const sSub = await submitDatasetService(harness.repo, harness.storage, harness.vendor, {
      contractId: subCtr.id,
      fileName: subFix.submissionFileName,
      content: subFix.submissionJson,
    });
    await runVerificationService(harness.repo, harness.buyer, subCtr.id, sSub.submission.id);
    const sSnap = await createSettlementSnapshotService(
      harness.repo,
      harness.storage,
      harness.buyer,
      subCtr.id
    );
    expect(sSnap.approvedAmountMinor).toBe(40);
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, sSnap.id);

    await expect(
      captureSettlementService(
        harness.repo,
        harness.storage,
        harness.gateway,
        harness.buyer,
        sSnap.id
      )
    ).rejects.toThrowError(/50 cents \(\$0\.50\)/);
  });

  it("handles expired authorisation replacement while preserving verified deliverables", async () => {
    harness = await createTestHarness();
    const fixtureA = buildBenchmarkAFixture();
    const { contract } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureA.contractInput
    );

    const auth1 = await authorizeContractService(
      harness.repo,
      harness.gateway,
      harness.buyer,
      contract.id,
      { confirmInSimulator: true, simulatorOutcome: "EXPIRED" }
    );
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

    // Capture fails because PI expired
    await expect(
      captureSettlementService(
        harness.repo,
        harness.storage,
        harness.gateway,
        harness.buyer,
        snap.id
      )
    ).rejects.toThrowError(/expired/i);

    expect((await harness.repo.getContractById(contract.id))?.status).toBe("AUTHORISATION_EXPIRED");

    // Reauthorise with replacement PI -> restores VERIFIED state, preserves all 85 accepted receipts!
    const reauth = await reauthorizeContractService(
      harness.repo,
      harness.gateway,
      harness.buyer,
      contract.id,
      { confirmInSimulator: true, simulatorOutcome: "SUCCEEDED_AUTH" }
    );
    expect(reauth.paymentIntent.id).not.toBe(auth1.paymentIntent.id);
    expect(reauth.contract.status).toBe("VERIFIED");

    const snap2 = await createSettlementSnapshotService(
      harness.repo,
      harness.storage,
      harness.buyer,
      contract.id
    );
    expect(snap2.approvedAmountMinor).toBe(1700);
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, snap2.id, {
      acknowledgeUnresolved: true,
    });
    const cap2 = await captureSettlementService(
      harness.repo,
      harness.storage,
      harness.gateway,
      harness.buyer,
      snap2.id
    );
    expect(cap2.settlement.status).toBe("SETTLED");
  });

  it("recovers cleanly from capture network timeout by retrieving existing PaymentIntent", async () => {
    harness = await createTestHarness();
    const { snapshot } = await setupBenchmarkASettlement(harness);
    await approveSettlementService(harness.repo, harness.storage, harness.buyer, snapshot.id, {
      acknowledgeUnresolved: true,
    });

    // Wrap simulator gateway so captureIntent succeeds remotely on Stripe side THEN throws timeout!
    const baseGateway = harness.gateway;
    const flakyGateway: PaymentGateway = {
      kind: baseGateway.kind,
      createManualAuthIntent: (p) => baseGateway.createManualAuthIntent(p),
      retrieveIntent: (id) => baseGateway.retrieveIntent(id),
      cancelIntent: (p) => baseGateway.cancelIntent(p),
      verifyAndConstructWebhookEvent: (b, s) =>
        baseGateway.verifyAndConstructWebhookEvent(b, s),
      async captureIntent(p) {
        await baseGateway.captureIntent(p);
        throw new DomainError("NETWORK_TIMEOUT", 504, "Simulated Stripe socket timeout");
      },
    };

    const res = await captureSettlementService(
      harness.repo,
      harness.storage,
      flakyGateway,
      harness.buyer,
      snapshot.id
    );
    expect(res.settlement.status).toBe("SETTLED");
    expect(res.settlement.capturedAmountMinor).toBe(1700);
  });

  it("AT-22 & duplicate billing across receipt versions: enforces billable_identity allocation & billing mode exclusivity", async () => {
    harness = await createTestHarness();
    const { contract, snapshot } = await setupBenchmarkASettlement(harness);

    // Attempting a second snapshot in METERED_BILLING mode fails
    await expect(
      createSettlementSnapshotService(
        harness.repo,
        harness.storage,
        harness.buyer,
        contract.id,
        "METERED_BILLING"
      )
    ).rejects.toThrowError(/Contract settlement mode is locked to MANUAL_CAPTURE/);

    // Direct test: even if a brand-new receipt version exists for an already allocated billableIdentity,
    // billable_identity_allocations partial unique index prevents double allocation across receipt versions or modes!
    const existingItem = (await harness.repo.listSettlementItems(snapshot.id))[0];
    const originalReceipt = (await harness.repo.getVerificationReceiptById(
      existingItem.verificationReceiptId
    ))!;
    const newerReceiptId = "rcp_newer_version_test";
    (harness.repo as unknown as { db: import("better-sqlite3").Database }).db
      .prepare(
        `INSERT INTO verification_receipts (
          id, contract_id, submission_id, deliverable_id, billable_identity, policy_id, policy_version,
          verdict, reason_codes_json, reason_summary, evidence_hash, verification_method,
          reviewer_id, review_justification, billable_amount_minor, is_current, superseded_by_receipt_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACCEPTED', '["VALID_REFERENCE_MATCH"]', 'v2 test', 'hash_v2', 'DETERMINISTIC', NULL, NULL, 20, 0, NULL, ?)`
      )
      .run(
        newerReceiptId,
        originalReceipt.contractId,
        originalReceipt.submissionId,
        originalReceipt.deliverableId,
        originalReceipt.billableIdentity,
        originalReceipt.policyId,
        originalReceipt.policyVersion,
        new Date().toISOString()
      );

    await expect(
      harness!.repo.createSettlementSnapshot({
        settlement: {
          ...snapshot,
          id: "stl_duplicate_attempt",
          settlementMode: "METERED_BILLING",
        },
        items: [
          {
            id: "sit_dup_1",
            settlementId: "stl_duplicate_attempt",
            verificationReceiptId: newerReceiptId,
            billableIdentity: existingItem.billableIdentity,
            billableAmountMinor: 20,
          },
        ],
        allocations: [
          {
            id: "alc_dup_1",
            contractId: contract.id,
            billableIdentity: existingItem.billableIdentity,
            settlementId: "stl_duplicate_attempt",
            verificationReceiptId: newerReceiptId,
            settlementMode: "METERED_BILLING",
            allocatedAmountMinor: 20,
            status: "LOCKED",
            createdAt: new Date().toISOString(),
          },
        ],
        actor: { id: harness!.buyer.userId, role: "BUYER" },
      })
    ).rejects.toThrowError(/already allocated/);
  });

  it("isolates real Stripe settlements from simulator gateway & demo fixture resets", async () => {
    harness = await createTestHarness();

    // 1. Demo contract under LOCAL_SIMULATOR
    await setupBenchmarkASettlement(harness);

    // 2. Real SANDBOX contract created by registered non-demo Buyer & Vendor recorded with STRIPE_SANDBOX gateway
    const fixtureA = buildBenchmarkAFixture();
    const realVendor = await registerUserService(
      harness.repo,
      harness.v2,
      {
        email: "sandbox-vendor@realorg.test",
        password: "Password!123",
        displayName: "Sandbox Vendor",
        role: "VENDOR",
        organisationName: "Real Sandbox Vendor Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    const { contract: stripeContract } = await createContractService(
      harness.repo,
      harness.outsiderBuyer,
      {
        ...fixtureA.contractInput,
        title: "Real Stripe Sandbox Contract",
        vendorId: realVendor.actor.userId,
        reviewerId: undefined,
        workspaceScope: "SANDBOX",
      }
    );
    await harness.repo.updateContractAuthState({
      contractId: stripeContract.id,
      status: "AUTHORISED",
      stripePaymentIntentId: "pi_real_stripe_sandbox_123",
      authorisedAmountMinor: 2000,
      paymentGateway: "STRIPE_SANDBOX",
      actor: { id: harness.outsiderBuyer.userId, role: "BUYER" },
      eventType: "PAYMENT_AUTHORISED",
      auditPayload: { pi: "pi_real_stripe_sandbox_123" },
    });

    // Simulator gateway MUST NOT capture/authorize/touch a STRIPE_SANDBOX contract!
    await expect(
      authorizeContractService(
        harness.repo,
        harness.gateway,
        harness.outsiderBuyer,
        stripeContract.id,
        {}
      )
    ).rejects.toThrowError(/Contract is bound to STRIPE_SANDBOX/);

    // Simulator webhook MUST NOT alter a STRIPE_SANDBOX contract!
    const fakeSimHook = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_cross_gw_attack",
      object: "event",
      type: "payment_intent.canceled",
      livemode: false,
      data: { object: { id: "pi_real_stripe_sandbox_123", currency: "usd" } },
    });
    const hookRes = await processStripeWebhookService(
      harness.repo,
      harness.gateway,
      fakeSimHook.rawBody,
      fakeSimHook.sig
    );
    expect(hookRes.processingStatus).toBe("RECONCILIATION_MISMATCH");

    // Fixture reset MUST delete demo simulator contract while preserving SANDBOX / STRIPE_SANDBOX contract!
    const resetStats = await harness.repo.resetDemoFixturesOnly();
    expect(resetStats.deletedContracts).toBe(1);
    expect(resetStats.preservedSandboxContracts).toBe(1);
    expect(await harness.repo.getContractById(stripeContract.id)).not.toBeNull();

    // Live Stripe keys rejected by StripeSandboxGateway constructor
    expect(
      () => new StripeSandboxGateway("sk_live_forbidden", "whsec_123")
    ).toThrowError(/Live-mode Stripe keys are strictly rejected/);
  });
});
