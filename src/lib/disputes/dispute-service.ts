import { z } from "zod";
import { canonicalHash, newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { withEntityLock } from "@/lib/payments/locks";
import { DomainError, type ReasonCode, type SessionActor } from "@/lib/types/domain";

export const openDisputeSchema = z.object({
  contractId: z.string().trim().min(1),
  verificationReceiptId: z.string().trim().min(1),
  reasonCode: z.string().trim().min(2).max(80),
  description: z.string().trim().min(10).max(2000),
  evidence: z.record(z.string(), z.unknown()).optional().default({}),
});

export const respondDisputeSchema = z.object({
  response: z.string().trim().min(5).max(2000),
  escalateToReviewer: z.boolean().optional().default(true),
});

export const resolveDisputeSchema = z.object({
  decision: z.enum(["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"]),
  resolutionSummary: z.string().trim().min(5).max(2000),
});

export async function openDisputeService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  rawInput: unknown
) {
  const parsed = openDisputeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_DISPUTE", 400, "Invalid dispute payload.", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;
  const contract = await repo.getContractById(input.contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo accounts cannot open disputes on non-demo contracts."
    );
  }
  if (contract.status === "CANCELLED") {
    throw new DomainError("CONTRACT_CANCELLED", 409, "Cannot dispute a cancelled contract.");
  }

  const isVendor =
    actor.role === "VENDOR" &&
    (contract.vendorId === actor.userId || contract.vendorOrgId === actor.organisationId);
  const isBuyer =
    actor.role === "BUYER" &&
    (contract.buyerId === actor.userId || contract.buyerOrgId === actor.organisationId);
  if (!isVendor && !isBuyer) {
    throw new DomainError(
      "FORBIDDEN_DISPUTE_CREATE",
      403,
      "Only contract Buyer or Vendor can open a dispute."
    );
  }

  const receipt = await repo.getVerificationReceiptById(input.verificationReceiptId);
  if (!receipt || receipt.contractId !== contract.id) {
    throw new DomainError("RECEIPT_NOT_FOUND", 404, "Receipt not found for contract.");
  }

  const existingDisputes = await v2.listDisputes({ contractId: contract.id });
  const duplicateOpen = existingDisputes.find(
    (d) =>
      d.verificationReceiptId === receipt.id &&
      !["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"].includes(d.status)
  );
  if (duplicateOpen) {
    throw new DomainError(
      "DISPUTE_ALREADY_OPEN",
      409,
      `An active dispute (${duplicateOpen.id}) is already open for this receipt.`
    );
  }

  const dispute = await v2.createDispute({
    contractId: contract.id,
    verificationReceiptId: receipt.id,
    deliverableId: receipt.deliverableId,
    openedBy: actor.userId,
    openedRole: actor.role,
    reasonCode: input.reasonCode,
    description: input.description,
    evidence: input.evidence,
    status: "OPEN",
    assignedReviewerId: contract.reviewerId,
    buyerResponse: null,
    resolutionSummary: null,
    resolvedBy: null,
    resolvedAt: null,
  });

  await v2.addDisputeMessage({
    disputeId: dispute.id,
    authorId: actor.userId,
    authorRole: actor.role,
    body: input.description,
  });

  await repo.appendAuditEvent({
    contractId: contract.id,
    actorId: actor.userId,
    actorRole: actor.role,
    eventType: "DISPUTE_OPENED",
    payload: {
      disputeId: dispute.id,
      receiptId: receipt.id,
      billableIdentity: receipt.billableIdentity,
      reasonCode: input.reasonCode,
    },
  });

  const targetUserId = isVendor ? contract.buyerId : contract.vendorId;
  const targetRole = isVendor ? "BUYER" : "VENDOR";
  await repo.createNotification({
    contractId: contract.id,
    recipientUserId: targetUserId,
    recipientRole: targetRole,
    eventType: "DISPUTE_OPENED",
    title: "Verification dispute opened",
    message: `${actor.displayName} disputed ${receipt.billableIdentity}: ${input.reasonCode}`,
    destinationPath: `/reviewer/disputes`,
    dedupeKey: `dispute_open:${dispute.id}`,
  });

  return dispute;
}

