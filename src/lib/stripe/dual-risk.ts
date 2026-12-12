import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { newId } from "@/lib/crypto/hash";
import { AuditStore, getAuditStore } from "@/lib/db/audit-store";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { AuditCase } from "@/lib/audit/v3-domain";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type {
  CombinedRiskDecision,
  ProofLedgerRiskSignals,
  RiskAssessmentRecord,
  StripeRadarOutcome,
} from "@/lib/types/stripe-first";

export async function evaluateDualLayerRiskService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    entityType: "CONTRACT" | "SETTLEMENT_PLAN";
    entityId: string;
    paymentIntentId?: string | null;
    auditStore?: AuditStore;
  }
): Promise<RiskAssessmentRecord> {
  let buyerOrgId = actor.organisationId;
  let workspaceScope: "DEMO" | "SANDBOX" = actor.isDemoWorkspace ? "DEMO" : "SANDBOX";
  let contractIds: string[] = [];
  let paymentIntentId = input.paymentIntentId ?? null;
  let planId: string | null = null;
  let primaryContractId: string | null = null;

  if (input.entityType === "SETTLEMENT_PLAN") {
    const plan = await sf.getSettlementPlanById(input.entityId);
    if (!plan) {
      throw new DomainError("PLAN_NOT_FOUND", 404, "Settlement plan not found.");
    }
    if (actor.role !== "ADMIN" && plan.buyerOrgId !== actor.organisationId) {
      throw new DomainError("FORBIDDEN_PLAN_ACCESS", 403, "Plan is outside your organisation.");
    }
    planId = plan.id;
    buyerOrgId = plan.buyerOrgId;
    workspaceScope = plan.workspaceScope;
    paymentIntentId = paymentIntentId || plan.stripePaymentIntentId;
    const allocs = await sf.listPlanAllocations(plan.id);
    contractIds = Array.from(new Set(allocs.map((a) => a.contractId)));
    primaryContractId = contractIds[0] ?? null;
  } else {
    const contract = await repo.getContractById(input.entityId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.role !== "ADMIN" && contract.buyerOrgId !== actor.organisationId) {
      throw new DomainError("FORBIDDEN_CONTRACT_ACCESS", 403, "Contract is outside your org.");
    }
    primaryContractId = contract.id;
    buyerOrgId = contract.buyerOrgId;
    workspaceScope = contract.workspaceScope;
    paymentIntentId = paymentIntentId || contract.stripePaymentIntentId;
    contractIds = [contract.id];
  }

  // 1. Inspect real Stripe Radar outcome when a live test-mode PI is present
  let stripeChargeId: string | null = null;
  let stripeRadar: StripeRadarOutcome = {
    available: false,
    riskLevel: "not_assessed",
    riskScore: null,
    outcomeType: null,
    networkStatus: null,
    reason: null,
    sellerMessage: null,
    reviewState: "UNAVAILABLE",
  };

  const cfg = resolvePaymentRuntimeConfig();
  if (
    cfg.mode === "STRIPE_TEST_SANDBOX" &&
    cfg.stripeSecretKey &&
    paymentIntentId &&
    !paymentIntentId.startsWith("pi_sim_")
  ) {
    try {
      const stripe = new Stripe(cfg.stripeSecretKey);
      const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
        expand: ["latest_charge", "review"],
      });
      const charge =
        pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      const reviewObj = pi.review && typeof pi.review === "object" ? pi.review : null;
      if (charge) {
        stripeChargeId = charge.id;
        const outcome = charge.outcome;
        stripeRadar = {
          available: Boolean(outcome),
          riskLevel: outcome?.risk_level ?? "not_assessed",
          riskScore: typeof outcome?.risk_score === "number" ? outcome.risk_score : null,
          outcomeType: outcome?.type ?? null,
          networkStatus: outcome?.network_status ?? null,
          reason: outcome?.reason ?? null,
          sellerMessage: outcome?.seller_message ?? null,
          reviewState: reviewObj
            ? reviewObj.open
              ? "OPEN"
              : "CLOSED"
            : outcome
              ? "NONE"
              : "UNAVAILABLE",
        };
      }
    } catch {
      // Leave UNAVAILABLE honestly rather than fabricating any Radar score
    }
  }

  // 2. ProofLedger Business-Side Signals (Verification Receipts + Financial Audit Findings)
  let rejectedReceiptsCount = 0;
  let duplicateReceiptsCount = 0;
  let unresolvedReviewCount = 0;

  for (const cId of contractIds) {
    const receipts = await repo.listVerificationReceipts(cId, false);
    for (const r of receipts) {
      if (r.verdict === "REJECTED") rejectedReceiptsCount += 1;
      else if (r.verdict === "DUPLICATE") duplicateReceiptsCount += 1;
      else if (r.verdict === "REVIEW_REQUIRED") unresolvedReviewCount += 1;
    }
  }

  let openAuditExposureMinor = 0;
  let crossVendorOverlapCount = 0;
  let previouslyPaidFlagsCount = 0;
  let unverifiedWorkFlagsCount = 0;

  try {
    const auditStore = input.auditStore ?? (await getAuditStore());
    const audits = await auditStore.list<AuditCase>(buyerOrgId, workspaceScope);
    for (const a of audits) {
      for (const f of a.document.findings) {
        if (contractIds.length > 0 && !contractIds.includes(f.contractId)) continue;
        if (f.status === "FALSE_POSITIVE") continue;
        if (f.status === "OPEN" || f.status === "DISPUTED") {
          openAuditExposureMinor += f.exposureMinor;
        }
        if (f.rule === "CROSS_VENDOR_BILLING" || f.rule === "CROSS_CONTRACT_BILLING") {
          crossVendorOverlapCount += 1;
        }
        if (f.rule === "PREVIOUSLY_PAID") previouslyPaidFlagsCount += 1;
        if (f.rule === "UNVERIFIED_WORK" || f.rule === "INCORRECT_WORK") {
          unverifiedWorkFlagsCount += 1;
        }
      }
    }
  } catch {
    // Non-fatal if audit table empty
  }

  const proofLedgerSignals: ProofLedgerRiskSignals = {
    rejectedReceiptsCount,
    duplicateReceiptsCount,
    unresolvedReviewCount,
    openAuditExposureMinor,
    crossVendorOverlapCount,
    previouslyPaidFlagsCount,
    unverifiedWorkFlagsCount,
  };

  // 3. Combined Financial Decision Matrix
  const decisionReasons: string[] = [];
  let combinedDecision: CombinedRiskDecision = "ALLOW";

  if (stripeRadar.outcomeType === "blocked" || stripeRadar.riskLevel === "highest") {
    combinedDecision = "REJECT";
    decisionReasons.push(
      `Stripe Radar blocked or flagged highest payment risk (${stripeRadar.reason || stripeRadar.riskLevel}).`
    );
  }
  if (stripeRadar.reviewState === "OPEN" || stripeRadar.riskLevel === "elevated") {
    if (combinedDecision !== "REJECT") combinedDecision = "HOLD_FOR_REVIEW";
    decisionReasons.push(
      `Stripe Radar requires review (level: ${stripeRadar.riskLevel}, reviewState: ${stripeRadar.reviewState}).`
    );
  }

  if (crossVendorOverlapCount > 0 || previouslyPaidFlagsCount > 0) {
    if (openAuditExposureMinor > 0 && combinedDecision === "ALLOW") {
      combinedDecision = "HOLD_FOR_REVIEW";
    }
    decisionReasons.push(
      `ProofLedger Audit detected cross-vendor (${crossVendorOverlapCount}) or previously-paid (${previouslyPaidFlagsCount}) billing alerts.`
    );
  }

  if (unresolvedReviewCount > 0 || openAuditExposureMinor > 0) {
    if (combinedDecision === "ALLOW") combinedDecision = "HOLD_FOR_REVIEW";
    decisionReasons.push(
      `${unresolvedReviewCount} unresolved deliverable review item(s) and ${openAuditExposureMinor} minor-unit open audit exposure.`
    );
  }

  if (
    combinedDecision === "ALLOW" &&
    (rejectedReceiptsCount > 0 || duplicateReceiptsCount > 0)
  ) {
    combinedDecision = "ADJUST_AMOUNT";
    decisionReasons.push(
      `Excluded ${rejectedReceiptsCount} rejected and ${duplicateReceiptsCount} duplicate record(s) from billable settlement allocation.`
    );
  }

  if (decisionReasons.length === 0) {
    decisionReasons.push(
      stripeRadar.available
        ? `Stripe Radar (${stripeRadar.riskLevel}) and ProofLedger verification signals clear.`
        : "ProofLedger verification clear; Stripe Radar outcome pending charge execution or unavailable on this test card."
    );
  }

  const record = await sf.recordRiskAssessment({
    entityType: input.entityType,
    entityId: input.entityId,
    contractId: primaryContractId,
    planId,
    paymentIntentId,
    stripeChargeId,
    stripeRadar,
    proofLedgerSignals,
    combinedDecision,
    decisionReasons,
    overriddenBy: null,
    overrideRole: null,
    overrideReason: null,
    evaluatedAt: new Date().toISOString(),
  });

  if (planId && (combinedDecision === "HOLD_FOR_REVIEW" || combinedDecision === "REJECT")) {
    const plan = await sf.getSettlementPlanById(planId);
    if (plan && (plan.status === "DRAFT" || plan.status === "APPROVED")) {
      await sf.updateSettlementPlanState({
        planId,
        status: combinedDecision === "REJECT" ? "FAILED" : "RISK_HOLD",
      });
    }
  }

  return record;
}

