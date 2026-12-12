import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestHarness } from "./test-helpers";
import { discoverStripeCapabilitiesService } from "@/lib/stripe/capability-discovery";
import {
  checkCrossBorderEligibility,
  convertCurrencyMinorExact,
} from "@/lib/stripe/cross-border";
import {
  createBuyerSetupIntentService,
  ensureBuyerStripeCustomerService,
  recordBuyerPaymentMethodConsentService,
} from "@/lib/stripe/buyer-onboarding";
import {
  approveSettlementPlanService,
  authorizeSettlementPlanService,
  executeSettlementPlanService,
  provisionThreeVendorBenchmarkService,
} from "@/lib/stripe/settlement-plan";
import {
  evaluateDualLayerRiskService,
  overrideRiskHoldService,
} from "@/lib/stripe/dual-risk";
import {
  reverseAllocationTransferService,
  submitStripeDisputeEvidenceService,
} from "@/lib/stripe/disputes-and-reversals";
import {
  ensurePlatformSaasSubscriptionService,
  getPlatformBillingDashboardService,
  reportPlatformUsageService,
} from "@/lib/stripe/platform-billing";
import { syncStripeReconciliationService } from "@/lib/stripe/reconciliation";
import { SqliteStripeFirstStore } from "@/lib/db/stripe-first-store";
import { AuditStore } from "@/lib/db/audit-store";

