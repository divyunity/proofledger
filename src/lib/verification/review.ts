import { z } from "zod";
import { canonicalHash, newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import { withEntityLock } from "@/lib/payments/locks";
import {
  DomainError,
  type ReasonCode,
  type SessionActor,
  type VerificationReceiptRecord,
} from "@/lib/types/domain";

export const reviewReceiptSchema = z.object({
  decision: z.enum(["ACCEPTED", "REJECTED"]),
  justification: z
    .string()
    .trim()
    .min(5, "Reviewer justification must be at least 5 characters")
    .max(1000),
});

export async function reviewReceiptService(
  repo: ProofLedgerRepository,
  actor: SessionActor,
  receiptId: string,
  rawInput: unknown
): Promise<VerificationReceiptRecord> {
  if (actor.role !== "REVIEWER") {
    throw new DomainError(
      "FORBIDDEN_REVIEW",
      403,
      "Only an assigned Reviewer can adjudicate REVIEW_REQUIRED records."
    );
  }

  const parsed = reviewReceiptSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_REVIEW_INPUT", 400, "Invalid review payload.", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;

  return withEntityLock(`review:${receiptId}`, async () => {
    const original = await repo.getVerificationReceiptById(receiptId);
    if (!original) {
      throw new DomainError("RECEIPT_NOT_FOUND", 404, "Verification receipt not found.");
    }

    const contract = await repo.getContractById(original.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Parent contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo reviewer cannot review non-demo contracts."
      );
    }

    if (contract.reviewerId !== actor.userId) {
      throw new DomainError(
        "FORBIDDEN_REVIEWER_ASSIGNMENT",
        403,
        "Reviewer is not assigned to this contract."
      );
    }

    return withEntityLock(`contract-review:${contract.id}`, async () => {
      if (!original.isCurrent || original.verdict !== "REVIEW_REQUIRED") {
        throw new DomainError(
          "RECEIPT_NOT_REVIEWABLE",
          409,
          `Receipt is in state ${original.verdict} (isCurrent=${original.isCurrent}) and cannot be reviewed.`
        );
      }

      const allocations = await repo.listActiveAllocations(contract.id);
      if (allocations.some((a) => a.billableIdentity === original.billableIdentity)) {
        throw new DomainError(
          "IDENTITY_ALREADY_ALLOCATED",
          409,
          "Cannot modify a receipt whose billable identity is already locked in a settlement."
        );
      }

      const settlements = await repo.listSettlements(contract.id);
      const hasApprovedOrCaptured = settlements.some((s) =>
        ["APPROVED", "CAPTURE_PENDING", "SETTLED", "RECONCILIATION_REQUIRED"].includes(
          s.status
        )
      );
      if (hasApprovedOrCaptured) {
        throw new DomainError(
          "SETTLEMENT_ALREADY_APPROVED",
          409,
          "Existing contract settlement is already approved or captured; subsequent approvals require a separate adjustment settlement tranche."
        );
      }

      const deliverable = await repo.getDeliverableById(original.deliverableId);
      if (!deliverable || !deliverable.isCurrent) {
        throw new DomainError(
          "DELIVERABLE_SUPERSEDED",
          409,
          "Deliverable was superseded by a newer correction version and can no longer be reviewed."
        );
      }

      if (input.decision === "ACCEPTED") {
        const currentAccepted = (
          await repo.listVerificationReceipts(contract.id, false)
        ).filter((r) => r.isCurrent && r.verdict === "ACCEPTED").length;
        if (currentAccepted >= contract.orderedQuantity) {
          throw new DomainError(
            "EXCEEDS_CONTRACTED_QUANTITY",
            409,
            `Contract orderedQuantity (${contract.orderedQuantity}) is already reached.`
          );
        }
      }

      const newReceiptId = newId("rcp");
      const reasonCodes: ReasonCode[] =
        input.decision === "ACCEPTED" ? ["HUMAN_APPROVED"] : ["HUMAN_REJECTED"];
      const billableAmountMinor =
        input.decision === "ACCEPTED" ? contract.unitPriceMinor : 0;
      const reasonSummary = `Human reviewer (${actor.displayName}) marked ${input.decision}: ${input.justification}`;

      const evidenceHash = canonicalHash({
        contractId: contract.id,
        submissionId: original.submissionId,
        deliverableId: deliverable.id,
        deliverableContentHash: deliverable.contentHash,
        billableIdentity: original.billableIdentity,
        policyId: original.policyId,
        policyVersion: original.policyVersion,
        verdict: input.decision,
        reasonCodes,
        verificationMethod: "HUMAN_REVIEW",
        reviewerId: actor.userId,
        reviewJustification: input.justification,
        billableAmountMinor,
      });

      const newReceipt: VerificationReceiptRecord = {
        id: newReceiptId,
        contractId: contract.id,
        submissionId: original.submissionId,
        deliverableId: deliverable.id,
        billableIdentity: original.billableIdentity,
        policyId: original.policyId,
        policyVersion: original.policyVersion,
        verdict: input.decision,
        reasonCodes,
        reasonSummary,
        evidenceHash,
        verificationMethod: "HUMAN_REVIEW",
        reviewerId: actor.userId,
        reviewJustification: input.justification,
        billableAmountMinor,
        isCurrent: true,
        supersededByReceiptId: null,
        createdAt: new Date().toISOString(),
      };

      return repo.applyHumanReview({
        contractId: contract.id,
        originalReceiptId: original.id,
        newReceipt,
        deliverableId: deliverable.id,
        deliverableStatus: input.decision,
        nextContractStatus: "VERIFIED",
        actor: { id: actor.userId, role: actor.role },
      });
    });
  });
}