export async function overrideRiskHoldService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    planId: string;
    reason: string;
  }
): Promise<RiskAssessmentRecord> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_RISK_OVERRIDE",
      403,
      "Only Buyer or Admin may acknowledge/override a risk hold."
    );
  }
  if (input.reason.trim().length < 10) {
    throw new DomainError(
      "OVERRIDE_REASON_TOO_SHORT",
      400,
      "Provide at least 10 characters of explicit justification to clear a risk hold."
    );
  }

  const plan = await sf.getSettlementPlanById(input.planId);
  if (!plan) {
    throw new DomainError("PLAN_NOT_FOUND", 404, "Settlement plan not found.");
  }
  if (actor.role !== "ADMIN" && plan.buyerOrgId !== actor.organisationId) {
    throw new DomainError("FORBIDDEN_PLAN_ACCESS", 403, "Outside organisation scope.");
  }

  const assessments = await sf.listRiskAssessments({ planId: plan.id });
  const latest = assessments[0];
  if (!latest) {
    throw new DomainError("RISK_ASSESSMENT_NOT_FOUND", 404, "No risk assessment found for plan.");
  }
  if (latest.stripeRadar.outcomeType === "blocked") {
    throw new DomainError(
      "CANNOT_OVERRIDE_STRIPE_BLOCK",
      409,
      "Payments explicitly blocked by Stripe Radar cannot be overridden inside ProofLedger."
    );
  }

  const updated = await sf.recordRiskAssessment({
    entityType: "SETTLEMENT_PLAN",
    entityId: plan.id,
    contractId: latest.contractId,
    planId: plan.id,
    paymentIntentId: latest.paymentIntentId,
    stripeChargeId: latest.stripeChargeId,
    stripeRadar: latest.stripeRadar,
    proofLedgerSignals: latest.proofLedgerSignals,
    combinedDecision: "ALLOW",
    decisionReasons: [
      ...latest.decisionReasons,
      `Cleared by ${actor.role} (${actor.email}): ${input.reason.trim()}`,
    ],
    overriddenBy: actor.userId,
    overrideRole: actor.role,
    overrideReason: input.reason.trim(),
    evaluatedAt: new Date().toISOString(),
  });

  if (plan.status === "RISK_HOLD") {
    await sf.updateSettlementPlanState({
      planId: plan.id,
      status: plan.approvedAt ? "APPROVED" : "DRAFT",
    });
  }

  if (latest.contractId) {
    await repo.appendAuditEvent({
      contractId: latest.contractId,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "RISK_HOLD_OVERRIDDEN",
      payload: {
        planId: plan.id,
        riskAssessmentId: updated.id,
        reason: input.reason.trim(),
      },
    });
  }

  return updated;
}