describe("Stripe-First Programmable Financial Infrastructure", () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });
  it("reports CONFIGURATION_ERROR fail-closed on live/partial keys and simulator status cleanly", async () => {
    const h = await createTestHarness();
    const sf = new SqliteStripeFirstStore(h.db);

    const simCap = await discoverStripeCapabilitiesService(sf, { forceRefresh: true });
    expect(simCap.paymentMode).toBe("LOCAL_SANDBOX_SIMULATOR");
    expect(simCap.connectEnabled).toBe(false);
    expect(simCap.capabilities.some((c) => c.key === "stripe_connect")).toBe(true);

    // Partial Stripe keys must fail closed with CONFIGURATION_ERROR
    process.env.STRIPE_SECRET_KEY = "sk_test_partial_only";
    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    try {
      const errCap = await discoverStripeCapabilitiesService(sf, { forceRefresh: true });
      expect(errCap.paymentMode).toBe("CONFIGURATION_ERROR");
      expect(errCap.capabilities[0]?.status).toBe("MISSING_CREDENTIALS");
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
      process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    }
  });

  it("enforces cross-border Connect corridor eligibility and exact BigInt FX arithmetic", () => {
    const usToGb = checkCrossBorderEligibility({
      platformCountry: "US",
      vendorCountry: "GB",
      sourceCurrency: "usd",
      targetCurrency: "gbp",
      connectEnabled: true,
      fxQuotesSupported: false,
    });
    expect(usToGb.eligible).toBe(true);
    expect(usToGb.mode).toBe("CROSS_BORDER_CONNECT_ELIGIBLE");
    expect(usToGb.warnings.length).toBeGreaterThan(0);

    const usToIn = checkCrossBorderEligibility({
      platformCountry: "US",
      vendorCountry: "IN",
      sourceCurrency: "usd",
      targetCurrency: "inr",
      connectEnabled: true,
    });
    expect(usToIn.eligible).toBe(false);
    expect(usToIn.mode).toBe("CROSS_BORDER_BLOCKED");

    // 10000 cents ($100.00) * 79 / 100 = 7900 pence (£79.00)
    expect(convertCurrencyMinorExact(10000, "79", "100")).toBe(7900);
    // Half-up rounding check: 101 * 1 / 2 = 50.5 -> 51
    expect(convertCurrencyMinorExact(101, "1", "2")).toBe(51);
  });

  it("provisions buyer Customer + SetupIntent + masked PaymentMethod with explicit consent", async () => {
    const h = await createTestHarness();
    const sf = new SqliteStripeFirstStore(h.db);

    const cust = await ensureBuyerStripeCustomerService(h.v2, h.buyer);
    expect(cust.stripeCustomerId).toMatch(/^cus_sim_/);

    const setup = await createBuyerSetupIntentService(h.repo, h.v2, h.buyer);
    expect(setup.setupIntentId).toMatch(/^seti_sim_/);

    const saved = await recordBuyerPaymentMethodConsentService(h.repo, h.v2, sf, h.buyer, {
      paymentMethodId: "pm_sim_card_4242",
      setAsDefault: true,
      consentTextAccepted: true,
    });
    expect(saved.last4).toBe("4242");
    expect(saved.isDefault).toBe(true);

    // Vendor cannot access Buyer onboarding
    await expect(
      ensureBuyerStripeCustomerService(h.v2, h.vendor)
    ).rejects.toMatchObject({ code: "FORBIDDEN_BUYER_BILLING" });
  });

  it("provisions and executes the 3-vendor $10,000 -> $8,000 benchmark with partial-failure retry recovery", async () => {
    const h = await createTestHarness();
    const sf = new SqliteStripeFirstStore(h.db);

    const detail = await provisionThreeVendorBenchmarkService(
      h.repo,
      h.v2,
      sf,
      h.buyer,
      "USD_10K_BENCHMARK"
    );

    expect(detail.plan.authorisedAmountMinor).toBe(1000000);
    expect(detail.plan.verifiedCaptureMinor).toBe(800000);
    expect(detail.plan.uncapturedAuthorisationMinor).toBe(200000);
    expect(detail.plan.totalGrossVendorMinor).toBe(800000);
    expect(detail.allocations).toHaveLength(3);
    expect(detail.allocations.map((a) => a.netTransferMinor)).toEqual([300000, 250000, 250000]);
    expect(detail.allocations.map((a) => a.vendorCountry)).toEqual(["US", "GB", "CA"]);

    // Authorise & approve snapshot
    await authorizeSettlementPlanService(h.repo, h.v2, sf, h.buyer, detail.plan.id);
    await approveSettlementPlanService(h.repo, sf, h.buyer, detail.plan.id);

    // Simulate transient failure on Vendor C ONLY
    const vendorC = detail.allocations[2]!.vendorOrgId;
    const partial = await executeSettlementPlanService(h.repo, h.v2, sf, h.buyer, detail.plan.id, {
      simulateFailureVendorOrgId: vendorC,
    });
    expect(partial.plan.status).toBe("PARTIALLY_DISTRIBUTED");
    expect(partial.allocations[0]!.transferStatus).toBe("SUCCEEDED");
    expect(partial.allocations[1]!.transferStatus).toBe("SUCCEEDED");
    expect(partial.allocations[2]!.transferStatus).toBe("FAILED");

    const vendorATransferId = partial.allocations[0]!.stripeTransferId;

    // Retry ONLY failed transfers — Vendor A & B must keep their exact transfer IDs (no duplicate transfer)
    const recovered = await executeSettlementPlanService(h.repo, h.v2, sf, h.buyer, detail.plan.id, {
      retryOnlyFailed: true,
    });
    expect(recovered.plan.status).toBe("SETTLED");
    expect(recovered.allocations[0]!.stripeTransferId).toBe(vendorATransferId);
    expect(recovered.allocations[2]!.transferStatus).toBe("SUCCEEDED");
    expect(recovered.allocations[2]!.stripeTransferId).toBeTruthy();

    // Partial & capped transfer reversal
    const rev = await reverseAllocationTransferService(h.repo, sf, h.buyer, {
      allocationId: recovered.allocations[0]!.id,
      amountMinor: 50000,
      reason: "Post-settlement quality adjustment for sample rows",
    });
    expect(rev.status).toBe("SUCCEEDED");
    expect(rev.amountMinor).toBe(50000);

    await expect(
      reverseAllocationTransferService(h.repo, sf, h.buyer, {
        allocationId: recovered.allocations[0]!.id,
        amountMinor: 999999,
        reason: "Over-reversal test",
      })
    ).rejects.toMatchObject({ code: "REVERSAL_EXCEEDS_TRANSFER" });
  });

  it("triggers Dual-Layer Risk HOLD on open audit exposure and requires explicit override", async () => {
    const h = await createTestHarness();
    const sf = new SqliteStripeFirstStore(h.db);

    const detail = await provisionThreeVendorBenchmarkService(
      h.repo,
      h.v2,
      sf,
      h.buyer,
      "USD_10_SANDBOX"
    );

    const firstContractId = detail.allocations[0]!.contractId;
    const auditStore = new AuditStore(h.db);
    const auditId = `aud_risk_${Date.now()}`;
    await auditStore.create(auditId, h.buyer.organisationId, "DEMO", {
      id: auditId,
      title: "Cross-vendor duplicate alert",
      currency: "usd",
      totalInvoicedMinor: 400,
      findings: [
        {
          id: "f1",
          rule: "CROSS_VENDOR_BILLING",
          contractId: firstContractId,
          exposureMinor: 150,
          status: "OPEN",
        },
      ],
    });

    const risk = await evaluateDualLayerRiskService(h.repo, sf, h.buyer, {
      entityType: "SETTLEMENT_PLAN",
      entityId: detail.plan.id,
      auditStore,
    });
    expect(risk.combinedDecision).toBe("HOLD_FOR_REVIEW");
    expect(risk.stripeRadar.available).toBe(false); // Never fabricated!
    expect(risk.stripeRadar.riskScore).toBeNull();
    expect(risk.proofLedgerSignals.crossVendorOverlapCount).toBe(1);
    expect(risk.proofLedgerSignals.openAuditExposureMinor).toBe(150);

    // Approval blocked until risk hold cleared
    await expect(
      approveSettlementPlanService(h.repo, sf, h.buyer, detail.plan.id)
    ).rejects.toMatchObject({ code: "PLAN_RISK_HOLD_ACTIVE" });

    // Explicit override clears hold and allows approval
    const overridden = await overrideRiskHoldService(h.repo, sf, h.buyer, {
      planId: detail.plan.id,
      reason: "Verified cross-vendor overlap was distinct tranche ID.",
    });
    expect(overridden.combinedDecision).toBe("ALLOW");

    const approved = await approveSettlementPlanService(h.repo, sf, h.buyer, detail.plan.id);
    expect(approved.plan.status).toBe("APPROVED");
  });

  it("isolates Platform SaaS Billing metering, deduplicates usage events, and builds tamper-evident dispute packets without reference answers", async () => {
    const h = await createTestHarness();
    const sf = new SqliteStripeFirstStore(h.db);

    const sub = await ensurePlatformSaasSubscriptionService(h.v2, sf, h.buyer, {
      planTier: "GROWTH",
    });
    expect(sub.status).toBe("ACTIVE");
    expect(sub.unitPriceMinor).toBe(3);

    const u1 = await reportPlatformUsageService(sf, h.buyer, {
      metricType: "AUDITED_INVOICE",
      referenceEntityId: "inv_case_101",
      quantity: 25,
    });
    const u1Dup = await reportPlatformUsageService(sf, h.buyer, {
      metricType: "AUDITED_INVOICE",
      referenceEntityId: "inv_case_101",
      quantity: 25,
    });
    expect(u1Dup.id).toBe(u1.id);

    const billingDash = await getPlatformBillingDashboardService(sf, h.buyer);
    expect(billingDash.usageSummary.totalReportedUnits).toBe(25);
    expect(billingDash.usageSummary.estimatedSaasChargeMinor).toBe(75); // 25 * 3c

    // Build dispute evidence packet for Benchmark plan and verify expected_label is absent
    const planDetail = await provisionThreeVendorBenchmarkService(
      h.repo,
      h.v2,
      sf,
      h.buyer,
      "USD_10_SANDBOX"
    );
    const dispute = await submitStripeDisputeEvidenceService(h.repo, sf, h.buyer, {
      stripeDisputeId: "dp_sim_test_001",
      submitToStripe: true,
      seedContractIdForLocalDemo: planDetail.allocations[0]!.contractId,
      seedPlanIdForLocalDemo: planDetail.plan.id,
    });
    expect(dispute.evidencePacketHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(dispute.evidencePacketJson)).not.toContain("expected_label");

    const recon = await syncStripeReconciliationService(h.repo, sf, h.buyer);
    expect(recon.planStatuses.totalPlans).toBeGreaterThanOrEqual(1);
  });
});