export async function respondToDisputeService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  disputeId: string,
  rawInput: unknown
) {
  const dispute = await v2.getDisputeById(disputeId);
  if (!dispute) {
    throw new DomainError("DISPUTE_NOT_FOUND", 404, "Dispute not found.");
  }
  const contract = await repo.getContractById(dispute.contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo accounts cannot respond to non-demo disputes."
    );
  }

  if (["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"].includes(dispute.status)) {
    throw new DomainError(
      "DISPUTE_ALREADY_RESOLVED",
      409,
      "Resolved or closed disputes cannot receive buyer escalation responses."
    );
  }

  if (
    actor.role !== "BUYER" ||
    (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId)
  ) {
    throw new DomainError(
      "FORBIDDEN_DISPUTE_RESPONSE",
      403,
      "Only Buyer can submit buyer response."
    );
  }

  const parsed = respondDisputeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_RESPONSE", 400, "Valid response text required.");
  }

  const updated = await v2.updateDispute({
    disputeId: dispute.id,
    status: parsed.data.escalateToReviewer ? "UNDER_REVIEW" : "BUYER_RESPONDED",
    buyerResponse: parsed.data.response,
    assignedReviewerId: contract.reviewerId,
  });

  await v2.addDisputeMessage({
    disputeId: dispute.id,
    authorId: actor.userId,
    authorRole: actor.role,
    body: parsed.data.response,
  });

  if (contract.reviewerId && parsed.data.escalateToReviewer) {
    await repo.createNotification({
      contractId: contract.id,
      recipientUserId: contract.reviewerId,
      recipientRole: "REVIEWER",
      eventType: "DISPUTE_ESCALATED",
      title: "Dispute escalated for QA adjudication",
      message: `Dispute ${dispute.id} requires reviewer resolution.`,
      destinationPath: `/reviewer/disputes`,
      dedupeKey: `dispute_escalated:${dispute.id}`,
    });
  }

  return updated;
}