export function isRiskBlockedForExecution(assessment: RiskAssessmentRecord | undefined): boolean {
  if (!assessment) return false;
  if (assessment.combinedDecision === "REJECT") return true;
  if (assessment.combinedDecision === "HOLD_FOR_REVIEW" && !assessment.overriddenBy) return true;
  return false;
}

export function buildEmptyRiskRecordFallback(entityId: string): RiskAssessmentRecord {
  return {
    id: newId("risk"),
    entityType: "SETTLEMENT_PLAN",
    entityId,
    contractId: null,
    planId: entityId,
    paymentIntentId: null,
    stripeChargeId: null,
    stripeRadar: {
      available: false,
      riskLevel: "not_assessed",
      riskScore: null,
      outcomeType: null,
      networkStatus: null,
      reason: null,
      sellerMessage: null,
      reviewState: "UNAVAILABLE",
    },
    proofLedgerSignals: {
      rejectedReceiptsCount: 0,
      duplicateReceiptsCount: 0,
      unresolvedReviewCount: 0,
      openAuditExposureMinor: 0,
      crossVendorOverlapCount: 0,
      previouslyPaidFlagsCount: 0,
      unverifiedWorkFlagsCount: 0,
    },
    combinedDecision: "ALLOW",
    decisionReasons: ["Awaiting evaluation."],
    overriddenBy: null,
    overrideRole: null,
    overrideReason: null,
    evaluatedAt: new Date().toISOString(),
  };
}
