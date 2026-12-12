import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { canonicalHash, newId, sha256Hex } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { withEntityLock } from "@/lib/payments/locks";
import { checkCrossBorderEligibility } from "@/lib/stripe/cross-border";
import {
  evaluateDualLayerRiskService,
  isRiskBlockedForExecution,
} from "@/lib/stripe/dual-risk";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type {
  FeeFundingPolicy,
  SettlementPlanAllocationRecord,
  SettlementPlanRecord,
} from "@/lib/types/stripe-first";

export interface SettlementPlanDetail {
  plan: SettlementPlanRecord;
  allocations: SettlementPlanAllocationRecord[];
  latestRiskAssessment: Awaited<ReturnType<StripeFirstStore["listRiskAssessments"]>>[0] | null;
  operationJobs: Awaited<ReturnType<StripeFirstStore["listFinancialOperationJobs"]>>;
}

export async function getSettlementPlanDetailService(
  sf: StripeFirstStore,
  actor: SessionActor,
  planId: string
): Promise<SettlementPlanDetail> {
  const plan = await sf.getSettlementPlanById(planId);
  if (!plan) {
    throw new DomainError("PLAN_NOT_FOUND", 404, "Verified settlement plan not found.");
  }
  const allocations = await sf.listPlanAllocations(plan.id);
  const isAssignedVendor = allocations.some((a) => a.vendorOrgId === actor.organisationId);
  if (
    actor.role !== "ADMIN" &&
    plan.buyerOrgId !== actor.organisationId &&
    !isAssignedVendor
  ) {
    throw new DomainError(
      "FORBIDDEN_PLAN_ACCESS",
      403,
      "Settlement plan belongs to another organisation."
    );
  }
  if (actor.isDemoWorkspace && plan.workspaceScope !== "DEMO") {
    throw new DomainError("FORBIDDEN_DEMO_BOUNDARY", 403, "Demo workspace isolated.");
  }

  const risks = await sf.listRiskAssessments({ planId: plan.id });
  const operationJobs = await sf.listFinancialOperationJobs(plan.id);

  return {
    plan,
    allocations,
    latestRiskAssessment: risks[0] ?? null,
    operationJobs,
  };
}

