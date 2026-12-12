import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { canonicalHash } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import { withEntityLock } from "@/lib/payments/locks";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type {
  StripePaymentDisputeRecord,
  TransferReversalRecord,
} from "@/lib/types/stripe-first";

export async function reverseAllocationTransferService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    allocationId: string;
    amountMinor?: number;
    reason: string;
  }
): Promise<TransferReversalRecord> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_REVERSAL",
      403,
      "Only Buyer or Admin roles may reverse vendor transfer allocations."
    );
  }
  if (!input.reason || input.reason.trim().length < 5) {
    throw new DomainError("INVALID_REVERSAL_REASON", 400, "Provide a reversal reason (>= 5 chars).");
  }

  return withEntityLock(`reversal:${input.allocationId}`, async () => {
    const alloc = await sf.getPlanAllocationById(input.allocationId);
    if (!alloc) {
      throw new DomainError("ALLOCATION_NOT_FOUND", 404, "Settlement allocation not found.");
    }
    const plan = await sf.getSettlementPlanById(alloc.planId);
    if (!plan) {
      throw new DomainError("PLAN_NOT_FOUND", 404, "Parent settlement plan not found.");
    }
    if (actor.role !== "ADMIN" && plan.buyerOrgId !== actor.organisationId) {
      throw new DomainError("FORBIDDEN_PLAN_ACCESS", 403, "Plan is outside your org boundary.");
    }
    if (
      alloc.transferStatus !== "SUCCEEDED" &&
      alloc.transferStatus !== "PARTIALLY_REVERSED"
    ) {
      throw new DomainError(
        "ALLOCATION_NOT_REVERSIBLE",
        409,
        `Allocation transfer status is '${alloc.transferStatus}' and cannot be reversed.`
      );
    }

    const remainingMinor = alloc.netTransferMinor - alloc.reversedMinor;
    const requestedMinor = input.amountMinor ?? remainingMinor;
    if (!Number.isInteger(requestedMinor) || requestedMinor <= 0) {
      throw new DomainError("INVALID_AMOUNT", 400, "Reversal amount must be a positive integer.");
    }
    if (requestedMinor > remainingMinor) {
      throw new DomainError(
        "REVERSAL_EXCEEDS_TRANSFER",
        409,
        `Requested reversal (${requestedMinor}) exceeds remaining transferred balance (${remainingMinor}).`
      );
    }

    const cfg = resolvePaymentRuntimeConfig();
    if (cfg.mode === "CONFIGURATION_ERROR") {
      throw new DomainError(
        "CONFIGURATION_ERROR",
        500,
        cfg.configurationError || "Invalid Stripe configuration."
      );
    }

    if (plan.paymentGateway === "LOCAL_SIMULATOR" || !alloc.stripeTransferId || alloc.stripeTransferId.startsWith("tr_sim_")) {
      const reversalId = `trr_sim_${alloc.id.slice(-8)}_${Date.now()}`;
      const newReversed = alloc.reversedMinor + requestedMinor;
      await sf.updatePlanAllocationTransferState({
        allocationId: alloc.id,
        transferStatus: newReversed >= alloc.netTransferMinor ? "REVERSED" : "PARTIALLY_REVERSED",
        reversedMinor: newReversed,
      });
      return sf.recordTransferReversal({
        allocationId: alloc.id,
        planId: plan.id,
        vendorOrgId: alloc.vendorOrgId,
        stripeTransferId: alloc.stripeTransferId || `tr_sim_${alloc.id.slice(-10)}`,
        stripeReversalId: reversalId,
        amountMinor: requestedMinor,
        currency: alloc.sourceCurrency,
        reason: input.reason.trim(),
        status: "SUCCEEDED",
        errorMessage: null,
        createdBy: actor.userId,
      });
    }

    const stripe = new Stripe(cfg.stripeSecretKey!);
    try {
      const rev = await stripe.transfers.createReversal(
        alloc.stripeTransferId,
        {
          amount: requestedMinor,
          description: input.reason.trim().slice(0, 200),
          metadata: {
            planId: plan.id,
            allocationId: alloc.id,
            contractId: alloc.contractId,
          },
        },
        { idempotencyKey: `rev:${alloc.id}:${alloc.reversedMinor}:${requestedMinor}` }
      );

      const newReversed = alloc.reversedMinor + requestedMinor;
      await sf.updatePlanAllocationTransferState({
        allocationId: alloc.id,
        transferStatus: newReversed >= alloc.netTransferMinor ? "REVERSED" : "PARTIALLY_REVERSED",
        reversedMinor: newReversed,
      });

      const rec = await sf.recordTransferReversal({
        allocationId: alloc.id,
        planId: plan.id,
        vendorOrgId: alloc.vendorOrgId,
        stripeTransferId: alloc.stripeTransferId,
        stripeReversalId: rev.id,
        amountMinor: requestedMinor,
        currency: alloc.sourceCurrency,
        reason: input.reason.trim(),
        status: "SUCCEEDED",
        errorMessage: null,
        createdBy: actor.userId,
      });

      await repo.appendAuditEvent({
        contractId: alloc.contractId,
        actorId: actor.userId,
        actorRole: actor.role,
        eventType: "TRANSFER_REVERSAL_SUCCEEDED",
        payload: {
          planId: plan.id,
          allocationId: alloc.id,
          stripeReversalId: rev.id,
          amountMinor: requestedMinor,
        },
      });
      return rec;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Transfer reversal failed.";
      const isInsufficient = /insufficient|balance/i.test(msg);
      return sf.recordTransferReversal({
        allocationId: alloc.id,
        planId: plan.id,
        vendorOrgId: alloc.vendorOrgId,
        stripeTransferId: alloc.stripeTransferId,
        stripeReversalId: null,
        amountMinor: requestedMinor,
        currency: alloc.sourceCurrency,
        reason: input.reason.trim(),
        status: isInsufficient ? "BLOCKED_INSUFFICIENT_FUNDS" : "FAILED",
        errorMessage: msg,
        createdBy: actor.userId,
      });
    }
  });
}

