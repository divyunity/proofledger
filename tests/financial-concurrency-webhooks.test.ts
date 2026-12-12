import Stripe from "stripe";
import { afterEach, describe, expect, it } from "vitest";
import { createContractService } from "@/lib/domain/contracts";
import {
  buildBenchmarkAFixture,
  buildZeroAcceptanceFixture,
} from "@/lib/fixtures/datasets";
import { releaseVerifiedDatasetService } from "@/lib/integrity/verify";
import { provisionMeteredBillingForContractService } from "@/lib/payments/billing";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { issueSettlementRefundService } from "@/lib/payments/refunds-and-connect";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
  processStripeWebhookService,
  reauthorizeContractService,
} from "@/lib/payments/settlement";
import { parseSubmissionFile } from "@/lib/verification/parser";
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
  const stripe = new Stripe("sk_test_concurrency_builder");
  const rawBody = JSON.stringify(eventPayload);
  const sig = stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
  });
  return { rawBody, sig };
}

describe("Financial Concurrency, Webhook Edge Cases & Ingestion Boundaries", () => {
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

  it("serializes concurrent captureSettlementService calls so Stripe capture executes once", async () => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    harness = await createTestHarness();
    const { repo, storage, gateway, buyer, vendor } = harness;
    const bench = buildBenchmarkAFixture();

    const { contract } = await createContractService(repo, buyer, bench.contractInput);
    await authorizeContractService(repo, gateway, buyer, contract.id, {
      confirmInSimulator: true,
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: contract.id,
      fileName: bench.submissionFileName,
      content: bench.submissionJson,
    });
    await runVerificationService(repo, buyer, contract.id);
    const snap = await createSettlementSnapshotService(repo, storage, buyer, contract.id);
    await approveSettlementService(repo, storage, buyer, snap.id, {
      acknowledgeUnresolved: true,
    });

    let gatewayCaptureCalls = 0;
    const countingGateway: PaymentGateway = {
      kind: gateway.kind,
      createManualAuthIntent: (p) => gateway.createManualAuthIntent(p),
      retrieveIntent: (id) => gateway.retrieveIntent(id),
      cancelIntent: (p) => gateway.cancelIntent(p),
      verifyAndConstructWebhookEvent: (b, s) =>
        gateway.verifyAndConstructWebhookEvent(b, s),
      async captureIntent(p) {
        gatewayCaptureCalls += 1;
        return gateway.captureIntent(p);
      },
    };

    const results = await Promise.all([
      captureSettlementService(repo, storage, countingGateway, buyer, snap.id),
      captureSettlementService(repo, storage, countingGateway, buyer, snap.id),
      captureSettlementService(repo, storage, countingGateway, buyer, snap.id),
      captureSettlementService(repo, storage, countingGateway, buyer, snap.id),
    ]);

    expect(gatewayCaptureCalls).toBe(1);
    const nonReplay = results.filter((r) => !r.idempotentReplay);
    const replays = results.filter((r) => r.idempotentReplay);
    expect(nonReplay.length).toBe(1);
    expect(replays.length).toBe(3);
    expect(results.every((r) => r.settlement.capturedAmountMinor === 1700)).toBe(true);
  });

  it("serializes concurrent partial refunds so total refunds never exceed captured amount, and revokes download on 100% refund", async () => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor } = harness;
    const bench = buildBenchmarkAFixture();

    const { contract } = await createContractService(repo, buyer, bench.contractInput);
    await authorizeContractService(repo, gateway, buyer, contract.id, {
      confirmInSimulator: true,
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: contract.id,
      fileName: bench.submissionFileName,
      content: bench.submissionJson,
    });
    await runVerificationService(repo, buyer, contract.id);
    const snap = await createSettlementSnapshotService(repo, storage, buyer, contract.id);
    await approveSettlementService(repo, storage, buyer, snap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyer, snap.id);

    // Fire 3 concurrent $10 refunds against $17 captured -> only 1 succeeds ($10), 2 rejected!
    const settled = await Promise.allSettled([
      issueSettlementRefundService(repo, v2, buyer, {
        settlementId: snap.id,
        amountMinor: 1000,
        reason: "Concurrent refund request A",
      }),
      issueSettlementRefundService(repo, v2, buyer, {
        settlementId: snap.id,
        amountMinor: 1000,
        reason: "Concurrent refund request B",
      }),
      issueSettlementRefundService(repo, v2, buyer, {
        settlementId: snap.id,
        amountMinor: 1000,
        reason: "Concurrent refund request C",
      }),
    ]);

    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(2);

    // Remaining $7 can still be downloaded while partial refund only ($10 of $17)
    const preFull = await releaseVerifiedDatasetService(
      repo,
      storage,
      buyer,
      contract.id,
      v2
    );
    expect(preFull.recordCount).toBe(85);

    // Refund remaining $7 -> reaches 100% refunded ($17 of $17) -> blocks download!
    const finalRefund = await issueSettlementRefundService(repo, v2, buyer, {
      settlementId: snap.id,
      amountMinor: 700,
      reason: "Full remaining balance refund",
    });
    expect(finalRefund.amountMinor).toBe(700);

    await expect(
      releaseVerifiedDatasetService(repo, storage, buyer, contract.id, v2)
    ).rejects.toThrowError(/fully refunded/i);
  });

  it("handles cumulative charge.refunded deltas, livemode rejection, out-of-order invoice failures, and stale canceled webhooks", async () => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    harness = await createTestHarness();
    const { repo, v2, storage, gateway, buyer, vendor } = harness;
    const bench = buildBenchmarkAFixture();

    // 1. Live mode webhook strictly rejected
    const liveHook = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_live_forbidden",
      object: "event",
      type: "payment_intent.succeeded",
      livemode: true,
      data: { object: { id: "pi_any", currency: "usd", amount_received: 100 } },
    });
    await expect(
      processStripeWebhookService(repo, gateway, liveHook.rawBody, liveHook.sig, v2)
    ).rejects.toThrowError(/Live-mode.*rejected/i);

    // 2. Out-of-order invoice.payment_failed after PAID must NOT downgrade invoice or contract
    const meteredCtr = await createContractService(repo, buyer, {
      ...bench.contractInput,
      settlementMode: "METERED_BILLING",
    });
    await v2.upsertStripeInvoice({
      contractId: meteredCtr.contract.id,
      settlementId: null,
      stripeInvoiceId: "in_out_of_order_1",
      stripeCustomerId: "cus_1",
      amountDueMinor: 1700,
      amountPaidMinor: 1700,
      currency: "usd",
      status: "PAID",
      hostedInvoiceUrl: null,
      invoicePdfUrl: null,
      periodStart: null,
      periodEnd: null,
    });
    await repo.updateContractStatus({
      contractId: meteredCtr.contract.id,
      status: "SETTLED",
      actor: { id: "system", role: "SYSTEM" },
      eventType: "METERED_INVOICE_PAID",
      auditPayload: { invoiceId: "in_out_of_order_1" },
    });

    const staleFailHook = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_stale_inv_fail",
      object: "event",
      type: "invoice.payment_failed",
      livemode: false,
      data: {
        object: {
          id: "in_out_of_order_1",
          metadata: { contractId: meteredCtr.contract.id },
        },
      },
    });
    const staleFailRes = await processStripeWebhookService(
      repo,
      gateway,
      staleFailHook.rawBody,
      staleFailHook.sig,
      v2
    );
    expect(staleFailRes.processingStatus).toBe("IGNORED_DUPLICATE");
    expect((await v2.listStripeInvoices(meteredCtr.contract.id))[0]?.status).toBe("PAID");
    expect((await repo.getContractById(meteredCtr.contract.id))?.status).toBe("SETTLED");

    // 3. Cumulative charge.refunded deltas ($400 then $1000 => delta $400 + delta $600)
    const manualCtr = await createContractService(repo, buyer, bench.contractInput);
    const authRes = await authorizeContractService(
      repo,
      gateway,
      buyer,
      manualCtr.contract.id,
      { confirmInSimulator: true }
    );
    await submitDatasetService(repo, storage, vendor, {
      contractId: manualCtr.contract.id,
      fileName: bench.submissionFileName,
      content: bench.submissionJson,
    });
    await runVerificationService(repo, buyer, manualCtr.contract.id);
    const snap = await createSettlementSnapshotService(
      repo,
      storage,
      buyer,
      manualCtr.contract.id
    );
    await approveSettlementService(repo, storage, buyer, snap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyer, snap.id);

    const chg1 = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_chg_1",
      object: "event",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_cum_1",
          payment_intent: authRes.paymentIntent.id,
          amount_refunded: 400,
          currency: "usd",
        },
      },
    });
    const chg2 = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_chg_2",
      object: "event",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_cum_1",
          payment_intent: authRes.paymentIntent.id,
          amount_refunded: 1000,
          currency: "usd",
        },
      },
    });
    await processStripeWebhookService(repo, gateway, chg1.rawBody, chg1.sig, v2);
    await processStripeWebhookService(repo, gateway, chg2.rawBody, chg2.sig, v2);

    const cumRefunds = await v2.listRefundsAndAdjustments(manualCtr.contract.id);
    const sumRefunded = cumRefunds
      .filter((r) => r.kind === "REFUND" && r.status === "SUCCEEDED")
      .reduce((acc, r) => acc + r.amountMinor, 0);
    expect(cumRefunds.length).toBe(2);
    expect(sumRefunded).toBe(1000);

    // 4. Stale payment_intent.canceled from replaced PI does not cancel active contract!
    const expFix = buildBenchmarkAFixture();
    const { contract: expCtr } = await createContractService(
      repo,
      buyer,
      expFix.contractInput
    );
    const oldAuth = await authorizeContractService(repo, gateway, buyer, expCtr.id, {
      confirmInSimulator: true,
      simulatorOutcome: "EXPIRED",
    });
    await submitDatasetService(repo, storage, vendor, {
      contractId: expCtr.id,
      fileName: expFix.submissionFileName,
      content: expFix.submissionJson,
    });
    await runVerificationService(repo, buyer, expCtr.id);
    const expSnap = await createSettlementSnapshotService(
      repo,
      storage,
      buyer,
      expCtr.id
    );
    await approveSettlementService(repo, storage, buyer, expSnap.id, {
      acknowledgeUnresolved: true,
    });
    await expect(
      captureSettlementService(repo, storage, gateway, buyer, expSnap.id)
    ).rejects.toThrowError(/expired/i);

    const newAuth = await reauthorizeContractService(repo, gateway, buyer, expCtr.id, {
      confirmInSimulator: true,
      simulatorOutcome: "SUCCEEDED_AUTH",
    });
    expect(newAuth.paymentIntent.id).not.toBe(oldAuth.paymentIntent.id);

    const oldCancelHook = buildSignedWebhook(TEST_SIM_WEBHOOK_SECRET, {
      id: "evt_old_pi_canceled",
      object: "event",
      type: "payment_intent.canceled",
      livemode: false,
      data: {
        object: {
          id: oldAuth.paymentIntent.id,
          currency: "usd",
        },
      },
    });
    const staleCancelRes = await processStripeWebhookService(
      repo,
      gateway,
      oldCancelHook.rawBody,
      oldCancelHook.sig,
      v2
    );
    expect(staleCancelRes.processingStatus).toBe("IGNORED_DUPLICATE");
    expect((await repo.getContractById(expCtr.id))?.status).toBe("VERIFIED");

    // 5. Metered provisioning rejected on MANUAL_CAPTURE contract
    await expect(
      provisionMeteredBillingForContractService(repo, v2, buyer, expCtr.id)
    ).rejects.toThrowError(/METERED_BILLING mode/i);
  });

  it("parses multiline RFC 4180 CSV with BOM & quoted commas cleanly and enforces active-identity capacity", async () => {
    harness = await createTestHarness();
    const { repo, storage, gateway, buyer, vendor } = harness;

    const csvText = `\uFEFFrecord_id,source_id,label,confidence\n"r-1","item-1","POSITIVE",0.95\n"r-2","item-2","NEUTRAL",0.92\n`;
    const parsed = parseSubmissionFile("bom.csv", csvText, 100);
    expect(parsed.records.length).toBe(2);
    expect(parsed.records[0]).toMatchObject({
      record_id: "r-1",
      source_id: "item-1",
      label: "POSITIVE",
    });

    const { contract } = await createContractService(repo, buyer, {
      title: "Capacity Cap Test",
      orderedQuantity: 2,
      unitPriceMinor: 50,
      currency: "usd",
      rules: {
        permittedLabels: ["POSITIVE", "NEUTRAL"],
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 20,
      },
      referenceItems: [
        { sourceId: "item-1", expectedLabel: "POSITIVE" },
        { sourceId: "item-2", expectedLabel: "NEUTRAL" },
      ],
    });

    await authorizeContractService(repo, gateway, buyer, contract.id, {
      confirmInSimulator: true,
    });

    await submitDatasetService(repo, storage, vendor, {
      contractId: contract.id,
      fileName: "two.csv",
      content: csvText,
    });

    // Submitting a 3rd new unique source_id beyond orderedQuantity=2 MUST throw CAPACITY_EXCEEDED
    await expect(
      submitDatasetService(repo, storage, vendor, {
        contractId: contract.id,
        fileName: "overflow.json",
        content: JSON.stringify([
          { record_id: "r-1", source_id: "item-1", label: "POSITIVE", confidence: 0.9 },
          { record_id: "r-2", source_id: "item-2", label: "NEUTRAL", confidence: 0.9 },
          { record_id: "r-3", source_id: "item-3", label: "POSITIVE", confidence: 0.9 },
        ]),
      })
    ).rejects.toThrowError(/exceed|orderedQuantity|capacity/i);
  });
});
