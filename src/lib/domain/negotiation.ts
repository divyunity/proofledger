import { z } from "zod";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { DomainError, USD_MINIMUM_SETTLEMENT_MINOR, type SessionActor } from "@/lib/types/domain";
import type { AdapterType, BillingCadence, PricingModel } from "@/lib/types/v2";

export const negotiateContractSchema = z.object({
  action: z.enum(["PROPOSE", "COUNTER", "ACCEPT", "REJECT", "AMEND"]),
  message: z.string().trim().min(2).max(1000),
  proposedTerms: z
    .object({
      orderedQuantity: z.number().int().positive().max(10000).optional(),
      unitPriceMinor: z.number().int().positive().max(10_000_000).optional(),
      pricingModel: z.enum(["PER_UNIT", "FIXED_PRICE", "MILESTONE"]).optional(),
      billingCadence: z.enum(["BATCH", "RECURRING_USAGE", "MILESTONE"]).optional(),
      adapterType: z
        .enum([
          "DATA_ANNOTATION",
          "TRANSCRIPTION",
          "TRANSLATION",
          "SOFTWARE_QA",
          "DOCUMENT_EXTRACTION",
        ])
        .optional(),
    })
    .optional()
    .default({}),
});

export const createMilestoneSchema = z.object({
  title: z.string().trim().min(2).max(160),
  targetQuantity: z.number().int().positive(),
  amountMinor: z.number().int().positive(),
  dueDate: z.string().trim().nullable().optional().default(null),
});

export async function ensureContractV2Metadata(
  v2: V2EcosystemStore,
  contractId: string,
  defaults?: {
    pricingModel?: PricingModel;
    billingCadence?: BillingCadence;
    adapterType?: AdapterType;
    platformFeeBps?: number;
  }
) {
  const existing = await v2.getContractV2Metadata(contractId);
  if (existing) return existing;
  return v2.upsertContractV2Metadata({
    contractId,
    pricingModel: defaults?.pricingModel ?? "PER_UNIT",
    billingCadence: defaults?.billingCadence ?? "BATCH",
    negotiationStatus: "MUTUALLY_ACCEPTED",
    adapterType: defaults?.adapterType ?? "DATA_ANNOTATION",
    platformFeeBps: defaults?.platformFeeBps ?? 250,
    buyerAcceptedAt: new Date().toISOString(),
    vendorAcceptedAt: null,
    stripeCustomerId: null,
    stripeProductId: null,
    stripePriceId: null,
    stripeMeterId: null,
    stripeMeterEventName: null,
    stripeSubscriptionId: null,
  });
}