/**
 * Builds a tamper-evident evidence dossier from real ProofLedger contract terms,
 * verified receipts, download releases and snapshots.
 * INVARIANT: NEVER includes reference_items.expected_label.
 */
async function buildDisputeEvidencePacket(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  contractId: string | null,
  planId: string | null,
  additionalNarrative?: string
): Promise<{ packet: Record<string, unknown>; packetHash: string }> {
  const contract = contractId ? await repo.getContractById(contractId) : null;
  const receipts = contractId ? await repo.listVerificationReceipts(contractId, false) : [];
  const settlements = contractId ? await repo.listSettlements(contractId) : [];
  const auditEvents = contractId ? await repo.listAuditEvents(contractId) : [];
  const plan = planId ? await sf.getSettlementPlanById(planId) : null;

  const acceptedReceipts = receipts.filter((r) => r.verdict === "ACCEPTED");

  const packet = {
    generatedAt: new Date().toISOString(),
    protocol: "ProofLedger PBW Evidence Dossier v2",
    contract: contract
      ? {
          id: contract.id,
          title: contract.title,
          orderedQuantity: contract.orderedQuantity,
          unitPriceMinor: contract.unitPriceMinor,
          currency: contract.currency,
          policyVersion: contract.policyVersion,
          paymentGateway: contract.paymentGateway,
        }
      : null,
    settlementPlan: plan
      ? {
          id: plan.id,
          title: plan.title,
          verifiedCaptureMinor: plan.verifiedCaptureMinor,
          snapshotHash: plan.snapshotHash,
          transferGroup: plan.transferGroup,
        }
      : null,
    verificationSummary: {
      totalCurrentReceipts: receipts.length,
      acceptedBillableReceipts: acceptedReceipts.length,
      sampleEvidenceHashes: acceptedReceipts.slice(0, 10).map((r) => ({
        receiptId: r.id,
        billableIdentity: r.billableIdentity,
        verdict: r.verdict,
        evidenceHash: r.evidenceHash,
      })),
    },
    settlementSnapshots: settlements.map((s) => ({
      id: s.id,
      capturedAmountMinor: s.capturedAmountMinor,
      receiptSnapshotHash: s.receiptSnapshotHash,
      reconciledAt: s.reconciledAt,
      status: s.status,
    })),
    tamperEvidentAuditChainHead:
      auditEvents.length > 0 ? auditEvents[auditEvents.length - 1]!.eventHash : null,
    buyerOrPlatformNarrative:
      additionalNarrative?.trim() ||
      "Deliverables were cryptographically verified against the locked contract policy, accepted via deterministic and/or authorised human review receipts, and released to buyer upon settlement capture.",
  };

  return {
    packet,
    packetHash: canonicalHash(packet),
  };
}