export async function createSettlementPlanService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    title: string;
    contractIds: string[];
    currency?: string;
    feeFundingPolicy?: FeeFundingPolicy;
    platformFeeBps?: number;
    authorisedAmountMinor?: number;
  }
): Promise<SettlementPlanDetail> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_PLAN_CREATE",
      403,
      "Only Buyer or Admin may construct a Verified Settlement Plan."
    );
  }
  const uniqueContractIds = Array.from(new Set(input.contractIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueContractIds.length === 0) {
    throw new DomainError("CONTRACTS_REQUIRED", 400, "Select at least one verified contract.");
  }

  const runtime = resolvePaymentRuntimeConfig();
  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Invalid Stripe runtime configuration."
    );
  }
  const paymentGateway =
    runtime.mode === "STRIPE_TEST_SANDBOX" ? "STRIPE_SANDBOX" : "LOCAL_SIMULATOR";

  const feeFundingPolicy: FeeFundingPolicy =
    input.feeFundingPolicy || "BUYER_ABSORBS_FEES";
  const platformFeeBps = input.platformFeeBps ?? 0;
  if (!Number.isInteger(platformFeeBps) || platformFeeBps < 0 || platformFeeBps > 3000) {
    throw new DomainError("INVALID_FEE_BPS", 400, "platformFeeBps must be between 0 and 3000.");
  }

  const planId = newId("plan");
  const transferGroup = `pl_plan_${planId}`;
  const now = new Date().toISOString();
  const allocations: SettlementPlanAllocationRecord[] = [];
  let workspaceScope: "DEMO" | "SANDBOX" = actor.isDemoWorkspace ? "DEMO" : "SANDBOX";
  let buyerOrgId = actor.organisationId;
  let planCurrency = (input.currency || "usd").toLowerCase();
  let sumInvoiced = 0;
  let sumVerifiedGross = 0;
  let sumPlatformFee = 0;
  let sumContractAuth = 0;

  for (let idx = 0; idx < uniqueContractIds.length; idx++) {
    const cId = uniqueContractIds[idx]!;
    const contract = await repo.getContractById(cId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, `Contract ${cId} not found.`);
    }
    if (actor.role !== "ADMIN" && contract.buyerOrgId !== actor.organisationId) {
      throw new DomainError(
        "FORBIDDEN_CONTRACT_ACCESS",
        403,
        `Contract ${cId} belongs to a different buyer organisation.`
      );
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo workspace cannot mix with SANDBOX contracts."
      );
    }
    if (contract.settlementMode !== "MANUAL_CAPTURE") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        `Contract ${contract.id} uses METERED_BILLING; multi-vendor Capture/Transfer settlement plans require MANUAL_CAPTURE contracts.`
      );
    }
    if (idx === 0) {
      workspaceScope = contract.workspaceScope;
      buyerOrgId = contract.buyerOrgId;
      planCurrency = (input.currency || contract.currency).toLowerCase();
    } else if (contract.buyerOrgId !== buyerOrgId) {
      throw new DomainError(
        "MULTI_BUYER_NOT_ALLOWED",
        400,
        "All contracts in a single Verified Settlement Plan must belong to the same Buyer organisation."
      );
    } else if (contract.currency.toLowerCase() !== planCurrency) {
      throw new DomainError(
        "MIXED_CONTRACT_CURRENCIES",
        400,
        `Contract ${contract.id} currency (${contract.currency}) must match plan currency (${planCurrency}).`
      );
    }

    // Prevent double allocating billable identities already allocated or placed in an active plan
    const existingAllocs = await repo.listActiveAllocations(contract.id);
    const allocatedIds = new Set(existingAllocs.map((a) => a.billableIdentity));
    const currentReceipts = await repo.listVerificationReceipts(contract.id, false);
    const unallocatedAccepted = currentReceipts.filter(
      (r) => r.verdict === "ACCEPTED" && !allocatedIds.has(r.billableIdentity)
    );
    if (unallocatedAccepted.length === 0) {
      throw new DomainError(
        "NO_ELIGIBLE_ACCEPTED_WORK",
        409,
        `Contract '${contract.title}' has zero unallocated ACCEPTED verification receipts.`
      );
    }

    const invoicedMinor = contract.maximumAmountMinor;
    const verifiedGrossMinor = unallocatedAccepted.length * contract.unitPriceMinor;
    const eligibilityPctBps =
      invoicedMinor > 0 ? Math.min(10000, Math.round((verifiedGrossMinor * 10000) / invoicedMinor)) : 0;

    const allocPlatformFee = Math.floor((verifiedGrossMinor * platformFeeBps) / 10000);
    const netTransferMinor =
      feeFundingPolicy === "DEDUCT_PLATFORM_FEE_FROM_GROSS"
        ? Math.max(0, verifiedGrossMinor - allocPlatformFee)
        : verifiedGrossMinor;

    const vendorOrg = await v2.getOrganisationProfile(contract.vendorOrgId);
    const connectSession = await sf.getConnectOnboardingByOrg(contract.vendorOrgId);
    const regionMatch = vendorOrg?.description?.match(/\[REGION:([A-Z]{2})\]/);
    const vendorCountry = connectSession?.country || regionMatch?.[1] || "US";

    sumInvoiced += invoicedMinor;
    sumVerifiedGross += verifiedGrossMinor;
    sumPlatformFee += allocPlatformFee;
    sumContractAuth += Math.max(contract.authorisedAmountMinor, contract.maximumAmountMinor);

    allocations.push({
      id: newId("alloc"),
      planId,
      vendorOrgId: contract.vendorOrgId,
      vendorName: vendorOrg?.name || contract.vendorOrgId,
      vendorCountry,
      contractId: contract.id,
      settlementId: null,
      auditCaseId: null,
      sourceCurrency: planCurrency,
      targetCurrency: planCurrency,
      fxRateNumerator: "1",
      fxRateDenominator: "1",
      fxRateProvenance: "SAME_CURRENCY",
      invoicedMinor,
      verifiedGrossMinor,
      eligibilityPctBps,
      platformFeeMinor: allocPlatformFee,
      netTransferMinor,
      destinationConnectAccountId:
        connectSession?.stripeConnectAccountId || vendorOrg?.stripeConnectAccountId || null,
      transferStatus: "PENDING",
      stripeTransferId: null,
      reversedMinor: 0,
      errorMessage: null,
      evidenceReceiptIds: unallocatedAccepted.map((r) => r.id),
      createdAt: now,
      updatedAt: now,
    });
  }

  const authorisedAmountMinor =
    input.authorisedAmountMinor != null
      ? Math.max(input.authorisedAmountMinor, sumVerifiedGross)
      : Math.max(sumContractAuth, sumInvoiced, sumVerifiedGross);
  const verifiedCaptureMinor =
    feeFundingPolicy === "BUYER_ABSORBS_FEES"
      ? sumVerifiedGross + sumPlatformFee
      : sumVerifiedGross;
  const uncapturedAuthorisationMinor = Math.max(0, authorisedAmountMinor - verifiedCaptureMinor);
  const netDistributableMinor = allocations.reduce((s, a) => s + a.netTransferMinor, 0);

  const buyerOrg = await v2.getOrganisationProfile(buyerOrgId);
  const snapshotHash = canonicalHash({
    planId,
    buyerOrgId,
    currency: planCurrency,
    feeFundingPolicy,
    verifiedCaptureMinor,
    netDistributableMinor,
    allocations: allocations.map((a) => ({
      vendorOrgId: a.vendorOrgId,
      contractId: a.contractId,
      verifiedGrossMinor: a.verifiedGrossMinor,
      netTransferMinor: a.netTransferMinor,
      receiptIds: a.evidenceReceiptIds,
    })),
  });

  const plan: SettlementPlanRecord = {
    id: planId,
    buyerOrgId,
    workspaceScope,
    title: input.title.trim(),
    currency: planCurrency,
    status: "DRAFT",
    paymentGateway,
    feeFundingPolicy,
    authorisedAmountMinor,
    verifiedCaptureMinor,
    uncapturedAuthorisationMinor,
    totalGrossVendorMinor: sumVerifiedGross,
    platformFeeMinor: sumPlatformFee,
    providerFeeMinor: 0,
    taxMinor: 0,
    netDistributableMinor,
    stripeCustomerId: buyerOrg?.stripeCustomerId ?? null,
    stripePaymentIntentId: null,
    stripeChargeId: null,
    transferGroup,
    snapshotHash,
    version: 1,
    approvedBy: null,
    approvedAt: null,
    executedAt: null,
    createdBy: actor.userId,
    createdAt: now,
    updatedAt: now,
  };

  await sf.createSettlementPlan({ plan, allocations });

  await evaluateDualLayerRiskService(repo, sf, actor, {
    entityType: "SETTLEMENT_PLAN",
    entityId: plan.id,
  });

  if (allocations[0]?.contractId) {
    await repo.appendAuditEvent({
      contractId: allocations[0].contractId,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "SETTLEMENT_PLAN_CREATED",
      payload: {
        planId: plan.id,
        authorisedAmountMinor,
        verifiedCaptureMinor,
        netDistributableMinor,
        vendorCount: allocations.length,
        snapshotHash,
      },
    });
  }

  return getSettlementPlanDetailService(sf, actor, plan.id);
}