export async function resolveDisputeService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  disputeId: string,
  rawInput: unknown
) {
  return withEntityLock(`dispute:${disputeId}`, async () => {
    const dispute = await v2.getDisputeById(disputeId);
    if (!dispute) {
      throw new DomainError("DISPUTE_NOT_FOUND", 404, "Dispute not found.");
    }
    const contract = await repo.getContractById(dispute.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo reviewers cannot resolve non-demo disputes."
      );
    }

    if (actor.role !== "REVIEWER" || contract.reviewerId !== actor.userId) {
      throw new DomainError(
        "FORBIDDEN_DISPUTE_RESOLUTION",
        403,
        "Only the assigned contract Reviewer may resolve escalated disputes."
      );
    }

    if (["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"].includes(dispute.status)) {
      throw new DomainError("DISPUTE_ALREADY_RESOLVED", 409, "Dispute is already resolved.");
    }

    const parsed = resolveDisputeSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_RESOLUTION",
        400,
        "Valid resolution decision and summary required."
      );
    }

    const now = new Date().toISOString();
    const receipt = await repo.getVerificationReceiptById(dispute.verificationReceiptId);
    const deliverable = receipt ? await repo.getDeliverableById(receipt.deliverableId) : null;
    const activeAllocations = await repo.listActiveAllocations(contract.id);
    const isAlreadyAllocated = receipt
      ? activeAllocations.some((a) => a.billableIdentity === receipt.billableIdentity)
      : false;
    const allSettlements = await repo.listSettlements(contract.id);
    const inFlightSettlement = allSettlements.find((s) =>
      ["APPROVED", "CAPTURE_PENDING", "RECONCILIATION_REQUIRED"].includes(s.status)
    );
    const settledSettlement = allSettlements.find((s) => s.status === "SETTLED");

    if (parsed.data.decision === "RESOLVED_ACCEPTED" && inFlightSettlement) {
      throw new DomainError(
        "SETTLEMENT_IN_FLIGHT",
        409,
        `Cannot alter acceptance verdict while settlement ${inFlightSettlement.id} is in status ${inFlightSettlement.status}.`
      );
    }

    let adjustmentCreated = null;
    if (parsed.data.decision === "RESOLVED_ACCEPTED" && receipt && deliverable) {
      if (!isAlreadyAllocated && !settledSettlement && receipt.isCurrent) {
        if (!deliverable.isCurrent) {
          throw new DomainError(
            "DELIVERABLE_SUPERSEDED",
            409,
            "Disputed deliverable was superseded by a newer submission."
          );
        }
        const currentAccepted = (
          await repo.listVerificationReceipts(contract.id, false)
        ).filter((r) => r.isCurrent && r.verdict === "ACCEPTED").length;
        if (currentAccepted >= contract.orderedQuantity) {
          throw new DomainError(
            "EXCEEDS_CONTRACTED_QUANTITY",
            409,
            `Contract orderedQuantity (${contract.orderedQuantity}) ceiling has already been reached.`
          );
        }

        const reasonCodes: ReasonCode[] = ["HUMAN_APPROVED"];
        const evidenceHash = canonicalHash({
          contractId: contract.id,
          submissionId: receipt.submissionId,
          deliverableId: deliverable.id,
          deliverableContentHash: deliverable.contentHash,
          billableIdentity: receipt.billableIdentity,
          policyId: receipt.policyId,
          policyVersion: receipt.policyVersion,
          verdict: "ACCEPTED",
          reasonCodes,
          verificationMethod: "HUMAN_REVIEW",
          reviewerId: actor.userId,
          reviewJustification: parsed.data.resolutionSummary,
          billableAmountMinor: contract.unitPriceMinor,
        });

        await repo.applyHumanReview({
          contractId: contract.id,
          originalReceiptId: receipt.id,
          allowedOriginalVerdicts: ["REVIEW_REQUIRED", "REJECTED"],
          newReceipt: {
            id: newId("rcp"),
            contractId: contract.id,
            submissionId: receipt.submissionId,
            deliverableId: deliverable.id,
            billableIdentity: receipt.billableIdentity,
            policyId: receipt.policyId,
            policyVersion: receipt.policyVersion,
            verdict: "ACCEPTED",
            reasonCodes,
            reasonSummary: `Dispute ${dispute.id} resolved ACCEPTED: ${parsed.data.resolutionSummary}`,
            evidenceHash,
            verificationMethod: "HUMAN_REVIEW",
            reviewerId: actor.userId,
            reviewJustification: parsed.data.resolutionSummary,
            billableAmountMinor: contract.unitPriceMinor,
            isCurrent: true,
            supersededByReceiptId: null,
            createdAt: now,
          },
          deliverableId: deliverable.id,
          deliverableStatus: "ACCEPTED",
          nextContractStatus: contract.status,
          actor: { id: actor.userId, role: actor.role },
        });
      } else if (settledSettlement && !isAlreadyAllocated) {
        adjustmentCreated = await v2.createRefundOrAdjustment({
          contractId: contract.id,
          settlementId: settledSettlement.id,
          kind: "CREDIT_ADJUSTMENT",
          amountMinor: contract.unitPriceMinor,
          currency: contract.currency,
          reason: `Post-settlement dispute ${dispute.id} resolved ACCEPTED for ${receipt.billableIdentity}`,
          stripeRefundId: null,
          stripePaymentIntentId: null,
          status: "PENDING",
          createdBy: actor.userId,
        });
      }
    }

    const updated = await v2.updateDispute({
      disputeId: dispute.id,
      status: parsed.data.decision,
      resolutionSummary: parsed.data.resolutionSummary,
      resolvedBy: actor.userId,
      resolvedAt: now,
    });

    await v2.addDisputeMessage({
      disputeId: dispute.id,
      authorId: actor.userId,
      authorRole: actor.role,
      body: `[${parsed.data.decision}] ${parsed.data.resolutionSummary}`,
    });

    await repo.appendAuditEvent({
      contractId: contract.id,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "DISPUTE_RESOLVED",
      payload: {
        disputeId: dispute.id,
        decision: parsed.data.decision,
        resolutionSummary: parsed.data.resolutionSummary,
        adjustmentId: adjustmentCreated?.id ?? null,
      },
    });

    return { dispute: updated, adjustment: adjustmentCreated };
  });
}