export async function syncStripeDisputesService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  limit = 20
): Promise<StripePaymentDisputeRecord[]> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_DISPUTE_SYNC",
      403,
      "Only Buyer or Admin may sync Stripe payment disputes."
    );
  }

  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode === "STRIPE_TEST_SANDBOX" && cfg.stripeSecretKey) {
    const stripe = new Stripe(cfg.stripeSecretKey);
    const list = await stripe.disputes.list({ limit: Math.min(limit, 50) });
    const allContracts = await repo.listAllContractsForAdmin();
    const allPlans = await sf.listSettlementPlans();

    for (const d of list.data) {
      const piId = typeof d.payment_intent === "string" ? d.payment_intent : d.payment_intent?.id ?? null;
      const chId = typeof d.charge === "string" ? d.charge : d.charge?.id ?? null;
      const matchedContract = piId
        ? allContracts.find((c) => c.stripePaymentIntentId === piId) ?? null
        : null;
      const matchedPlan =
        (piId ? allPlans.find((p) => p.stripePaymentIntentId === piId) : null) ??
        (chId ? allPlans.find((p) => p.stripeChargeId === chId) : null) ??
        null;

      const { packet, packetHash } = await buildDisputeEvidencePacket(
        repo,
        sf,
        matchedContract?.id ?? null,
        matchedPlan?.id ?? null
      );

      await sf.upsertPaymentDispute({
        stripeDisputeId: d.id,
        stripeChargeId: chId,
        stripePaymentIntentId: piId,
        contractId: matchedContract?.id ?? null,
        planId: matchedPlan?.id ?? null,
        amountMinor: d.amount,
        currency: d.currency,
        reason: d.reason,
        status: d.status,
        evidenceDueBy: d.evidence_details?.due_by
          ? new Date(d.evidence_details.due_by * 1000).toISOString()
          : null,
        hasEvidence: Boolean(d.evidence_details?.has_evidence),
        pastDue: Boolean(d.evidence_details?.past_due),
        evidencePacketJson: packet,
        evidencePacketHash: packetHash,
        submittedBy: null,
        submittedAt: null,
      });
    }
  }

  const all = await sf.listPaymentDisputes();
  if (actor.role === "ADMIN" && !actor.isDemoWorkspace) return all;

  const orgPlans = new Set(
    (await sf.listSettlementPlans({ buyerOrgId: actor.organisationId })).map((p) => p.id)
  );
  const orgContracts = new Set(
    (
      await repo.listContractsForUser({
        id: actor.userId,
        organisationId: actor.organisationId,
        role: actor.role,
        email: actor.email,
        displayName: actor.displayName,
        createdAt: "",
      })
    ).map((c) => c.id)
  );
  return all.filter(
    (d) =>
      (d.planId && orgPlans.has(d.planId)) ||
      (d.contractId && orgContracts.has(d.contractId)) ||
      (!d.planId && !d.contractId && actor.role === "ADMIN")
  );
}

export async function submitStripeDisputeEvidenceService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    stripeDisputeId: string;
    submitToStripe?: boolean;
    narrative?: string;
    seedContractIdForLocalDemo?: string;
    seedPlanIdForLocalDemo?: string;
  }
): Promise<StripePaymentDisputeRecord> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_DISPUTE_EVIDENCE",
      403,
      "Only Buyer or Admin may assemble and submit dispute evidence."
    );
  }

  const existing = await sf.getPaymentDisputeByStripeId(input.stripeDisputeId);
  const contractId = existing?.contractId ?? input.seedContractIdForLocalDemo ?? null;
  const planId = existing?.planId ?? input.seedPlanIdForLocalDemo ?? null;

  const { packet, packetHash } = await buildDisputeEvidencePacket(
    repo,
    sf,
    contractId,
    planId,
    input.narrative
  );

  const cfg = resolvePaymentRuntimeConfig();
  let status = existing?.status || "needs_response";
  let hasEvidence = true;

  if (
    cfg.mode === "STRIPE_TEST_SANDBOX" &&
    cfg.stripeSecretKey &&
    !input.stripeDisputeId.startsWith("dp_sim_")
  ) {
    const stripe = new Stripe(cfg.stripeSecretKey);
    const updated = await stripe.disputes.update(input.stripeDisputeId, {
      evidence: {
        product_description: `ProofLedger PBW Evidence Hash ${packetHash}`,
        service_documentation: JSON.stringify(packet.verificationSummary).slice(0, 1500),
        uncategorized_text: String(packet.buyerOrPlatformNarrative).slice(0, 2000),
      },
      submit: Boolean(input.submitToStripe),
      metadata: {
        evidencePacketHash: packetHash,
      },
    });
    status = updated.status;
    hasEvidence = Boolean(updated.evidence_details?.has_evidence);
  } else {
    status = input.submitToStripe ? "under_review" : "needs_response";
  }

  const linkedPlan = planId ? await sf.getSettlementPlanById(planId) : null;
  const linkedContract = contractId ? await repo.getContractById(contractId) : null;
  const resolvedAmountMinor =
    existing?.amountMinor && existing.amountMinor > 0
      ? existing.amountMinor
      : linkedPlan?.verifiedCaptureMinor || linkedContract?.maximumAmountMinor || 100;

  const saved = await sf.upsertPaymentDispute({
    stripeDisputeId: input.stripeDisputeId,
    stripeChargeId: existing?.stripeChargeId ?? null,
    stripePaymentIntentId: existing?.stripePaymentIntentId ?? null,
    contractId,
    planId,
    amountMinor: resolvedAmountMinor,
    currency: existing?.currency ?? "usd",
    reason: existing?.reason ?? "general",
    status,
    evidenceDueBy: existing?.evidenceDueBy ?? null,
    hasEvidence,
    pastDue: existing?.pastDue ?? false,
    evidencePacketJson: packet,
    evidencePacketHash: packetHash,
    submittedBy: input.submitToStripe ? actor.userId : existing?.submittedBy ?? null,
    submittedAt: input.submitToStripe ? new Date().toISOString() : existing?.submittedAt ?? null,
  });

  if (contractId) {
    await repo.appendAuditEvent({
      contractId,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: input.submitToStripe
        ? "STRIPE_DISPUTE_EVIDENCE_SUBMITTED"
        : "STRIPE_DISPUTE_EVIDENCE_STAGED",
      payload: {
        stripeDisputeId: saved.stripeDisputeId,
        evidencePacketHash: packetHash,
        submitToStripe: Boolean(input.submitToStripe),
      },
    });
  }

  return saved;
}