/**
 * Provisions a real persisted 3-vendor multi-contract benchmark in the database:
 * - USD_10K_BENCHMARK: $10,000 auth -> $8,000 verified (Vendor A US $3,000, Vendor B UK $2,500, Vendor C CA $2,500, $2,000 uncaptured)
 * - USD_10_SANDBOX: $10.00 auth -> $8.00 verified (Vendor A US $3.00, Vendor B UK $2.50, Vendor C CA $2.50, $2.00 uncaptured)
 */
export async function provisionThreeVendorBenchmarkService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  sf: StripeFirstStore,
  actor: SessionActor,
  preset: "USD_10K_BENCHMARK" | "USD_10_SANDBOX" = "USD_10K_BENCHMARK"
): Promise<SettlementPlanDetail> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_BENCHMARK",
      403,
      "Only Buyer or Admin may provision the 3-Vendor Benchmark Settlement Plan."
    );
  }

  const scope: "DEMO" | "SANDBOX" = actor.isDemoWorkspace ? "DEMO" : "SANDBOX";
  const unitPriceMinor = preset === "USD_10K_BENCHMARK" ? 10000 : 10; // $100/unit vs $0.10/unit

  const vendorSpecs = [
    {
      name: "Vendor A — US Precision AI",
      country: "US",
      orderedQty: 40, // 40 * $100 = $4,000 | 40 * $0.10 = $4.00
      acceptedQty: 30, // 30 -> $3,000 | $3.00 (75.0%)
    },
    {
      name: "Vendor B — UK Thames Annotations",
      country: "GB",
      orderedQty: 30, // $3,000 | $3.00
      acceptedQty: 25, // $2,500 | $2.50 (83.33%)
    },
    {
      name: "Vendor C — Canada Maple Labels",
      country: "CA",
      orderedQty: 30, // $3,000 | $3.00
      acceptedQty: 25, // $2,500 | $2.50 (83.33%)
    },
  ];

  const createdContractIds: string[] = [];
  const allOrgs = await v2.listOrganisations("VENDOR");

  for (const spec of vendorSpecs) {
    let vendorOrg = allOrgs.find((o) => o.kind === "VENDOR" && o.name === spec.name);
    if (!vendorOrg) {
      const syntheticEmail = `bench.${spec.country.toLowerCase()}@proofledger.local`;
      const existingAuth = await v2.getUserAuthRowByEmail(syntheticEmail);
      if (existingAuth) {
        const fetched = await v2.getOrganisationProfile(existingAuth.user.organisationId);
        if (fetched) vendorOrg = fetched;
      }
      if (!vendorOrg) {
        const createdUser = await v2.createUserAndOrganisation({
          userId: newId("usr"),
          email: syntheticEmail,
          displayName: spec.name,
          passwordHash: "synthetic_non_login_benchmark",
          role: "VENDOR",
          organisationId: newId("org"),
          organisationName: spec.name,
          organisationKind: "VENDOR",
          serviceCapabilities: ["DATA_ANNOTATION", "TEXT_CLASSIFICATION"],
          createNewOrg: true,
        });
        vendorOrg = await v2.updateOrganisationProfile({
          organisationId: createdUser.organisationId,
          description: `[REGION:${spec.country}] Synthetic benchmark cross-border vendor.`,
        });
      }
    }

    const vendorMembers = await v2.listOrgMembers(vendorOrg.id);
    const vendorUserId = vendorMembers[0]?.userId || actor.userId;

    const contractId = newId("ctr");
    const policyId = newId("pol");
    const policyVersion = 1;
    const now = new Date().toISOString();

    const refItems = Array.from({ length: spec.orderedQty }, (_, i) => {
      const sourceId = `src_${spec.country.toLowerCase()}_${String(i + 1).padStart(3, "0")}`;
      const expectedLabel = "approved_entity";
      const referenceHash = sha256Hex(`${contractId}:${policyVersion}:${sourceId}:${expectedLabel}`);
      return {
        id: newId("ref"),
        contractId,
        policyVersion,
        sourceId,
        billableIdentity: sourceId,
        expectedLabel,
        referenceHash,
        createdAt: now,
      };
    });

    const referenceDatasetHash = canonicalHash(
      refItems.map((r) => ({ sourceId: r.sourceId, referenceHash: r.referenceHash }))
    );

    const policyRules = {
      permittedLabels: ["approved_entity", "rejected_entity"],
      minConfidence: 0.7,
      requireReferenceMatch: true,
      caseSensitiveIdentity: true,
      maxUploadRecords: spec.orderedQty,
      allowCorrectionsBeforeApproval: true,
    };

    const maxAmountMinor = spec.orderedQty * unitPriceMinor;

    await repo.createContractWithPolicyAndReferences({
      contract: {
        id: contractId,
        buyerOrgId: actor.organisationId,
        vendorOrgId: vendorOrg.id,
        buyerId: actor.userId,
        vendorId: vendorUserId,
        reviewerId: null,
        title: `${spec.name} (${preset === "USD_10K_BENCHMARK" ? "$4k/$3k Benchmark" : "Sandbox Tranche"})`,
        description: `Benchmark contract (${spec.country}) for programmable multi-vendor settlement.`,
        workspaceScope: scope,
        settlementMode: "MANUAL_CAPTURE",
        orderedQuantity: spec.orderedQty,
        unitPriceMinor,
        currency: "usd",
        maximumAmountMinor: maxAmountMinor,
        authorisedAmountMinor: maxAmountMinor,
        status: "VERIFIED",
        policyVersion,
        activePolicyId: policyId,
        stripePaymentIntentId: null,
        authorisationExpiresAt: null,
        paymentGateway: null,
        createdAt: now,
        updatedAt: now,
      },
      policy: {
        id: policyId,
        contractId,
        version: policyVersion,
        rules: policyRules,
        policyHash: canonicalHash(policyRules),
        referenceDatasetHash,
        lockedAt: now,
        createdAt: now,
      },
      referenceItems: refItems,
      members: [
        {
          id: newId("mbr"),
          contractId,
          userId: actor.userId,
          organisationId: actor.organisationId,
          role: "BUYER",
          createdAt: now,
        },
        ...(vendorUserId !== actor.userId
          ? [
              {
                id: newId("mbr"),
                contractId,
                userId: vendorUserId,
                organisationId: vendorOrg.id,
                role: "VENDOR" as const,
                createdAt: now,
              },
            ]
          : []),
      ],
      actor: { id: actor.userId, role: actor.role },
    });

    const submissionId = newId("sub");
    const rawRows = refItems.map((r, i) => ({
      record_id: `rec_${spec.country.toLowerCase()}_${String(i + 1).padStart(3, "0")}`,
      source_id: r.sourceId,
      label: i < spec.acceptedQty ? "approved_entity" : "rejected_entity",
      confidence: i < spec.acceptedQty ? 0.96 : 0.62,
    }));
    const rawJson = JSON.stringify(rawRows);
    const deliverables = rawRows.map((row, i) => ({
      id: newId("dlv"),
      contractId,
      submissionId,
      sourceId: row.source_id,
      billableIdentity: row.source_id,
      version: 1,
      isCurrent: true,
      supersedesDeliverableId: null,
      payload: row,
      contentHash: canonicalHash(row),
      status: (i < spec.acceptedQty ? "ACCEPTED" : "REJECTED") as "ACCEPTED" | "REJECTED",
      createdAt: now,
    }));

    await repo.createSubmissionWithDeliverables({
      submission: {
        id: submissionId,
        contractId,
        vendorId: vendorUserId,
        submissionNumber: 1,
        fileName: `benchmark_${spec.country.toLowerCase()}.json`,
        fileFormat: "json",
        storageKey: `benchmark/${contractId}.json`,
        fileHash: sha256Hex(rawJson),
        rawRecordCount: deliverables.length,
        status: "VERIFIED",
        isCorrection: false,
        submittedAt: now,
      },
      deliverables,
      supersededDeliverableIds: [],
      nextContractStatus: "VERIFIED",
      actor: { id: actor.userId, role: actor.role },
    });

    const receipts = deliverables.map((d, i) => {
      const accepted = i < spec.acceptedQty;
      const verdict = accepted ? ("ACCEPTED" as const) : ("REJECTED" as const);
      const reasonCodes = [
        accepted ? ("VALID_REFERENCE_MATCH" as const) : ("REFERENCE_MISMATCH" as const),
      ];
      const reasonSummary = accepted
        ? "Matched buyer private reference dataset within policy."
        : "Submitted annotation did not match buyer private reference.";
      const evidenceHash = canonicalHash({
        deliverableId: d.id,
        billableIdentity: d.billableIdentity,
        verdict,
        reasonCodes,
        policyVersion,
      });
      return {
        id: newId("rcpt"),
        contractId,
        submissionId,
        deliverableId: d.id,
        billableIdentity: d.billableIdentity,
        policyId,
        policyVersion,
        verdict,
        reasonCodes,
        reasonSummary,
        evidenceHash,
        verificationMethod: "DETERMINISTIC" as const,
        reviewerId: null,
        reviewJustification: null,
        billableAmountMinor: accepted ? unitPriceMinor : 0,
        isCurrent: true,
        supersededByReceiptId: null,
        createdAt: now,
      };
    });

    await repo.saveVerificationRun({
      contractId,
      submissionId,
      submissionStatus: "VERIFIED",
      deliverableUpdates: [],
      receiptsToInsert: receipts,
      supersededReceiptUpdates: [],
      nextContractStatus: "VERIFIED",
      actor: { id: actor.userId, role: actor.role },
      summary: {
        total: deliverables.length,
        accepted: spec.acceptedQty,
        rejected: deliverables.length - spec.acceptedQty,
      },
    });

    createdContractIds.push(contractId);
  }

  return createSettlementPlanService(repo, v2, sf, actor, {
    title:
      preset === "USD_10K_BENCHMARK"
        ? "Multi-Vendor Global AI Settlement Plan ($10k -> $8k)"
        : "Stripe Sandbox 3-Vendor Settlement Plan ($10.00 -> $8.00)",
    contractIds: createdContractIds,
    currency: "usd",
    feeFundingPolicy: "BUYER_ABSORBS_FEES",
    platformFeeBps: 0,
    authorisedAmountMinor: preset === "USD_10K_BENCHMARK" ? 1000000 : 1000,
  });
}