export async function negotiateContractService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  contractId: string,
  rawInput: unknown
) {
  const contract = await repo.getContractById(contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo accounts cannot negotiate non-demo contracts."
    );
  }

  const isBuyer =
    actor.role === "BUYER" &&
    (contract.buyerId === actor.userId || contract.buyerOrgId === actor.organisationId);
  const isVendor =
    actor.role === "VENDOR" &&
    (contract.vendorId === actor.userId || contract.vendorOrgId === actor.organisationId);

  if (!isBuyer && !isVendor) {
    throw new DomainError(
      "FORBIDDEN_NEGOTIATION",
      403,
      "Only assigned Buyer or Vendor may negotiate contract terms."
    );
  }

  if (!["DRAFT", "AWAITING_AUTHORISATION"].includes(contract.status)) {
    throw new DomainError(
      "NEGOTIATION_CLOSED",
      409,
      `Contract in status ${contract.status} has locked terms and cannot be negotiated or rejected.`
    );
  }

  const parsed = negotiateContractSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_NEGOTIATION_INPUT", 400, "Invalid negotiation payload.", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;
  const meta = await ensureContractV2Metadata(v2, contract.id);

  // Validate proposed price/quantity upfront if present
  const nextQty = input.proposedTerms.orderedQuantity ?? contract.orderedQuantity;
  const nextUnitPrice = input.proposedTerms.unitPriceMinor ?? contract.unitPriceMinor;
  const nextMaxMinor = nextQty * nextUnitPrice;
  if (!Number.isSafeInteger(nextMaxMinor) || nextMaxMinor < USD_MINIMUM_SETTLEMENT_MINOR) {
    throw new DomainError(
      "INVALID_NEGOTIATION_TERMS",
      400,
      `Proposed commercial value (${nextMaxMinor} cents) must satisfy integer USD minimum of ${USD_MINIMUM_SETTLEMENT_MINOR} cents.`
    );
  }

  const now = new Date().toISOString();
  let nextNegStatus = meta.negotiationStatus;
  let buyerAcceptedAt = meta.buyerAcceptedAt;
  let vendorAcceptedAt = meta.vendorAcceptedAt;

  if (input.action === "PROPOSE" || input.action === "COUNTER" || input.action === "AMEND") {
    nextNegStatus = isBuyer ? "PENDING_VENDOR" : "PENDING_BUYER";
    if (isBuyer) {
      buyerAcceptedAt = now;
      vendorAcceptedAt = null;
    } else {
      vendorAcceptedAt = now;
      buyerAcceptedAt = null;
    }
  } else if (input.action === "ACCEPT") {
    if (Object.keys(input.proposedTerms).length > 0) {
      throw new DomainError(
        "INVALID_NEGOTIATION_ACCEPT",
        400,
        "Cannot alter proposedTerms inside an ACCEPT action; use COUNTER or AMEND."
      );
    }
    if (isBuyer) buyerAcceptedAt = now;
    if (isVendor) vendorAcceptedAt = now;
    nextNegStatus =
      buyerAcceptedAt && vendorAcceptedAt
        ? "MUTUALLY_ACCEPTED"
        : isBuyer
          ? "PENDING_VENDOR"
          : "PENDING_BUYER";
  } else if (input.action === "REJECT") {
    nextNegStatus = "REJECTED";
  }

  const updatedMeta = await v2.upsertContractV2Metadata({
    ...meta,
    pricingModel: input.proposedTerms.pricingModel ?? meta.pricingModel,
    billingCadence: input.proposedTerms.billingCadence ?? meta.billingCadence,
    adapterType: input.proposedTerms.adapterType ?? meta.adapterType,
    negotiationStatus: nextNegStatus,
    buyerAcceptedAt,
    vendorAcceptedAt,
  });

  // Apply proposed quantity / price terms to contract if changed in DRAFT/AWAITING_AUTHORISATION
  if (
    (input.proposedTerms.orderedQuantity !== undefined ||
      input.proposedTerms.unitPriceMinor !== undefined) &&
    (input.action === "PROPOSE" || input.action === "COUNTER" || input.action === "AMEND")
  ) {
    await repo.updateContractTerms({
      contractId: contract.id,
      orderedQuantity: nextQty,
      unitPriceMinor: nextUnitPrice,
      maximumAmountMinor: nextMaxMinor,
      actor: { id: actor.userId, role: actor.role },
      eventType: "CONTRACT_TERMS_AMENDED",
      auditPayload: {
        orderedQuantity: nextQty,
        unitPriceMinor: nextUnitPrice,
        maximumAmountMinor: nextMaxMinor,
        action: input.action,
      },
    });
  }

  if (nextNegStatus === "MUTUALLY_ACCEPTED" && contract.status === "DRAFT") {
    await repo.updateContractAuthState({
      contractId: contract.id,
      status: "AWAITING_AUTHORISATION",
      actor: { id: actor.userId, role: actor.role },
      eventType: "CONTRACT_READY_FOR_AUTHORISATION",
      auditPayload: { negotiationStatus: nextNegStatus },
    });
  } else if (nextNegStatus === "REJECTED" && contract.status === "DRAFT") {
    await repo.updateContractAuthState({
      contractId: contract.id,
      status: "CANCELLED",
      authorisedAmountMinor: 0,
      actor: { id: actor.userId, role: actor.role },
      eventType: "CONTRACT_NEGOTIATION_REJECTED_DRAFT",
      auditPayload: { negotiationStatus: nextNegStatus },
    });
  }

  const event = await v2.addNegotiationEvent({
    contractId: contract.id,
    actorId: actor.userId,
    actorRole: actor.role,
    action: input.action,
    proposedTerms: input.proposedTerms,
    message: input.message,
  });

  await repo.appendAuditEvent({
    contractId: contract.id,
    actorId: actor.userId,
    actorRole: actor.role,
    eventType: `CONTRACT_NEGOTIATION_${input.action}`,
    payload: {
      negotiationStatus: nextNegStatus,
      proposedTerms: input.proposedTerms,
      message: input.message,
    },
  });

  const recipientUserId = isBuyer ? contract.vendorId : contract.buyerId;
  const recipientRole = isBuyer ? "VENDOR" : "BUYER";
  await repo.createNotification({
    contractId: contract.id,
    recipientUserId,
    recipientRole,
    eventType: "CONTRACT_NEGOTIATION",
    title: `Contract ${input.action.toLowerCase()} from ${actor.role}`,
    message: input.message,
    destinationPath: `/contracts/${contract.id}`,
    dedupeKey: `neg:${event.id}`,
  });

  return { metadata: updatedMeta, event };
}

export async function addContractMilestoneService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  contractId: string,
  rawInput: unknown
) {
  const contract = await repo.getContractById(contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo accounts cannot manage non-demo milestones."
    );
  }
  if (
    actor.role !== "BUYER" ||
    (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId)
  ) {
    throw new DomainError("FORBIDDEN_MILESTONE", 403, "Only Buyer may define milestones.");
  }

  const parsed = createMilestoneSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_MILESTONE", 400, "Invalid milestone payload.");
  }

  const existing = await v2.listMilestones(contract.id);
  const cumulativeAmount =
    existing.reduce((s, m) => s + m.amountMinor, 0) + parsed.data.amountMinor;
  if (cumulativeAmount > contract.maximumAmountMinor) {
    throw new DomainError(
      "MILESTONE_EXCEEDS_CONTRACT_CEILING",
      400,
      `Milestone sum (${cumulativeAmount}) exceeds contract ceiling (${contract.maximumAmountMinor}).`
    );
  }

  const milestone = await v2.createMilestone({
    contractId: contract.id,
    title: parsed.data.title,
    targetQuantity: parsed.data.targetQuantity,
    amountMinor: parsed.data.amountMinor,
    dueDate: parsed.data.dueDate,
  });

  await repo.appendAuditEvent({
    contractId: contract.id,
    actorId: actor.userId,
    actorRole: actor.role,
    eventType: "MILESTONE_CREATED",
    payload: {
      milestoneId: milestone.id,
      sequenceNo: milestone.sequenceNo,
      amountMinor: milestone.amountMinor,
    },
  });

  return milestone;
}