export async function authorizeSettlementPlanService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  sf: StripeFirstStore,
  actor: SessionActor,
  planId: string,
  input?: { confirmTestCard?: boolean; paymentMethodId?: string }
): Promise<{
  plan: SettlementPlanRecord;
  clientSecret: string | null;
  paymentIntentId: string;
  publishableKey: string | null;
}> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError("FORBIDDEN_PLAN_AUTH", 403, "Only Buyer or Admin may authorise plans.");
  }

  return withEntityLock(`plan:${planId}`, async () => {
    const plan = await sf.getSettlementPlanById(planId);
    if (!plan) throw new DomainError("PLAN_NOT_FOUND", 404, "Settlement plan not found.");
    if (actor.role !== "ADMIN" && plan.buyerOrgId !== actor.organisationId) {
      throw new DomainError("FORBIDDEN_PLAN_ACCESS", 403, "Outside org boundary.");
    }
    if (plan.status === "SETTLED" || plan.status === "CANCELLED") {
      throw new DomainError("INVALID_PLAN_STATE", 409, `Cannot authorise plan in state ${plan.status}.`);
    }

    const cfg = resolvePaymentRuntimeConfig();
    if (cfg.mode === "CONFIGURATION_ERROR") {
      throw new DomainError(
        "CONFIGURATION_ERROR",
        500,
        cfg.configurationError || "Invalid Stripe config."
      );
    }

    if (plan.paymentGateway === "LOCAL_SIMULATOR" || !cfg.stripeSecretKey) {
      const piId = plan.stripePaymentIntentId || `pi_sim_plan_${plan.id.slice(-10)}`;
      const updated = await sf.updateSettlementPlanState({
        planId: plan.id,
        status: plan.status,
        stripePaymentIntentId: piId,
      });
      return {
        plan: updated,
        clientSecret: null,
        paymentIntentId: piId,
        publishableKey: null,
      };
    }

    const stripe = new Stripe(cfg.stripeSecretKey);
    const org = await v2.getOrganisationProfile(plan.buyerOrgId);
    let customerId = plan.stripeCustomerId || org?.stripeCustomerId || null;
    if (!customerId || customerId.startsWith("cus_sim_")) {
      const cust = await stripe.customers.create(
        {
          name: org?.name || actor.displayName,
          email: actor.email,
          metadata: { organisationId: plan.buyerOrgId },
        },
        { idempotencyKey: `buyer-cust:${plan.buyerOrgId}` }
      );
      customerId = cust.id;
      await v2.updateOrganisationProfile({
        organisationId: plan.buyerOrgId,
        stripeCustomerId: customerId,
      });
    }

    const pi = plan.stripePaymentIntentId
      ? await stripe.paymentIntents.retrieve(plan.stripePaymentIntentId)
      : await stripe.paymentIntents.create(
          {
            amount: plan.authorisedAmountMinor,
            currency: plan.currency,
            customer: customerId,
            capture_method: "manual",
            transfer_group: plan.transferGroup,
            ...(input?.confirmTestCard
              ? {
                  confirm: true,
                  payment_method: input.paymentMethodId || "pm_card_visa",
                  automatic_payment_methods: {
                    enabled: true,
                    allow_redirects: "never",
                  },
                }
              : {
                  automatic_payment_methods: { enabled: true },
                }),
            metadata: {
              planId: plan.id,
              buyerOrgId: plan.buyerOrgId,
              transferGroup: plan.transferGroup,
              verifiedCaptureMinor: String(plan.verifiedCaptureMinor),
            },
          },
          { idempotencyKey: `plan-auth:${plan.id}:v${plan.version}` }
        );

    const updated = await sf.updateSettlementPlanState({
      planId: plan.id,
      status: plan.status,
      stripeCustomerId: customerId,
      stripePaymentIntentId: pi.id,
    });

    const allocsForAudit = await sf.listPlanAllocations(plan.id);
    if (allocsForAudit[0]?.contractId) {
      await repo.appendAuditEvent({
        contractId: allocsForAudit[0].contractId,
        actorId: actor.userId,
        actorRole: actor.role,
        eventType: "SETTLEMENT_PLAN_AUTHORISED",
        payload: {
          planId: plan.id,
          paymentIntentId: pi.id,
          authorisedAmountMinor: plan.authorisedAmountMinor,
          piStatus: pi.status,
        },
      });
    }

    return {
      plan: updated,
      clientSecret: pi.client_secret,
      paymentIntentId: pi.id,
      publishableKey: cfg.stripePublishableKey,
    };
  });
}

export async function approveSettlementPlanService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  planId: string
): Promise<SettlementPlanDetail> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError("FORBIDDEN_PLAN_APPROVAL", 403, "Only Buyer or Admin may approve.");
  }

  return withEntityLock(`plan:${planId}`, async () => {
    const detail = await getSettlementPlanDetailService(sf, actor, planId);
    const { plan, allocations, latestRiskAssessment } = detail;

    if (isRiskBlockedForExecution(latestRiskAssessment ?? undefined)) {
      throw new DomainError(
        "PLAN_RISK_HOLD_ACTIVE",
        409,
        "Clear or override active Dual-Layer Risk Hold before approving settlement plan."
      );
    }

    const expectedHash = canonicalHash({
      planId: plan.id,
      buyerOrgId: plan.buyerOrgId,
      currency: plan.currency,
      feeFundingPolicy: plan.feeFundingPolicy,
      verifiedCaptureMinor: plan.verifiedCaptureMinor,
      netDistributableMinor: plan.netDistributableMinor,
      allocations: allocations.map((a) => ({
        vendorOrgId: a.vendorOrgId,
        contractId: a.contractId,
        verifiedGrossMinor: a.verifiedGrossMinor,
        netTransferMinor: a.netTransferMinor,
        receiptIds: a.evidenceReceiptIds,
      })),
    });

    if (plan.snapshotHash && plan.snapshotHash !== expectedHash) {
      throw new DomainError(
        "SNAPSHOT_INTEGRITY_MISMATCH",
        409,
        "Settlement plan snapshot hash does not match persisted allocations."
      );
    }

    await sf.updateSettlementPlanState({
      planId: plan.id,
      status: "APPROVED",
      approvedBy: actor.userId,
      approvedAt: new Date().toISOString(),
    });

    if (allocations[0]?.contractId) {
      await repo.appendAuditEvent({
        contractId: allocations[0].contractId,
        actorId: actor.userId,
        actorRole: actor.role,
        eventType: "SETTLEMENT_PLAN_APPROVED",
        payload: {
          planId: plan.id,
          snapshotHash: expectedHash,
          verifiedCaptureMinor: plan.verifiedCaptureMinor,
        },
      });
    }

    return getSettlementPlanDetailService(sf, actor, plan.id);
  });
}

export async function executeSettlementPlanService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  sf: StripeFirstStore,
  actor: SessionActor,
  planId: string,
  options?: { retryOnlyFailed?: boolean; simulateFailureVendorOrgId?: string }
): Promise<SettlementPlanDetail> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_PLAN_EXECUTE",
      403,
      "Only Buyer or Admin may execute programmable settlement plans."
    );
  }

  return withEntityLock(`plan:${planId}`, async () => {
    const detail = await getSettlementPlanDetailService(sf, actor, planId);
    let { plan } = detail;
    const { allocations } = detail;

    if (plan.status === "SETTLED") {
      return detail;
    }
    if (plan.status === "DRAFT") {
      throw new DomainError(
        "PLAN_APPROVAL_REQUIRED",
        409,
        "Approve the Verified Settlement Plan snapshot before executing capture and transfers."
      );
    }

    // Re-evaluate Dual-Layer Risk before money movement
    const risk = await evaluateDualLayerRiskService(repo, sf, actor, {
      entityType: "SETTLEMENT_PLAN",
      entityId: plan.id,
      paymentIntentId: plan.stripePaymentIntentId,
    });
    if (isRiskBlockedForExecution(risk)) {
      throw new DomainError(
        "PLAN_RISK_HOLD_ACTIVE",
        409,
        `Execution blocked by Dual-Layer Risk Engine (${risk.combinedDecision}): ${risk.decisionReasons.join(" ")}`
      );
    }

    // Check aggregate funded budget invariant before any transfer
    const totalRequestedTransfers = allocations.reduce((s, a) => s + a.netTransferMinor, 0);
    if (totalRequestedTransfers > plan.verifiedCaptureMinor) {
      throw new DomainError(
        "FUNDED_BUDGET_EXCEEDED",
        409,
        "Aggregate vendor transfers cannot exceed verified capture budget."
      );
    }

    const cfg = resolvePaymentRuntimeConfig();
    if (cfg.mode === "CONFIGURATION_ERROR") {
      throw new DomainError(
        "CONFIGURATION_ERROR",
        500,
        cfg.configurationError || "Invalid Stripe config."
      );
    }

    const now = new Date().toISOString();
    let chargeId = plan.stripeChargeId;
    let providerFeeMinor = plan.providerFeeMinor;

    // PHASE 1: Capture if not already captured
    if (
      !options?.retryOnlyFailed &&
      plan.status !== "PARTIALLY_DISTRIBUTED" &&
      plan.status !== "CAPTURED_DISTRIBUTING"
    ) {
      const captureJob = await sf.recordFinancialOperationJob({
        operationType: "PLAN_CAPTURE",
        entityId: plan.id,
        idempotencyKey: `job:capture:${plan.id}:v${plan.version}`,
        state: "RUNNING",
        attemptCount: 1,
        lastError: null,
        resultJson: {
          verifiedCaptureMinor: plan.verifiedCaptureMinor,
          paymentGateway: plan.paymentGateway,
        },
      });

      try {
        if (plan.paymentGateway === "STRIPE_SANDBOX") {
          if (!cfg.stripeSecretKey) {
            throw new DomainError("STRIPE_SANDBOX_REQUIRED", 500, "Stripe secret key missing.");
          }
          if (!plan.stripePaymentIntentId) {
            throw new DomainError(
              "PAYMENT_AUTHORISATION_REQUIRED",
              409,
              "Authorise the PaymentIntent before executing settlement capture."
            );
          }

          const stripe = new Stripe(cfg.stripeSecretKey);
          let pi = await stripe.paymentIntents.retrieve(plan.stripePaymentIntentId, {
            expand: ["latest_charge"],
          });

          if (pi.status === "requires_capture") {
            pi = await stripe.paymentIntents.capture(
              plan.stripePaymentIntentId,
              {
                amount_to_capture: plan.verifiedCaptureMinor,
                expand: ["latest_charge"],
              },
              { idempotencyKey: `plan-capture:${plan.id}:v${plan.version}` }
            );
          } else if (pi.status !== "succeeded") {
            throw new DomainError(
              "PAYMENT_INTENT_NOT_CAPTURABLE",
              409,
              `Stripe PaymentIntent status is '${pi.status}'. Complete buyer card confirmation first.`
            );
          }

          const latestCharge =
            pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
          if (latestCharge) {
            chargeId = latestCharge.id;
            if (typeof latestCharge.balance_transaction === "string") {
              const bt = await stripe.balanceTransactions.retrieve(
                latestCharge.balance_transaction
              );
              providerFeeMinor = bt.fee;
            }
          }
        } else {
          // LOCAL_SIMULATOR isolated capture
          const piId = plan.stripePaymentIntentId || `pi_sim_plan_${plan.id.slice(-10)}`;
          chargeId = chargeId || `ch_sim_plan_${plan.id.slice(-10)}`;
          plan = await sf.updateSettlementPlanState({
            planId: plan.id,
            status: "CAPTURED_DISTRIBUTING",
            stripePaymentIntentId: piId,
            stripeChargeId: chargeId,
          });
        }

        plan = await sf.updateSettlementPlanState({
          planId: plan.id,
          status: "CAPTURED_DISTRIBUTING",
          stripeChargeId: chargeId,
          providerFeeMinor,
        });

        await sf.updateFinancialOperationJob({
          id: captureJob.id,
          state: "SUCCEEDED",
          resultJson: { chargeId, providerFeeMinor },
        });
      } catch (err) {
        await sf.updateFinancialOperationJob({
          id: captureJob.id,
          state: "FAILED",
          lastError: err instanceof Error ? err.message : "Capture failed",
        });
        await sf.updateSettlementPlanState({ planId: plan.id, status: "FAILED" });
        throw err;
      }
    }

    // Re-evaluate Risk post-capture with live Charge outcome!
    await evaluateDualLayerRiskService(repo, sf, actor, {
      entityType: "SETTLEMENT_PLAN",
      entityId: plan.id,
      paymentIntentId: plan.stripePaymentIntentId,
    });

    // PHASE 2: Separate Transfers for each eligible PENDING or FAILED allocation
    let anyFailedOrBlocked = false;
    let totalTransferredSoFar = allocations
      .filter((a) => a.transferStatus === "SUCCEEDED")
      .reduce((s, a) => s + a.netTransferMinor, 0);

    for (const alloc of allocations) {
      if (alloc.transferStatus === "SUCCEEDED") continue;
      if (options?.retryOnlyFailed && alloc.transferStatus !== "FAILED" && alloc.transferStatus !== "BLOCKED_NOT_ELIGIBLE") {
        continue;
      }

      const vendorOrg = await v2.getOrganisationProfile(alloc.vendorOrgId);
      const connectSession = await sf.getConnectOnboardingByOrg(alloc.vendorOrgId);
      const latestCap = await sf.getLatestCapabilitySnapshot();
      const corridor = checkCrossBorderEligibility({
        platformCountry: latestCap?.country,
        vendorCountry: alloc.vendorCountry,
        sourceCurrency: alloc.sourceCurrency,
        targetCurrency: alloc.targetCurrency,
        connectEnabled:
          plan.paymentGateway === "LOCAL_SIMULATOR"
            ? true
            : Boolean(
                latestCap
                  ? latestCap.connectEnabled
                  : vendorOrg?.connectStatus === "ENABLED" || connectSession?.payoutsEnabled
              ),
        fxQuotesSupported: Boolean(latestCap?.fxQuotesSupported),
      });

      const transferJob = await sf.recordFinancialOperationJob({
        operationType: "VENDOR_TRANSFER",
        entityId: alloc.id,
        idempotencyKey: `job:transfer:${alloc.id}:${Date.now()}`,
        state: "RUNNING",
        attemptCount: 1,
        lastError: null,
        resultJson: {
          planId: plan.id,
          vendorOrgId: alloc.vendorOrgId,
          netTransferMinor: alloc.netTransferMinor,
        },
      });

      if (options?.simulateFailureVendorOrgId === alloc.vendorOrgId) {
        anyFailedOrBlocked = true;
        await sf.updatePlanAllocationTransferState({
          allocationId: alloc.id,
          transferStatus: "FAILED",
          errorMessage: "Simulated vendor transfer transient failure for recovery verification.",
        });
        await sf.updateFinancialOperationJob({
          id: transferJob.id,
          state: "FAILED",
          lastError: "Simulated transient transfer failure",
        });
        continue;
      }

      if (!corridor.eligible) {
        anyFailedOrBlocked = true;
        await sf.updatePlanAllocationTransferState({
          allocationId: alloc.id,
          transferStatus: "BLOCKED_NOT_ELIGIBLE",
          errorMessage: corridor.blockerReason,
        });
        await sf.updateFinancialOperationJob({
          id: transferJob.id,
          state: "FAILED",
          lastError: corridor.blockerReason,
        });
        continue;
      }

      if (totalTransferredSoFar + alloc.netTransferMinor > plan.netDistributableMinor) {
        anyFailedOrBlocked = true;
        await sf.updatePlanAllocationTransferState({
          allocationId: alloc.id,
          transferStatus: "FAILED",
          errorMessage: "Budget invariant guard prevented transfer exceeding netDistributableMinor.",
        });
        continue;
      }

      if (plan.paymentGateway === "STRIPE_SANDBOX") {
        const destAcct =
          alloc.destinationConnectAccountId ||
          connectSession?.stripeConnectAccountId ||
          vendorOrg?.stripeConnectAccountId;

        if (
          !destAcct ||
          !vendorOrg ||
          (vendorOrg.connectStatus !== "ENABLED" && !connectSession?.payoutsEnabled)
        ) {
          anyFailedOrBlocked = true;
          const blocker =
            "Blocked: Vendor Connect account onboarding & transfers capability not enabled on platform.";
          await sf.updatePlanAllocationTransferState({
            allocationId: alloc.id,
            transferStatus: "BLOCKED_NOT_ELIGIBLE",
            errorMessage: blocker,
          });
          await sf.updateFinancialOperationJob({
            id: transferJob.id,
            state: "FAILED",
            lastError: blocker,
          });
          continue;
        }

        try {
          const stripe = new Stripe(cfg.stripeSecretKey!);
          const tr = await stripe.transfers.create(
            {
              amount: alloc.netTransferMinor,
              currency: alloc.sourceCurrency,
              destination: destAcct,
              transfer_group: plan.transferGroup,
              ...(chargeId ? { source_transaction: chargeId } : {}),
              metadata: {
                planId: plan.id,
                allocationId: alloc.id,
                contractId: alloc.contractId,
                vendorOrgId: alloc.vendorOrgId,
              },
            },
            { idempotencyKey: `plan-transfer:${alloc.id}` }
          );

          totalTransferredSoFar += alloc.netTransferMinor;
          await sf.updatePlanAllocationTransferState({
            allocationId: alloc.id,
            transferStatus: "SUCCEEDED",
            stripeTransferId: tr.id,
            errorMessage: null,
          });
          await sf.updateFinancialOperationJob({
            id: transferJob.id,
            state: "SUCCEEDED",
            resultJson: { stripeTransferId: tr.id },
          });
        } catch (err) {
          anyFailedOrBlocked = true;
          const msg = err instanceof Error ? err.message : "Stripe transfer failed";
          await sf.updatePlanAllocationTransferState({
            allocationId: alloc.id,
            transferStatus: "FAILED",
            errorMessage: msg,
          });
          await sf.updateFinancialOperationJob({
            id: transferJob.id,
            state: "FAILED",
            lastError: msg,
          });
        }
      } else {
        // LOCAL_SIMULATOR transfer completion (explicitly non-Stripe)
        const simTransferId = `tr_sim_${alloc.id.slice(-10)}`;
        totalTransferredSoFar += alloc.netTransferMinor;
        await sf.updatePlanAllocationTransferState({
          allocationId: alloc.id,
          transferStatus: "SUCCEEDED",
          stripeTransferId: simTransferId,
          errorMessage: null,
        });
        await sf.updateFinancialOperationJob({
          id: transferJob.id,
          state: "SUCCEEDED",
          resultJson: { stripeTransferId: simTransferId, mode: "LOCAL_SIMULATOR" },
        });
      }
    }

    const finalStatus = anyFailedOrBlocked ? "PARTIALLY_DISTRIBUTED" : "SETTLED";
    await sf.updateSettlementPlanState({
      planId: plan.id,
      status: finalStatus,
      executedAt: now,
    });

    if (allocations[0]?.contractId) {
      await repo.appendAuditEvent({
        contractId: allocations[0].contractId,
        actorId: actor.userId,
        actorRole: actor.role,
        eventType:
          finalStatus === "SETTLED"
            ? "SETTLEMENT_PLAN_SETTLED"
            : "SETTLEMENT_PLAN_PARTIALLY_DISTRIBUTED",
        payload: {
          planId: plan.id,
          status: finalStatus,
          chargeId,
          providerFeeMinor,
          totalTransferredMinor: totalTransferredSoFar,
        },
      });
    }

    return getSettlementPlanDetailService(sf, actor, plan.id);
  });
}
