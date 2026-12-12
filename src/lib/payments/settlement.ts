import Stripe from "stripe";
import { z } from "zod";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { canonicalHash, newId, sha256Hex } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { verifyContractIntegrityService } from "@/lib/integrity/verify";
import {
  type GatewayPaymentIntent,
  type PaymentGateway,
} from "@/lib/payments/gateway";
import { withEntityLock } from "@/lib/payments/locks";
import type { PrivateStorage } from "@/lib/storage/private-storage";
import {
  DomainError,
  USD_MINIMUM_SETTLEMENT_MINOR,
  type BillableIdentityAllocationRecord,
  type ContractRecord,
  type SessionActor,
  type SettlementItemRecord,
  type SettlementMode,
  type SettlementRecord,
} from "@/lib/types/domain";
import type { ConnectStatus } from "@/lib/types/v2";

export const authorizeContractSchema = z.object({
  confirmInSimulator: z.boolean().optional(),
  simulatorOutcome: z
    .enum(["SUCCEEDED_AUTH", "CARD_DECLINED", "EXPIRED", "CANCELLED"])
    .optional(),
  paymentIntentId: z.string().trim().min(1).optional(),
});

export const approveSettlementSchema = z.object({
  acknowledgeUnresolved: z.boolean().optional().default(false),
});

export const captureSettlementSchema = z
  .object({
    deferWebhookReconciliation: z.boolean().optional().default(false),
  })
  .optional();

function assertBuyerOfContract(actor: SessionActor, contract: ContractRecord): void {
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo workspace accounts cannot access non-demo contracts."
    );
  }
  if (actor.role !== "BUYER") {
    throw new DomainError(
      "FORBIDDEN_FINANCIAL_ACTION",
      403,
      `Role ${actor.role} is not permitted to perform buyer financial actions.`
    );
  }
  if (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId) {
    throw new DomainError(
      "FORBIDDEN_CONTRACT_ACCESS",
      403,
      "Buyer does not belong to this contract's buyer organisation."
    );
  }
}

function assertGatewayMatchesSettlement(
  gateway: PaymentGateway,
  settlement: SettlementRecord
): void {
  if (gateway.kind !== settlement.paymentGateway) {
    throw new DomainError(
      "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
      409,
      `Gateway mismatch: settlement belongs to ${settlement.paymentGateway}, active gateway is ${gateway.kind}. Cross-gateway modification is forbidden.`
    );
  }
}

export async function authorizeContractService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  actor: SessionActor,
  contractId: string,
  rawInput: unknown = {}
): Promise<{
  contract: ContractRecord;
  paymentIntent: GatewayPaymentIntent;
}> {
  return withEntityLock(`auth:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);

    if (contract.settlementMode !== "MANUAL_CAPTURE") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        `Contract is configured for ${contract.settlementMode}; use Stripe Billing provisioning instead of manual PaymentIntent authorisation.`
      );
    }

    const parsed = authorizeContractSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new DomainError("INVALID_AUTH_INPUT", 400, "Invalid authorisation payload.", {
        issues: parsed.error.issues,
      });
    }
    const input = parsed.data;

    if (input.paymentIntentId) {
      return verifyExistingAuthorisationService(
        repo,
        gateway,
        actor,
        contract,
        input.paymentIntentId
      );
    }

    if (
      !["DRAFT", "AWAITING_AUTHORISATION", "PAYMENT_FAILED", "AUTHORISATION_EXPIRED"].includes(
        contract.status
      )
    ) {
      if (contract.status === "AUTHORISED" && contract.stripePaymentIntentId) {
        if (contract.paymentGateway && contract.paymentGateway !== gateway.kind) {
          throw new DomainError(
            "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
            409,
            `Contract is bound to ${contract.paymentGateway} and cannot be accessed with ${gateway.kind}.`
          );
        }
        const existingIntent = await gateway.retrieveIntent(contract.stripePaymentIntentId);
        return { contract, paymentIntent: existingIntent };
      }
      throw new DomainError(
        "INVALID_CONTRACT_STATE",
        409,
        `Contract cannot be authorised from state ${contract.status}.`
      );
    }

    if (contract.paymentGateway && contract.paymentGateway !== gateway.kind) {
      throw new DomainError(
        "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
        409,
        `Contract was initiated under ${contract.paymentGateway}; refusing to mix with ${gateway.kind}.`
      );
    }

    const expectedMax = contract.orderedQuantity * contract.unitPriceMinor;
    if (
      expectedMax !== contract.maximumAmountMinor ||
      expectedMax < USD_MINIMUM_SETTLEMENT_MINOR
    ) {
      throw new DomainError(
        "INVALID_AUTHORISATION_AMOUNT",
        400,
        "Contract maximum amount does not satisfy integer minor-unit or USD minimum invariants."
      );
    }

    const attempts = (await repo.listPaymentAttempts(contract.id)).filter(
      (a) => a.operation === "AUTHORIZE" || a.operation === "REAUTHORIZE"
    );
    const idempotencyKey = `auth:${contract.id}:round:${attempts.length + 1}`;

    const attempt = await repo.createPaymentAttempt({
      contractId: contract.id,
      settlementId: null,
      operation: contract.status === "AUTHORISATION_EXPIRED" ? "REAUTHORIZE" : "AUTHORIZE",
      paymentGateway: gateway.kind,
      stripePaymentIntentId: null,
      idempotencyKey,
      amountMinor: expectedMax,
      currency: contract.currency,
      status: "PENDING",
    });

    let intent: GatewayPaymentIntent;
    try {
      intent = await gateway.createManualAuthIntent({
        contractId: contract.id,
        amountMinor: expectedMax,
        currency: contract.currency,
        idempotencyKey,
        metadata: {
          contractId: contract.id,
          workspaceScope: contract.workspaceScope,
          policyVersion: String(contract.policyVersion),
        },
      });
    } catch (err) {
      await repo.updatePaymentAttempt({
        id: attempt.id,
        status: "FAILED",
        errorCode: err instanceof DomainError ? err.code : "STRIPE_AUTH_ERROR",
        errorMessage: err instanceof Error ? err.message : "Failed to create PaymentIntent",
      });
      throw err;
    }

    if (
      gateway.kind === "LOCAL_SIMULATOR" &&
      input.confirmInSimulator &&
      gateway.confirmSimulatorIntent
    ) {
      try {
        intent = await gateway.confirmSimulatorIntent({
          paymentIntentId: intent.id,
          outcome: input.simulatorOutcome ?? "SUCCEEDED_AUTH",
        });
      } catch (err) {
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "FAILED",
          stripePaymentIntentId: intent.id,
          errorCode: err instanceof DomainError ? err.code : "SIMULATOR_CONFIRM_FAILED",
          errorMessage: err instanceof Error ? err.message : "Authorisation declined",
        });
        const failedContract = await repo.updateContractAuthState({
          contractId: contract.id,
          status: "PAYMENT_FAILED",
          stripePaymentIntentId: intent.id,
          paymentGateway: gateway.kind,
          actor: { id: actor.userId, role: actor.role },
          eventType: "AUTHORISATION_FAILED",
          auditPayload: {
            paymentIntentId: intent.id,
            reason: err instanceof Error ? err.message : "Card declined",
          },
        });
        return {
          contract: failedContract,
          paymentIntent: { ...intent, status: "requires_payment_method" },
        };
      }
    }

    return finalizeAuthorisationState(repo, attempt.id, actor, contract, intent);
  });
}

async function verifyExistingAuthorisationService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  actor: SessionActor,
  contract: ContractRecord,
  paymentIntentId: string
): Promise<{ contract: ContractRecord; paymentIntent: GatewayPaymentIntent }> {
  if (contract.paymentGateway && contract.paymentGateway !== gateway.kind) {
    throw new DomainError(
      "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
      409,
      "Cannot verify intent across different payment gateways."
    );
  }
  const intent = await gateway.retrieveIntent(paymentIntentId);
  if (intent.metadata.contractId !== contract.id) {
    throw new DomainError(
      "INTENT_CONTRACT_MISMATCH",
      409,
      "PaymentIntent metadata does not match this contract."
    );
  }

  const attempts = await repo.listPaymentAttempts(contract.id);
  const matchingAttempt = attempts.find((a) => a.stripePaymentIntentId === intent.id);
  const attemptId =
    matchingAttempt?.id ??
    (
      await repo.createPaymentAttempt({
        contractId: contract.id,
        settlementId: null,
        operation: "AUTHORIZE",
        paymentGateway: gateway.kind,
        stripePaymentIntentId: intent.id,
        idempotencyKey: `verify_auth:${contract.id}:${intent.id}`,
        amountMinor: contract.maximumAmountMinor,
        currency: contract.currency,
        status: "PENDING",
      })
    ).id;

  return finalizeAuthorisationState(repo, attemptId, actor, contract, intent);
}

async function finalizeAuthorisationState(
  repo: ProofLedgerRepository,
  attemptId: string,
  actor: SessionActor,
  contract: ContractRecord,
  intent: GatewayPaymentIntent
): Promise<{ contract: ContractRecord; paymentIntent: GatewayPaymentIntent }> {
  const isCapturable =
    intent.status === "requires_capture" &&
    intent.currency === contract.currency &&
    intent.amountCapturableMinor >= contract.maximumAmountMinor;

  if (isCapturable) {
    await repo.updatePaymentAttempt({
      id: attemptId,
      status: "SUCCEEDED",
      stripePaymentIntentId: intent.id,
      stripeStatus: intent.status,
    });
    const updated = await repo.updateContractAuthState({
      contractId: contract.id,
      status: "AUTHORISED",
      stripePaymentIntentId: intent.id,
      authorisedAmountMinor: intent.amountCapturableMinor,
      authorisationExpiresAt: intent.expiresAt,
      paymentGateway: intent.gateway,
      actor: { id: actor.userId, role: actor.role },
      eventType: "PAYMENT_AUTHORISED",
      auditPayload: {
        paymentIntentId: intent.id,
        gateway: intent.gateway,
        authorisedAmountMinor: intent.amountCapturableMinor,
        currency: intent.currency,
      },
    });
    for (const target of [
      { userId: updated.buyerId, role: "BUYER" as const },
      { userId: updated.vendorId, role: "VENDOR" as const },
    ]) {
      await repo.createNotification({
        contractId: updated.id,
        recipientUserId: target.userId,
        recipientRole: target.role,
        eventType: "PAYMENT_AUTHORISED",
        title: "Payment authorisation verified",
        message: `${updated.title} authorised for up to ${updated.authorisedAmountMinor} cents (${intent.gateway}).`,
        destinationPath: `/contracts/${updated.id}`,
        dedupeKey: `payment_authorised:${intent.id}:${target.userId}`,
      });
    }
    return { contract: updated, paymentIntent: intent };
  }

  const nextStatus =
    intent.status === "canceled"
      ? contract.status === "AUTHORISATION_EXPIRED"
        ? "AUTHORISATION_EXPIRED"
        : "PAYMENT_FAILED"
      : "AWAITING_AUTHORISATION";

  await repo.updatePaymentAttempt({
    id: attemptId,
    status: intent.status === "canceled" ? "FAILED" : "PENDING",
    stripePaymentIntentId: intent.id,
    stripeStatus: intent.status,
  });

  const updated = await repo.updateContractAuthState({
    contractId: contract.id,
    status: nextStatus,
    stripePaymentIntentId: intent.id,
    authorisedAmountMinor: 0,
    authorisationExpiresAt: intent.expiresAt,
    paymentGateway: intent.gateway,
    actor: { id: actor.userId, role: actor.role },
    eventType: "PAYMENT_INTENT_CREATED",
    auditPayload: {
      paymentIntentId: intent.id,
      gateway: intent.gateway,
      stripeStatus: intent.status,
      amountMinor: intent.amountMinor,
    },
  });

  return { contract: updated, paymentIntent: intent };
}

export async function reauthorizeContractService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  actor: SessionActor,
  contractId: string,
  rawInput: unknown = {}
): Promise<{ contract: ContractRecord; paymentIntent: GatewayPaymentIntent }> {
  return withEntityLock(`auth:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);

    if (contract.settlementMode !== "MANUAL_CAPTURE") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "Cannot reauthorise PaymentIntents on a METERED_BILLING contract."
      );
    }

    if (
      ![
        "AUTHORISATION_EXPIRED",
        "PAYMENT_FAILED",
        "VERIFIED",
        "REVIEW_REQUIRED",
        "APPROVED",
      ].includes(contract.status)
    ) {
      throw new DomainError(
        "REAUTHORISATION_NOT_ALLOWED",
        409,
        `Contract in state ${contract.status} cannot be reauthorised.`
      );
    }

    if (contract.paymentGateway && contract.paymentGateway !== gateway.kind) {
      throw new DomainError(
        "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
        409,
        `Contract belongs to ${contract.paymentGateway}; refusing to switch to ${gateway.kind}.`
      );
    }

    const parsed = authorizeContractSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new DomainError("INVALID_REAUTH_INPUT", 400, "Invalid reauthorisation payload.");
    }
    const input = parsed.data;

    const hasVerifiedReceipts =
      (await repo.listVerificationReceipts(contract.id, false)).length > 0;
    const hasSubmissions = (await repo.listSubmissions(contract.id)).length > 0;

    const attempts = await repo.listPaymentAttempts(contract.id);
    const idempotencyKey = `reauth:${contract.id}:round:${attempts.length + 1}`;
    const attempt = await repo.createPaymentAttempt({
      contractId: contract.id,
      settlementId: null,
      operation: "REAUTHORIZE",
      paymentGateway: gateway.kind,
      stripePaymentIntentId: null,
      idempotencyKey,
      amountMinor: contract.maximumAmountMinor,
      currency: contract.currency,
      status: "PENDING",
    });

    let intent: GatewayPaymentIntent;
    if (input.paymentIntentId) {
      intent = await gateway.retrieveIntent(input.paymentIntentId);
      if (intent.metadata.contractId !== contract.id) {
        throw new DomainError(
          "INTENT_CONTRACT_MISMATCH",
          409,
          "Replacement PaymentIntent metadata does not belong to this contract."
        );
      }
    } else {
      try {
        intent = await gateway.createManualAuthIntent({
          contractId: contract.id,
          amountMinor: contract.maximumAmountMinor,
          currency: contract.currency,
          idempotencyKey,
          metadata: {
            contractId: contract.id,
            reauthorisation: "true",
            replacedIntentId: contract.stripePaymentIntentId || "",
          },
        });
      } catch (err) {
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "FAILED",
          errorCode: err instanceof DomainError ? err.code : "STRIPE_REAUTH_ERROR",
          errorMessage: err instanceof Error ? err.message : "Failed to create reauth intent",
        });
        throw err;
      }
    }

    if (
      !input.paymentIntentId &&
      gateway.kind === "LOCAL_SIMULATOR" &&
      input.confirmInSimulator &&
      gateway.confirmSimulatorIntent
    ) {
      try {
        intent = await gateway.confirmSimulatorIntent({
          paymentIntentId: intent.id,
          outcome: input.simulatorOutcome ?? "SUCCEEDED_AUTH",
        });
      } catch (err) {
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "FAILED",
          stripePaymentIntentId: intent.id,
          errorCode: err instanceof DomainError ? err.code : "SIMULATOR_CONFIRM_FAILED",
          errorMessage: err instanceof Error ? err.message : "Reauthorisation declined",
        });
        const failedContract = await repo.updateContractAuthState({
          contractId: contract.id,
          status: "PAYMENT_FAILED",
          stripePaymentIntentId: intent.id,
          paymentGateway: gateway.kind,
          actor: { id: actor.userId, role: actor.role },
          eventType: "REAUTHORISATION_FAILED",
          auditPayload: {
            paymentIntentId: intent.id,
            reason: err instanceof Error ? err.message : "Card declined",
          },
        });
        return {
          contract: failedContract,
          paymentIntent: { ...intent, status: "requires_payment_method" },
        };
      }
    }

    const isCapturable =
      intent.status === "requires_capture" &&
      intent.currency === contract.currency &&
      intent.amountCapturableMinor >= contract.maximumAmountMinor;

    const restoredStatus = isCapturable
      ? hasVerifiedReceipts
        ? "VERIFIED"
        : hasSubmissions
          ? "SUBMITTED"
          : "AUTHORISED"
      : contract.status;

    await repo.updatePaymentAttempt({
      id: attempt.id,
      status: isCapturable ? "SUCCEEDED" : "PENDING",
      stripePaymentIntentId: intent.id,
      stripeStatus: intent.status,
    });

    const updated = await repo.updateContractAuthState({
      contractId: contract.id,
      status: restoredStatus,
      stripePaymentIntentId: intent.id,
      authorisedAmountMinor: isCapturable ? intent.amountCapturableMinor : 0,
      authorisationExpiresAt: intent.expiresAt,
      paymentGateway: intent.gateway,
      actor: { id: actor.userId, role: actor.role },
      eventType: isCapturable ? "AUTHORISATION_REPLACED" : "REAUTHORISATION_INITIATED",
      auditPayload: {
        previousPaymentIntentId: contract.stripePaymentIntentId,
        newPaymentIntentId: intent.id,
        restoredStatus,
        authorisedAmountMinor: intent.amountCapturableMinor,
      },
    });

    const pendingSettlements = (await repo.listSettlements(contract.id)).filter((s) =>
      ["SNAPSHOT_CREATED", "APPROVED", "PAYMENT_FAILED"].includes(s.status)
    );
    for (const s of pendingSettlements) {
      if (s.capturedAmountMinor === 0 && isCapturable) {
        await repo.updateSettlementState({
          settlementId: s.id,
          status: "CANCELLED",
          releaseAllocations: true,
          actor: { id: actor.userId, role: actor.role },
          eventType: "SUPERSEDED_EXPIRED_SETTLEMENT",
          auditPayload: {
            reason: "Superseded due to PaymentIntent reauthorisation",
            newPaymentIntentId: intent.id,
          },
        });
      }
    }

    return { contract: updated, paymentIntent: intent };
  });
}

export async function cancelContractService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway | null,
  actor: SessionActor,
  contractId: string,
  reason = "Cancelled by authorised buyer",
  v2?: V2EcosystemStore
): Promise<ContractRecord> {
  return withEntityLock(`cancel:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);

    if (["SETTLED", "RELEASED", "CANCELLED"].includes(contract.status)) {
      throw new DomainError(
        "CANNOT_CANCEL_CONTRACT",
        409,
        `Contract in state ${contract.status} cannot be cancelled.`
      );
    }

    const settlements = await repo.listSettlements(contract.id);
    if (settlements.some((s) => s.capturedAmountMinor > 0)) {
      throw new DomainError(
        "CANNOT_CANCEL_CAPTURED_CONTRACT",
        409,
        "Contract has captured funds and cannot be cancelled."
      );
    }

    if (contract.settlementMode === "METERED_BILLING") {
      const store =
        v2 ?? (await (await import("@/lib/db/v2-store")).getDefaultV2Store());
      const meta = await store.getContractV2Metadata(contract.id);
      if (meta?.stripeSubscriptionId) {
        const cfg = resolvePaymentRuntimeConfig();
        if (cfg.mode === "STRIPE_TEST_SANDBOX" && cfg.stripeSecretKey) {
          const stripe = new Stripe(cfg.stripeSecretKey);
          try {
            const sub = await stripe.subscriptions.retrieve(meta.stripeSubscriptionId);
            if (sub.status !== "canceled") {
              await stripe.subscriptions.cancel(meta.stripeSubscriptionId);
            }
          } catch {
            // Preserve cancellation path if subscription was already cancelled
          }
        }
      }
    } else if (contract.stripePaymentIntentId && gateway) {
      if (contract.paymentGateway && contract.paymentGateway !== gateway.kind) {
        throw new DomainError(
          "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
          409,
          `Cannot cancel ${contract.paymentGateway} PaymentIntent via ${gateway.kind}.`
        );
      }
      const idempotencyKey = `cancel:${contract.id}:${contract.stripePaymentIntentId}`;
      const attempt = await repo.createPaymentAttempt({
        contractId: contract.id,
        settlementId: null,
        operation: "CANCEL",
        paymentGateway: gateway.kind,
        stripePaymentIntentId: contract.stripePaymentIntentId,
        idempotencyKey,
        amountMinor: 0,
        currency: contract.currency,
        status: "PENDING",
      });

      const currentIntent = await gateway.retrieveIntent(contract.stripePaymentIntentId);
      if (
        currentIntent.status !== "canceled" &&
        currentIntent.status !== "succeeded"
      ) {
        const canceled = await gateway.cancelIntent({
          paymentIntentId: contract.stripePaymentIntentId,
          idempotencyKey,
        });
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "SUCCEEDED",
          stripePaymentIntentId: canceled.id,
          stripeStatus: canceled.status,
        });
      } else {
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "SUCCEEDED",
          stripePaymentIntentId: currentIntent.id,
          stripeStatus: currentIntent.status,
        });
      }
    }

    for (const s of settlements) {
      if (s.status !== "CANCELLED" && s.capturedAmountMinor === 0) {
        await repo.updateSettlementState({
          settlementId: s.id,
          status: "CANCELLED",
          releaseAllocations: true,
          actor: { id: actor.userId, role: actor.role },
          eventType: "SETTLEMENT_CANCELLED",
          auditPayload: { settlementId: s.id, reason },
        });
      }
    }

    return repo.updateContractAuthState({
      contractId: contract.id,
      status: "CANCELLED",
      authorisedAmountMinor: 0,
      actor: { id: actor.userId, role: actor.role },
      eventType: "CONTRACT_CANCELLED",
      auditPayload: { reason },
    });
  });
}

export async function createSettlementSnapshotService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  actor: SessionActor,
  contractId: string,
  requestedMode?: SettlementMode
): Promise<SettlementRecord> {
  return withEntityLock(`snapshot:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);

    const effectiveMode = requestedMode ?? contract.settlementMode;
    if (effectiveMode !== contract.settlementMode) {
      throw new DomainError(
        "SETTLEMENT_MODE_MISMATCH",
        409,
        `Contract settlement mode is locked to ${contract.settlementMode}; cannot settle under ${effectiveMode}.`
      );
    }
    if (contract.settlementMode !== "MANUAL_CAPTURE") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "METERED_BILLING contracts create settlements through verified meter usage reports rather than manual capture snapshots."
      );
    }

    if (!contract.stripePaymentIntentId || !contract.paymentGateway) {
      throw new DomainError(
        "AUTHORISATION_REQUIRED",
        409,
        "Contract must have an authorised PaymentIntent before creating a settlement snapshot."
      );
    }

    if (
      !["VERIFIED", "REVIEW_REQUIRED", "AUTHORISED", "SUBMITTED"].includes(contract.status)
    ) {
      throw new DomainError(
        "INVALID_STATE_FOR_SNAPSHOT",
        409,
        `Cannot create settlement snapshot in contract status ${contract.status}.`
      );
    }

    const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
    if (!integrity.valid) {
      throw new DomainError(
        "EVIDENCE_INTEGRITY_MISMATCH",
        409,
        `Cannot create settlement snapshot; evidence integrity check failed: ${integrity.mismatches.join("; ")}`
      );
    }

    const existingSettlements = await repo.listSettlements(contract.id);
    const activeOpenSettlement = existingSettlements.find((s) =>
      [
        "SNAPSHOT_CREATED",
        "APPROVED",
        "CAPTURE_PENDING",
        "SETTLED",
        "RECONCILIATION_REQUIRED",
      ].includes(s.status)
    );
    if (activeOpenSettlement) {
      throw new DomainError(
        "OPEN_SETTLEMENT_EXISTS",
        409,
        `Settlement ${activeOpenSettlement.id} already exists in state ${activeOpenSettlement.status}.`
      );
    }

    const currentReceipts = (await repo.listVerificationReceipts(contract.id, false)).filter(
      (r) => r.isCurrent
    );

    if (currentReceipts.length === 0) {
      throw new DomainError(
        "NO_VERIFICATION_RECEIPTS",
        400,
        "Run verification before creating a settlement snapshot."
      );
    }

    const activeAllocations = await repo.listActiveAllocations(contract.id);
    const allocatedIdentities = new Set(activeAllocations.map((a) => a.billableIdentity));

    const eligibleAccepted = currentReceipts.filter(
      (r) => r.verdict === "ACCEPTED" && !allocatedIdentities.has(r.billableIdentity)
    );
    const excludedUnresolvedCount = currentReceipts.filter(
      (r) => r.verdict === "REVIEW_REQUIRED"
    ).length;

    if (eligibleAccepted.length > contract.orderedQuantity) {
      throw new DomainError(
        "EXCEEDS_CONTRACTED_QUANTITY",
        409,
        `Eligible accepted receipts (${eligibleAccepted.length}) exceed contracted quantity (${contract.orderedQuantity}).`
      );
    }

    const approvedAmountMinor = eligibleAccepted.reduce(
      (sum, r) => sum + r.billableAmountMinor,
      0
    );

    if (approvedAmountMinor > contract.maximumAmountMinor) {
      throw new DomainError(
        "EXCEEDS_CONTRACT_MAXIMUM",
        409,
        `Calculated settlement (${approvedAmountMinor}) exceeds contract maximum (${contract.maximumAmountMinor}).`
      );
    }

    if (approvedAmountMinor > contract.authorisedAmountMinor) {
      throw new DomainError(
        "EXCEEDS_AUTHORISED_AMOUNT",
        409,
        `Calculated settlement (${approvedAmountMinor}) exceeds authorised amount (${contract.authorisedAmountMinor}).`
      );
    }

    const settlementId = newId("stl");
    const now = new Date().toISOString();

    const items: SettlementItemRecord[] = eligibleAccepted.map((r) => ({
      id: newId("sit"),
      settlementId,
      verificationReceiptId: r.id,
      billableIdentity: r.billableIdentity,
      billableAmountMinor: r.billableAmountMinor,
    }));

    const allocations: BillableIdentityAllocationRecord[] = eligibleAccepted.map((r) => ({
      id: newId("alc"),
      contractId: contract.id,
      billableIdentity: r.billableIdentity,
      settlementId,
      verificationReceiptId: r.id,
      settlementMode: effectiveMode,
      allocatedAmountMinor: r.billableAmountMinor,
      status: "LOCKED",
      createdAt: now,
    }));

    const receiptSnapshotHash = canonicalHash({
      contractId: contract.id,
      currency: contract.currency,
      approvedAmountMinor,
      excludedUnresolvedCount,
      items: eligibleAccepted
        .slice()
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((r) => ({
          receiptId: r.id,
          billableIdentity: r.billableIdentity,
          evidenceHash: r.evidenceHash,
          billableAmountMinor: r.billableAmountMinor,
        })),
    });

    const settlement: SettlementRecord = {
      id: settlementId,
      contractId: contract.id,
      stripePaymentIntentId: contract.stripePaymentIntentId,
      paymentGateway: contract.paymentGateway,
      settlementMode: effectiveMode,
      authorisedAmountMinor: contract.authorisedAmountMinor,
      approvedAmountMinor,
      capturedAmountMinor: 0,
      currency: contract.currency,
      receiptSnapshotHash,
      excludedUnresolvedCount,
      unresolvedAcknowledged: false,
      status: "SNAPSHOT_CREATED",
      approvedBy: null,
      approvedAt: null,
      reconciledAt: null,
      createdAt: now,
    };

    return repo.createSettlementSnapshot({
      settlement,
      items,
      allocations,
      actor: { id: actor.userId, role: actor.role },
    });
  });
}

export async function approveSettlementService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  actor: SessionActor,
  settlementId: string,
  rawInput: unknown = {}
): Promise<SettlementRecord> {
  return withEntityLock(`settlement:${settlementId}`, async () => {
    const settlement = await repo.getSettlementById(settlementId);
    if (!settlement) {
      throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found.");
    }
    const contract = await repo.getContractById(settlement.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);

    const parsed = approveSettlementSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_APPROVAL_INPUT",
        400,
        "Invalid settlement approval payload."
      );
    }
    const input = parsed.data;

    if (settlement.excludedUnresolvedCount > 0 && !input.acknowledgeUnresolved) {
      throw new DomainError(
        "UNRESOLVED_ACKNOWLEDGEMENT_REQUIRED",
        400,
        `Settlement excludes ${settlement.excludedUnresolvedCount} REVIEW_REQUIRED record(s). Confirm acknowledgeUnresolved=true before approving.`
      );
    }

    const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
    if (!integrity.valid) {
      throw new DomainError(
        "EVIDENCE_INTEGRITY_MISMATCH",
        409,
        `Evidence integrity verification failed: ${integrity.mismatches.join("; ")}`
      );
    }

    return repo.approveSettlement({
      settlementId: settlement.id,
      approvedBy: actor.userId,
      approvedAt: new Date().toISOString(),
      unresolvedAcknowledged: input.acknowledgeUnresolved,
      actor: { id: actor.userId, role: actor.role },
    });
  });
}

export async function captureSettlementService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  gateway: PaymentGateway,
  actor: SessionActor,
  settlementId: string,
  rawInput: unknown = {}
): Promise<{
  settlement: SettlementRecord;
  contract: ContractRecord;
  idempotentReplay: boolean;
  cancelledZeroValue?: boolean;
}> {
  return withEntityLock(`settlement:${settlementId}`, async () => {
    const settlement = await repo.getSettlementById(settlementId);
    if (!settlement) {
      throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found.");
    }
    const contract = await repo.getContractById(settlement.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    assertBuyerOfContract(actor, contract);
    assertGatewayMatchesSettlement(gateway, settlement);

    if (
      contract.settlementMode !== "MANUAL_CAPTURE" ||
      settlement.settlementMode !== "MANUAL_CAPTURE"
    ) {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "Manual capture is disabled on METERED_BILLING contracts/settlements."
      );
    }

    if (
      rawInput &&
      typeof rawInput === "object" &&
      ("amount_to_capture" in rawInput ||
        "amountMinor" in rawInput ||
        "amountToCaptureMinor" in rawInput)
    ) {
      const bodyObj = rawInput as Record<string, unknown>;
      const clientAmt =
        bodyObj.amount_to_capture ?? bodyObj.amountMinor ?? bodyObj.amountToCaptureMinor;
      if (typeof clientAmt === "number" && clientAmt !== settlement.approvedAmountMinor) {
        throw new DomainError(
          "OVERCAPTURE_OR_CLIENT_AMOUNT_REJECTED",
          400,
          `Client capture amount (${clientAmt}) rejected; server-frozen snapshot amount (${settlement.approvedAmountMinor}) is authoritative.`
        );
      }
    }

    const parsedOptions = captureSettlementSchema.safeParse(rawInput ?? {});
    const deferWebhook = parsedOptions.success
      ? parsedOptions.data?.deferWebhookReconciliation ?? false
      : false;

    const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
    if (!integrity.valid) {
      throw new DomainError(
        "EVIDENCE_INTEGRITY_MISMATCH",
        409,
        `Capture aborted due to evidence/snapshot integrity failure: ${integrity.mismatches.join("; ")}`
      );
    }

    const items = await repo.listSettlementItems(settlement.id);
    const serverAmountMinor = items.reduce((acc, i) => acc + i.billableAmountMinor, 0);
    if (serverAmountMinor !== settlement.approvedAmountMinor) {
      throw new DomainError(
        "SNAPSHOT_AMOUNT_MISMATCH",
        409,
        "Frozen settlement item sum does not match settlement.approvedAmountMinor."
      );
    }

    if (
      serverAmountMinor > settlement.authorisedAmountMinor ||
      serverAmountMinor > contract.maximumAmountMinor
    ) {
      throw new DomainError(
        "OVERCAPTURE_REJECTED",
        409,
        `Settlement amount (${serverAmountMinor}) exceeds authorised (${settlement.authorisedAmountMinor}) or maximum (${contract.maximumAmountMinor}) limit.`
      );
    }

    if (settlement.status === "SETTLED") {
      return {
        settlement,
        contract,
        idempotentReplay: true,
      };
    }

    const captureAttempts = (await repo.listPaymentAttempts(contract.id)).filter(
      (a) => a.settlementId === settlement.id && a.operation === "CAPTURE"
    );
    const latestCaptureAttempt = captureAttempts[0];
    if (latestCaptureAttempt) {
      if (latestCaptureAttempt.status === "SUCCEEDED") {
        return { settlement, contract, idempotentReplay: true };
      }
      if (
        latestCaptureAttempt.status === "PENDING" ||
        latestCaptureAttempt.status === "UNCERTAIN_TIMEOUT"
      ) {
        const reconciled = await reconcileSettlementInternal(
          repo,
          gateway,
          actor,
          settlement,
          contract
        );
        if (reconciled.settlement.status === "SETTLED") {
          return {
            settlement: reconciled.settlement,
            contract: reconciled.contract,
            idempotentReplay: true,
          };
        }
      }
    }

    if (settlement.status !== "APPROVED" && settlement.status !== "PAYMENT_FAILED") {
      throw new DomainError(
        "SETTLEMENT_NOT_APPROVED",
        409,
        `Settlement must be APPROVED before capture (current: ${settlement.status}).`
      );
    }

    // Zero-value settlement (AT-18 / Rule 12 / FR-41): cancel authorisation cleanly and zero authorisedAmountMinor
    if (serverAmountMinor === 0) {
      const cancelIdempotencyKey = `cancel_zero:${settlement.id}:v1`;
      const existingCancel = await repo.getPaymentAttemptByIdempotencyKey(
        cancelIdempotencyKey
      );
      if (existingCancel?.status === "SUCCEEDED") {
        return {
          settlement,
          contract,
          idempotentReplay: true,
          cancelledZeroValue: true,
        };
      }

      const attempt = await repo.createPaymentAttempt({
        contractId: contract.id,
        settlementId: settlement.id,
        operation: "CANCEL",
        paymentGateway: gateway.kind,
        stripePaymentIntentId: settlement.stripePaymentIntentId,
        idempotencyKey: cancelIdempotencyKey,
        amountMinor: 0,
        currency: settlement.currency,
        status: "PENDING",
      });

      let canceledIntent = await gateway.retrieveIntent(settlement.stripePaymentIntentId);
      if (
        canceledIntent.status !== "canceled" &&
        canceledIntent.status !== "succeeded"
      ) {
        canceledIntent = await gateway.cancelIntent({
          paymentIntentId: settlement.stripePaymentIntentId,
          idempotencyKey: cancelIdempotencyKey,
        });
      }

      await repo.updatePaymentAttempt({
        id: attempt.id,
        status: "SUCCEEDED",
        stripePaymentIntentId: canceledIntent.id,
        stripeStatus: canceledIntent.status,
      });

      const cancelledSettlement = await repo.updateSettlementState({
        settlementId: settlement.id,
        status: "CANCELLED",
        capturedAmountMinor: 0,
        releaseAllocations: true,
        contractStatus: "CANCELLED",
        contractAuthorisedAmountMinor: 0,
        actor: { id: actor.userId, role: actor.role },
        eventType: "ZERO_VALUE_AUTHORISATION_CANCELLED",
        auditPayload: {
          settlementId: settlement.id,
          paymentIntentId: settlement.stripePaymentIntentId,
          reason: "Zero eligible billable units; authorisation cancelled per Rule 12.",
        },
      });

      const updatedContract = (await repo.getContractById(contract.id))!;
      return {
        settlement: cancelledSettlement,
        contract: updatedContract,
        idempotentReplay: false,
        cancelledZeroValue: true,
      };
    }

    // Conservative USD minimum settlement policy: block positive values < 50 cents
    if (serverAmountMinor < USD_MINIMUM_SETTLEMENT_MINOR) {
      throw new DomainError(
        "SUB_MINIMUM_SETTLEMENT",
        422,
        `Verified settlement amount (${serverAmountMinor} cents / $${(
          serverAmountMinor / 100
        ).toFixed(2)}) is below the conservative USD minimum of ${USD_MINIMUM_SETTLEMENT_MINOR} cents ($0.50). Cancel the contract instead of capturing.`,
        {
          approvedAmountMinor: serverAmountMinor,
          minimumAllowedMinor: USD_MINIMUM_SETTLEMENT_MINOR,
        }
      );
    }

    const precheckIntent = await gateway.retrieveIntent(settlement.stripePaymentIntentId);
    if (precheckIntent.status === "succeeded") {
      return finalizeCaptureReconciliation(
        repo,
        latestCaptureAttempt?.id ??
          (
            await repo.createPaymentAttempt({
              contractId: contract.id,
              settlementId: settlement.id,
              operation: "RECONCILE",
              paymentGateway: gateway.kind,
              stripePaymentIntentId: precheckIntent.id,
              idempotencyKey: `precheck_reconcile:${settlement.id}:${precheckIntent.id}`,
              amountMinor: serverAmountMinor,
              currency: settlement.currency,
              status: "PENDING",
            })
          ).id,
        settlement,
        precheckIntent,
        actor,
        false
      );
    }
    if (precheckIntent.status === "canceled") {
      const updatedSettlement = await repo.updateSettlementState({
        settlementId: settlement.id,
        status: "PAYMENT_FAILED",
        contractStatus: "AUTHORISATION_EXPIRED",
        contractAuthorisedAmountMinor: 0,
        actor: { id: actor.userId, role: actor.role },
        eventType: "AUTHORISATION_EXPIRED_DETECTED",
        auditPayload: {
          settlementId: settlement.id,
          paymentIntentId: precheckIntent.id,
        },
      });
      await repo.createNotification({
        contractId: contract.id,
        recipientUserId: contract.buyerId,
        recipientRole: "BUYER",
        eventType: "AUTHORISATION_EXPIRED",
        title: "Payment authorisation expired",
        message: `Authorisation for ${contract.title} expired before capture. Reauthorise to complete settlement.`,
        destinationPath: `/contracts/${contract.id}/settlement`,
        dedupeKey: `auth_expired:${precheckIntent.id}`,
      });
      throw new DomainError(
        "AUTHORISATION_EXPIRED",
        409,
        "Payment authorisation has expired or been cancelled; please reauthorise the contract while preserving verified deliverables.",
        { settlementStatus: updatedSettlement.status }
      );
    }

    if (precheckIntent.status !== "requires_capture") {
      throw new DomainError(
        "INTENT_NOT_CAPTURABLE",
        409,
        `PaymentIntent ${precheckIntent.id} is in status '${precheckIntent.status}', expected 'requires_capture'.`
      );
    }

    if (precheckIntent.amountCapturableMinor < serverAmountMinor) {
      throw new DomainError(
        "OVERCAPTURE_REJECTED",
        409,
        `Requested capture (${serverAmountMinor}) exceeds Stripe amount_capturable (${precheckIntent.amountCapturableMinor}).`
      );
    }

    const round = captureAttempts.length + 1;
    const idempotencyKey =
      round === 1 ? `capture:${settlement.id}:v1` : `capture:${settlement.id}:v${round}`;

    const attempt = await repo.createPaymentAttempt({
      contractId: contract.id,
      settlementId: settlement.id,
      operation: "CAPTURE",
      paymentGateway: gateway.kind,
      stripePaymentIntentId: settlement.stripePaymentIntentId,
      idempotencyKey,
      amountMinor: serverAmountMinor,
      currency: settlement.currency,
      status: "PENDING",
    });

    await repo.updateSettlementState({
      settlementId: settlement.id,
      status: "CAPTURE_PENDING",
      contractStatus: "CAPTURE_PENDING",
      actor: { id: actor.userId, role: actor.role },
      eventType: "CAPTURE_REQUESTED",
      auditPayload: {
        settlementId: settlement.id,
        paymentIntentId: settlement.stripePaymentIntentId,
        amountToCaptureMinor: serverAmountMinor,
        idempotencyKey,
      },
    });

    let capturedIntent: GatewayPaymentIntent;
    try {
      capturedIntent = await gateway.captureIntent({
        paymentIntentId: settlement.stripePaymentIntentId,
        amountToCaptureMinor: serverAmountMinor,
        idempotencyKey,
      });
    } catch (err) {
      const latestCheck = await repo.getSettlementById(settlement.id);
      if (latestCheck?.status === "SETTLED") {
        return {
          settlement: latestCheck,
          contract: (await repo.getContractById(contract.id))!,
          idempotentReplay: true,
        };
      }

      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof DomainError ? err.code : "STRIPE_CAPTURE_ERROR";

      if (
        code === "NETWORK_TIMEOUT" ||
        message.toLowerCase().includes("timeout") ||
        message.toLowerCase().includes("etimedout") ||
        message.toLowerCase().includes("network")
      ) {
        await repo.updatePaymentAttempt({
          id: attempt.id,
          status: "UNCERTAIN_TIMEOUT",
          errorCode: code,
          errorMessage: message,
        });

        const retrieved = await gateway.retrieveIntent(settlement.stripePaymentIntentId);
        if (retrieved.status === "succeeded") {
          return finalizeCaptureReconciliation(
            repo,
            attempt.id,
            settlement,
            retrieved,
            actor,
            false
          );
        }

        const failedSettlement = await repo.updateSettlementState({
          settlementId: settlement.id,
          status: "PAYMENT_FAILED",
          contractStatus: "PAYMENT_FAILED",
          actor: { id: actor.userId, role: actor.role },
          eventType: "CAPTURE_UNCERTAIN_FAILED",
          auditPayload: {
            settlementId: settlement.id,
            retrievedStatus: retrieved.status,
            errorMessage: message,
          },
        });
        return {
          settlement: failedSettlement,
          contract: (await repo.getContractById(contract.id))!,
          idempotentReplay: false,
        };
      }

      await repo.updatePaymentAttempt({
        id: attempt.id,
        status: "FAILED",
        errorCode: code,
        errorMessage: message,
      });
      await repo.updateSettlementState({
        settlementId: settlement.id,
        status: "PAYMENT_FAILED",
        contractStatus:
          code === "AUTHORISATION_EXPIRED" ? "AUTHORISATION_EXPIRED" : "PAYMENT_FAILED",
        actor: { id: actor.userId, role: actor.role },
        eventType: "CAPTURE_FAILED",
        auditPayload: { settlementId: settlement.id, errorCode: code, errorMessage: message },
      });
      throw err;
    }

    return finalizeCaptureReconciliation(
      repo,
      attempt.id,
      settlement,
      capturedIntent,
      actor,
      deferWebhook
    );
  });
}

async function finalizeCaptureReconciliation(
  repo: ProofLedgerRepository,
  attemptId: string,
  settlement: SettlementRecord,
  intent: GatewayPaymentIntent,
  actor: SessionActor,
  deferWebhook: boolean
): Promise<{
  settlement: SettlementRecord;
  contract: ContractRecord;
  idempotentReplay: boolean;
}> {
  if (deferWebhook || intent.status === "processing") {
    await repo.updatePaymentAttempt({
      id: attemptId,
      status: "PENDING",
      stripePaymentIntentId: intent.id,
      stripeStatus: intent.status,
    });
    return {
      settlement: (await repo.getSettlementById(settlement.id))!,
      contract: (await repo.getContractById(settlement.contractId))!,
      idempotentReplay: false,
    };
  }

  const amountMatches = intent.amountReceivedMinor === settlement.approvedAmountMinor;
  const currencyMatches = intent.currency === settlement.currency;
  const idMatches = intent.id === settlement.stripePaymentIntentId;
  const livemodeOk = intent.livemode === false;

  if (
    intent.status === "succeeded" &&
    amountMatches &&
    currencyMatches &&
    idMatches &&
    livemodeOk
  ) {
    const now = new Date().toISOString();
    await repo.updatePaymentAttempt({
      id: attemptId,
      status: "SUCCEEDED",
      stripePaymentIntentId: intent.id,
      stripeStatus: intent.status,
    });

    const settled = await repo.updateSettlementState({
      settlementId: settlement.id,
      status: "SETTLED",
      capturedAmountMinor: intent.amountReceivedMinor,
      reconciledAt: now,
      markAllocationsSettled: true,
      contractStatus: "SETTLED",
      actor: { id: actor.userId, role: actor.role },
      eventType: "PAYMENT_CAPTURED_AND_RECONCILED",
      auditPayload: {
        settlementId: settlement.id,
        paymentIntentId: intent.id,
        capturedAmountMinor: intent.amountReceivedMinor,
        currency: intent.currency,
        gateway: intent.gateway,
      },
    });

    const updatedContract = (await repo.getContractById(settlement.contractId))!;
    for (const target of [
      { userId: updatedContract.buyerId, role: "BUYER" as const },
      { userId: updatedContract.vendorId, role: "VENDOR" as const },
    ]) {
      await repo.createNotification({
        contractId: updatedContract.id,
        recipientUserId: target.userId,
        recipientRole: target.role,
        eventType: "PAYMENT_CAPTURED",
        title: "Payment captured & reconciled",
        message: `$${(intent.amountReceivedMinor / 100).toFixed(2)} USD captured for ${updatedContract.title}.`,
        destinationPath: `/contracts/${updatedContract.id}/settlement`,
        dedupeKey: `payment_captured:${settlement.id}:${target.userId}`,
      });
    }

    return { settlement: settled, contract: updatedContract, idempotentReplay: false };
  }

  await repo.updatePaymentAttempt({
    id: attemptId,
    status: "FAILED",
    stripePaymentIntentId: intent.id,
    stripeStatus: intent.status,
    errorCode: "RECONCILIATION_MISMATCH",
    errorMessage: `Expected ${settlement.approvedAmountMinor} ${settlement.currency}, got ${intent.amountReceivedMinor} ${intent.currency} (${intent.status})`,
  });

  const mismatched = await repo.updateSettlementState({
    settlementId: settlement.id,
    status: "RECONCILIATION_REQUIRED",
    capturedAmountMinor: intent.amountReceivedMinor,
    contractStatus: "RECONCILIATION_REQUIRED",
    actor: { id: actor.userId, role: actor.role },
    eventType: "RECONCILIATION_MISMATCH",
    auditPayload: {
      settlementId: settlement.id,
      expectedAmountMinor: settlement.approvedAmountMinor,
      actualAmountMinor: intent.amountReceivedMinor,
      expectedCurrency: settlement.currency,
      actualCurrency: intent.currency,
      status: intent.status,
    },
  });

  return {
    settlement: mismatched,
    contract: (await repo.getContractById(settlement.contractId))!,
    idempotentReplay: false,
  };
}

async function reconcileSettlementInternal(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  actor: SessionActor,
  settlement: SettlementRecord,
  contract: ContractRecord
): Promise<{ settlement: SettlementRecord; contract: ContractRecord }> {
  const intent = await gateway.retrieveIntent(settlement.stripePaymentIntentId);
  const idempotencyKey = `reconcile:${settlement.id}:${Date.now()}`;
  const attempt = await repo.createPaymentAttempt({
    contractId: contract.id,
    settlementId: settlement.id,
    operation: "RECONCILE",
    paymentGateway: gateway.kind,
    stripePaymentIntentId: intent.id,
    idempotencyKey,
    amountMinor: settlement.approvedAmountMinor,
    currency: settlement.currency,
    status: "PENDING",
  });

  if (intent.status === "succeeded") {
    const res = await finalizeCaptureReconciliation(
      repo,
      attempt.id,
      settlement,
      intent,
      actor,
      false
    );
    return { settlement: res.settlement, contract: res.contract };
  }

  if (intent.status === "canceled") {
    await repo.updatePaymentAttempt({
      id: attempt.id,
      status: "FAILED",
      stripeStatus: intent.status,
    });
    const updated = await repo.updateSettlementState({
      settlementId: settlement.id,
      status: "PAYMENT_FAILED",
      contractStatus: "AUTHORISATION_EXPIRED",
      contractAuthorisedAmountMinor: 0,
      actor: { id: actor.userId, role: actor.role },
      eventType: "RECONCILED_EXPIRED_INTENT",
      auditPayload: { settlementId: settlement.id, stripeStatus: intent.status },
    });
    return { settlement: updated, contract: (await repo.getContractById(contract.id))! };
  }

  await repo.updatePaymentAttempt({
    id: attempt.id,
    status: "PENDING",
    stripeStatus: intent.status,
  });

  return { settlement, contract };
}

export async function reconcileSettlementService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  actor: SessionActor,
  settlementId: string
): Promise<{ settlement: SettlementRecord; contract: ContractRecord }> {
  return withEntityLock(`settlement:${settlementId}`, async () => {
    const settlement = await repo.getSettlementById(settlementId);
    if (!settlement) {
      throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found.");
    }
    const contract = await repo.getContractById(settlement.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot reconcile non-demo settlements."
      );
    }
    if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_RECONCILE",
        403,
        "Only Buyer or Admin can trigger reconciliation."
      );
    }
    if (actor.role === "BUYER") {
      assertBuyerOfContract(actor, contract);
    }
    assertGatewayMatchesSettlement(gateway, settlement);
    return reconcileSettlementInternal(repo, gateway, actor, settlement, contract);
  });
}

async function resolveAdminNotificationRecipient(
  contract: ContractRecord,
  v2?: V2EcosystemStore
): Promise<string> {
  if (contract.workspaceScope === "DEMO") return "usr-admin-demo";
  if (v2) {
    const realAdmin = (await v2.listAllUsersForAdmin()).find(
      (u) => u.role === "ADMIN" && u.status === "ACTIVE" && u.id !== "usr-admin-demo"
    );
    if (realAdmin) return realAdmin.id;
  }
  return contract.buyerId;
}

export async function processStripeWebhookService(
  repo: ProofLedgerRepository,
  gateway: PaymentGateway,
  rawBody: string,
  signatureHeader: string,
  v2?: V2EcosystemStore,
  stripeFirst?: StripeFirstStore
): Promise<{
  received: true;
  eventId: string;
  processingStatus: string;
  settlementId: string | null;
}> {
  if (!signatureHeader) {
    throw new DomainError(
      "MISSING_WEBHOOK_SIGNATURE",
      400,
      "Missing Stripe-Signature header."
    );
  }

  const event = gateway.verifyAndConstructWebhookEvent(rawBody, signatureHeader);
  const payloadHash = sha256Hex(rawBody);
  const now = new Date().toISOString();

  return withEntityLock(`webhook:${event.id}`, async () => {
    const existing = await repo.getStripeEventById(event.id);
    if (existing) {
      return {
        received: true,
        eventId: event.id,
        processingStatus: "IGNORED_DUPLICATE",
        settlementId: existing.settlementId,
      };
    }

    // Handle Stripe Connect Express account updates
    if (event.type === "account.updated" && event.accountId && v2) {
      const orgs = await v2.listOrganisations();
      const matchedOrg = orgs.find(
        (o) => o.stripeConnectAccountId === event.accountId
      );
      if (matchedOrg && gateway.kind === "STRIPE_SANDBOX") {
        const nextStatus: ConnectStatus =
          event.chargesEnabled && event.transfersCapabilityActive
            ? "ENABLED"
            : "PENDING";
        await v2.updateOrganisationProfile({
          organisationId: matchedOrg.id,
          connectStatus: nextStatus,
        });
        if (stripeFirst) {
          const existingSession = await stripeFirst.getConnectOnboardingByAccount(
            event.accountId
          );
          await stripeFirst.upsertConnectOnboarding({
            vendorOrgId: matchedOrg.id,
            stripeConnectAccountId: event.accountId,
            country: existingSession?.country || "US",
            accountType: existingSession?.accountType || "express",
            chargesEnabled: Boolean(event.chargesEnabled),
            payoutsEnabled: Boolean(event.transfersCapabilityActive),
            transfersCapability: event.transfersCapabilityActive ? "active" : "pending",
            requirementsCurrentlyDue: existingSession?.requirementsCurrentlyDue ?? [],
            requirementsDisabledReason: existingSession?.requirementsDisabledReason ?? null,
            lastAccountLinkUrl: existingSession?.lastAccountLinkUrl ?? null,
            accountLinkExpiresAt: existingSession?.accountLinkExpiresAt ?? null,
            lastSyncedAt: now,
          });
        }
      }
      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: null,
          settlementId: null,
          processingStatus: matchedOrg ? "PROCESSED" : "UNMATCHED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: null,
      };
    }

    // Handle Billing Invoice events (`invoice.paid`, `invoice.payment_failed`, `invoice.finalized`)
    if (
      event.type === "invoice.paid" ||
      event.type === "invoice.payment_failed" ||
      event.type === "invoice.finalized"
    ) {
      const invoiceId = event.invoiceId || event.objectId;
      const allInvoices = v2 ? await v2.listStripeInvoices() : [];
      const knownInvoice =
        invoiceId
          ? allInvoices.find((inv) => inv.stripeInvoiceId === invoiceId) ?? null
          : null;

      let matchedContractId =
        knownInvoice?.contractId ||
        (typeof event.metadata.contractId === "string"
          ? event.metadata.contractId
          : null);

      const allContracts = await repo.listAllContractsForAdmin();
      if (!matchedContractId && event.subscriptionId && v2) {
        for (const c of allContracts) {
          const meta = await v2.getContractV2Metadata(c.id);
          if (meta?.stripeSubscriptionId === event.subscriptionId) {
            matchedContractId = c.id;
            break;
          }
        }
      }

      const matchedContract = matchedContractId
        ? await repo.getContractById(matchedContractId)
        : null;

      if (!matchedContract || !v2 || !invoiceId) {
        const unmatched = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: event.paymentIntentId,
            settlementId: null,
            processingStatus: "UNMATCHED",
            payloadHash,
            errorMessage: "Invoice event could not be matched to a ProofLedger contract",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: unmatched.processingStatus,
          settlementId: null,
        };
      }

      const meta = await v2.getContractV2Metadata(matchedContract.id);
      const isSandboxContract =
        matchedContract.paymentGateway === "STRIPE_SANDBOX" ||
        Boolean(meta?.stripeSubscriptionId) ||
        matchedContract.workspaceScope === "SANDBOX";
      if (
        (matchedContract.paymentGateway && matchedContract.paymentGateway !== gateway.kind) ||
        (gateway.kind === "LOCAL_SIMULATOR" && isSandboxContract)
      ) {
        const mismatch = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: event.paymentIntentId,
            settlementId: knownInvoice?.settlementId ?? null,
            processingStatus: "RECONCILIATION_MISMATCH",
            payloadHash,
            errorMessage: "Gateway isolation mismatch on Stripe invoice event",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: mismatch.processingStatus,
          settlementId: knownInvoice?.settlementId ?? null,
        };
      }

      // Resolve covered settlements from invoice metadata or pending metered settlements
      let coveredSettlementIds: string[] = [];
      if (typeof event.metadata.settlementIds === "string") {
        try {
          const parsed = JSON.parse(event.metadata.settlementIds);
          if (Array.isArray(parsed)) {
            coveredSettlementIds = parsed.filter((x): x is string => typeof x === "string");
          }
        } catch {
          coveredSettlementIds = [];
        }
      }
      if (coveredSettlementIds.length === 0 && knownInvoice?.settlementId) {
        coveredSettlementIds = [knownInvoice.settlementId];
      }
      if (coveredSettlementIds.length === 0) {
        coveredSettlementIds = (await repo.listSettlements(matchedContract.id))
          .filter(
            (s) =>
              s.settlementMode === "METERED_BILLING" && s.status === "CAPTURE_PENDING"
          )
          .map((s) => s.id);
      }

      const primarySettlementId = coveredSettlementIds[0] ?? null;

      // Out-of-order guard: never downgrade an already PAID invoice to OPEN
      if (event.type === "invoice.payment_failed" && knownInvoice?.status === "PAID") {
        const ignored = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: event.paymentIntentId,
            settlementId: primarySettlementId,
            processingStatus: "IGNORED_DUPLICATE",
            payloadHash,
            errorMessage: "Out-of-order invoice.payment_failed ignored because invoice is already PAID",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: ignored.processingStatus,
          settlementId: primarySettlementId,
        };
      }

      // Amount & currency verification on invoice.paid before marking settlements SETTLED
      const coveredSettlements = (
        await Promise.all(coveredSettlementIds.map((id) => repo.getSettlementById(id)))
      ).filter(Boolean) as SettlementRecord[];

      const expectedTotalMinor = coveredSettlements.reduce(
        (s, row) => s + row.approvedAmountMinor,
        0
      );
      const actualPaidMinor = event.amountPaidMinor ?? knownInvoice?.amountPaidMinor ?? 0;

      if (
        event.type === "invoice.paid" &&
        coveredSettlements.length > 0 &&
        (actualPaidMinor !== expectedTotalMinor ||
          (event.currency && event.currency !== matchedContract.currency))
      ) {
        const mismatch = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: event.paymentIntentId,
            settlementId: primarySettlementId,
            processingStatus: "RECONCILIATION_MISMATCH",
            payloadHash,
            errorMessage: `Invoice paid (${actualPaidMinor} ${event.currency}) mismatches covered settlements (${expectedTotalMinor} ${matchedContract.currency})`,
            receivedAt: now,
            processedAt: now,
          },
          contractUpdate: {
            contractId: matchedContract.id,
            status: "RECONCILIATION_REQUIRED",
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: mismatch.processingStatus,
          settlementId: primarySettlementId,
        };
      }

      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: event.paymentIntentId,
          settlementId: primarySettlementId,
          processingStatus: "PROCESSED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
        contractUpdate:
          event.type === "invoice.paid" &&
          matchedContract.settlementMode === "METERED_BILLING" &&
          matchedContract.status !== "RELEASED"
            ? { contractId: matchedContract.id, status: "SETTLED" }
            : undefined,
        auditEvent: {
          contractId: matchedContract.id,
          actorId: "system",
          actorRole: "SYSTEM",
          eventType:
            event.type === "invoice.paid"
              ? "WEBHOOK_INVOICE_PAID"
              : event.type === "invoice.finalized"
                ? "WEBHOOK_INVOICE_FINALIZED"
                : "WEBHOOK_INVOICE_PAYMENT_FAILED",
          payload: {
            stripeEventId: event.id,
            stripeInvoiceId: invoiceId,
            amountDueMinor: event.amountDueMinor ?? knownInvoice?.amountDueMinor ?? 0,
            amountPaidMinor: actualPaidMinor,
            coveredSettlementIds,
          },
        },
        notifications:
          event.type === "invoice.finalized"
            ? []
            : [
                {
                  contractId: matchedContract.id,
                  recipientUserId: matchedContract.buyerId,
                  recipientRole: "BUYER",
                  eventType:
                    event.type === "invoice.paid" ? "INVOICE_PAID" : "PAYMENT_FAILED",
                  title:
                    event.type === "invoice.paid"
                      ? "Usage invoice paid"
                      : "Usage invoice payment failed",
                  message:
                    event.type === "invoice.paid"
                      ? `Stripe confirmed payment for invoice ${invoiceId} on ${matchedContract.title}.`
                      : `Payment failed on invoice ${invoiceId} for ${matchedContract.title}.`,
                  destinationPath: `/contracts/${matchedContract.id}/settlement`,
                  dedupeKey: `invoice_evt:${event.id}`,
                },
              ],
      });

      if (recorded.processingStatus === "PROCESSED") {
        const nextStatus = event.type === "invoice.paid" ? "PAID" : "OPEN";
        await v2.upsertStripeInvoice({
          contractId: matchedContract.id,
          settlementId: primarySettlementId,
          stripeInvoiceId: invoiceId,
          stripeCustomerId:
            knownInvoice?.stripeCustomerId ||
            event.customerId ||
            meta?.stripeCustomerId ||
            "cus_unknown",
          amountDueMinor:
            event.amountDueMinor ?? knownInvoice?.amountDueMinor ?? expectedTotalMinor,
          amountPaidMinor: actualPaidMinor,
          currency: event.currency || knownInvoice?.currency || matchedContract.currency,
          status: knownInvoice?.status === "PAID" ? "PAID" : nextStatus,
          hostedInvoiceUrl:
            event.hostedInvoiceUrl ?? knownInvoice?.hostedInvoiceUrl ?? null,
          invoicePdfUrl: event.invoicePdfUrl ?? knownInvoice?.invoicePdfUrl ?? null,
          periodStart: knownInvoice?.periodStart ?? null,
          periodEnd: knownInvoice?.periodEnd ?? null,
        });

        if (event.type === "invoice.paid") {
          for (const st of coveredSettlements) {
            if (st.status !== "SETTLED") {
              await repo.updateSettlementState({
                settlementId: st.id,
                status: "SETTLED",
                capturedAmountMinor: st.approvedAmountMinor,
                reconciledAt: now,
                markAllocationsSettled: true,
                contractStatus:
                  matchedContract.status === "RELEASED" ? "RELEASED" : "SETTLED",
                actor: { id: "system", role: "SYSTEM" },
                eventType: "METERED_SETTLEMENT_RECONCILED",
                auditPayload: {
                  settlementId: st.id,
                  stripeInvoiceId: invoiceId,
                  capturedAmountMinor: st.approvedAmountMinor,
                },
              });
            }
          }
        }
      }

      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: primarySettlementId,
      };
    }

    if (
      stripeFirst &&
      (event.type === "charge.dispute.created" ||
        event.type === "charge.dispute.updated" ||
        event.type === "charge.dispute.closed")
    ) {
      let disputeObj: Record<string, unknown> = {};
      try {
        const parsedRaw = JSON.parse(rawBody) as { data?: { object?: Record<string, unknown> } };
        disputeObj = parsedRaw?.data?.object ?? {};
      } catch {
        disputeObj = {};
      }
      const disputeId = typeof disputeObj.id === "string" ? disputeObj.id : event.objectId || event.id;
      const chargeId = typeof disputeObj.charge === "string" ? disputeObj.charge : event.chargeId;
      const dPiId =
        typeof disputeObj.payment_intent === "string"
          ? disputeObj.payment_intent
          : event.paymentIntentId;
      const allContracts = await repo.listAllContractsForAdmin();
      const matchedContract = dPiId
        ? allContracts.find((c) => c.stripePaymentIntentId === dPiId) ?? null
        : null;
      const matchedPlan = dPiId
        ? await stripeFirst.getSettlementPlanByPaymentIntent(dPiId)
        : null;
      const existingDispute = await stripeFirst.getPaymentDisputeByStripeId(disputeId);

      await stripeFirst.upsertPaymentDispute({
        stripeDisputeId: disputeId,
        stripeChargeId: chargeId ?? existingDispute?.stripeChargeId ?? null,
        stripePaymentIntentId: dPiId ?? existingDispute?.stripePaymentIntentId ?? null,
        contractId: matchedContract?.id ?? existingDispute?.contractId ?? null,
        planId: matchedPlan?.id ?? existingDispute?.planId ?? null,
        amountMinor:
          typeof disputeObj.amount === "number"
            ? disputeObj.amount
            : existingDispute?.amountMinor ?? 0,
        currency:
          typeof disputeObj.currency === "string"
            ? disputeObj.currency
            : existingDispute?.currency ?? "usd",
        reason:
          typeof disputeObj.reason === "string"
            ? disputeObj.reason
            : existingDispute?.reason ?? "general",
        status:
          typeof disputeObj.status === "string"
            ? disputeObj.status
            : event.status || "needs_response",
        evidenceDueBy: existingDispute?.evidenceDueBy ?? null,
        hasEvidence: existingDispute?.hasEvidence ?? false,
        pastDue: existingDispute?.pastDue ?? false,
        evidencePacketJson: existingDispute?.evidencePacketJson ?? {},
        evidencePacketHash: existingDispute?.evidencePacketHash ?? null,
        submittedBy: existingDispute?.submittedBy ?? null,
        submittedAt: existingDispute?.submittedAt ?? null,
      });

      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: dPiId ?? null,
          settlementId: matchedPlan?.id ?? null,
          processingStatus: matchedContract || matchedPlan ? "PROCESSED" : "UNMATCHED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: matchedPlan?.id ?? null,
      };
    }

    const piId = event.paymentIntentId;
    const settlement = piId ? await repo.getSettlementByPaymentIntentId(piId) : null;

    if (settlement && settlement.paymentGateway !== gateway.kind) {
      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: settlement.id,
          processingStatus: "RECONCILIATION_MISMATCH",
          payloadHash,
          errorMessage: `Gateway mismatch: event verified by ${gateway.kind} cannot alter ${settlement.paymentGateway} settlement`,
          receivedAt: now,
          processedAt: now,
        },
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: settlement.id,
      };
    }

    if (!settlement) {
      const contracts = await repo.listAllContractsForAdmin();
      const matchedContract = piId
        ? contracts.find((c) => c.stripePaymentIntentId === piId)
        : null;

      if (
        matchedContract &&
        ((matchedContract.paymentGateway && matchedContract.paymentGateway !== gateway.kind) ||
          (gateway.kind === "LOCAL_SIMULATOR" && matchedContract.workspaceScope === "SANDBOX"))
      ) {
        const recorded = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: null,
            processingStatus: "RECONCILIATION_MISMATCH",
            payloadHash,
            errorMessage: "Gateway isolation mismatch on contract PaymentIntent",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: recorded.processingStatus,
          settlementId: null,
        };
      }

      if (
        matchedContract &&
        event.type === "payment_intent.amount_capturable_updated" &&
        event.amountCapturableMinor !== null &&
        event.amountCapturableMinor >= matchedContract.maximumAmountMinor &&
        event.currency === matchedContract.currency
      ) {
        const recorded = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: null,
            processingStatus: "PROCESSED",
            payloadHash,
            errorMessage: null,
            receivedAt: now,
            processedAt: now,
          },
          contractUpdate: {
            contractId: matchedContract.id,
            status:
              matchedContract.status === "AWAITING_AUTHORISATION" ||
              matchedContract.status === "PAYMENT_FAILED"
                ? "AUTHORISED"
                : matchedContract.status,
            authorisedAmountMinor: event.amountCapturableMinor,
          },
          auditEvent: {
            contractId: matchedContract.id,
            actorId: "system",
            actorRole: "SYSTEM",
            eventType: "WEBHOOK_AUTHORISATION_UPDATED",
            payload: {
              stripeEventId: event.id,
              paymentIntentId: piId,
              amountCapturableMinor: event.amountCapturableMinor,
            },
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: recorded.processingStatus,
          settlementId: null,
        };
      }

      if (matchedContract && event.type === "payment_intent.canceled") {
        const recorded = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: null,
            processingStatus: "PROCESSED",
            payloadHash,
            errorMessage: null,
            receivedAt: now,
            processedAt: now,
          },
          contractUpdate: {
            contractId: matchedContract.id,
            status:
              matchedContract.status === "CANCELLED"
                ? "CANCELLED"
                : "AUTHORISATION_EXPIRED",
            authorisedAmountMinor: 0,
          },
          auditEvent: {
            contractId: matchedContract.id,
            actorId: "system",
            actorRole: "SYSTEM",
            eventType: "WEBHOOK_PAYMENT_INTENT_CANCELED",
            payload: { stripeEventId: event.id, paymentIntentId: piId },
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: recorded.processingStatus,
          settlementId: null,
        };
      }

      if (stripeFirst && piId) {
        const matchedPlan = await stripeFirst.getSettlementPlanByPaymentIntent(piId);
        if (matchedPlan) {
          if (matchedPlan.paymentGateway !== gateway.kind) {
            const mismatch = await repo.recordStripeEventTransactionally({
              event: {
                stripeEventId: event.id,
                eventType: event.type,
                livemode: event.livemode,
                paymentIntentId: piId,
                settlementId: null,
                processingStatus: "RECONCILIATION_MISMATCH",
                payloadHash,
                errorMessage: "Gateway isolation mismatch on SettlementPlan PaymentIntent",
                receivedAt: now,
                processedAt: now,
              },
            });
            return {
              received: true,
              eventId: event.id,
              processingStatus: mismatch.processingStatus,
              settlementId: null,
            };
          }

          if (event.type === "payment_intent.succeeded" && event.chargeId) {
            await stripeFirst.updateSettlementPlanState({
              planId: matchedPlan.id,
              status:
                matchedPlan.status === "APPROVED" || matchedPlan.status === "CAPTURE_PENDING"
                  ? "CAPTURED_DISTRIBUTING"
                  : matchedPlan.status,
              stripeChargeId: event.chargeId,
            });
          } else if (event.type === "payment_intent.canceled") {
            await stripeFirst.updateSettlementPlanState({
              planId: matchedPlan.id,
              status: "CANCELLED",
            });
          }

          const recorded = await repo.recordStripeEventTransactionally({
            event: {
              stripeEventId: event.id,
              eventType: event.type,
              livemode: event.livemode,
              paymentIntentId: piId,
              settlementId: null,
              processingStatus: "PROCESSED",
              payloadHash,
              errorMessage: null,
              receivedAt: now,
              processedAt: now,
            },
          });
          return {
            received: true,
            eventId: event.id,
            processingStatus: recorded.processingStatus,
            settlementId: matchedPlan.id,
          };
        }
      }

      const unmatched = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: null,
          processingStatus: "UNMATCHED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: unmatched.processingStatus,
        settlementId: null,
      };
    }

    const contract = await repo.getContractById(settlement.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found for settlement.");
    }

    if (event.type === "payment_intent.succeeded") {
      const amountMatches = event.amountReceivedMinor === settlement.approvedAmountMinor;
      const currencyMatches = event.currency === settlement.currency;
      const intentMatches = event.paymentIntentId === settlement.stripePaymentIntentId;

      if (!amountMatches || !currencyMatches || !intentMatches) {
        const mismatchMsg = `Reconciliation mismatch: expected ${settlement.approvedAmountMinor} ${settlement.currency}, webhook reported ${event.amountReceivedMinor} ${event.currency}`;
        const adminRecipient = await resolveAdminNotificationRecipient(contract, v2);
        const recorded = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: settlement.id,
            processingStatus: "RECONCILIATION_MISMATCH",
            payloadHash,
            errorMessage: mismatchMsg,
            receivedAt: now,
            processedAt: now,
          },
          settlementUpdate: {
            settlementId: settlement.id,
            status: "RECONCILIATION_REQUIRED",
            capturedAmountMinor:
              event.amountReceivedMinor ?? settlement.capturedAmountMinor,
          },
          contractUpdate: {
            contractId: contract.id,
            status: "RECONCILIATION_REQUIRED",
          },
          auditEvent: {
            contractId: contract.id,
            actorId: "system",
            actorRole: "SYSTEM",
            eventType: "WEBHOOK_RECONCILIATION_MISMATCH",
            payload: {
              stripeEventId: event.id,
              settlementId: settlement.id,
              expectedAmountMinor: settlement.approvedAmountMinor,
              receivedAmountMinor: event.amountReceivedMinor,
              expectedCurrency: settlement.currency,
              receivedCurrency: event.currency,
            },
          },
          notifications: [
            {
              contractId: contract.id,
              recipientUserId: adminRecipient,
              recipientRole:
                adminRecipient === contract.buyerId ? "BUYER" : "ADMIN",
              eventType: "RECONCILIATION_MISMATCH",
              title: "Reconciliation mismatch detected",
              message: mismatchMsg,
              destinationPath: `/admin`,
              dedupeKey: `reconciliation_mismatch:${event.id}`,
            },
          ],
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: recorded.processingStatus,
          settlementId: settlement.id,
        };
      }

      const nextContractStatus =
        contract.status === "RELEASED" ? "RELEASED" : "SETTLED";

      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: settlement.id,
          processingStatus: "PROCESSED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
        settlementUpdate: {
          settlementId: settlement.id,
          status: "SETTLED",
          capturedAmountMinor:
            event.amountReceivedMinor ?? settlement.approvedAmountMinor,
          reconciledAt: settlement.reconciledAt ?? now,
          markAllocationsSettled: true,
        },
        contractUpdate: {
          contractId: contract.id,
          status: nextContractStatus,
        },
        auditEvent: {
          contractId: contract.id,
          actorId: "system",
          actorRole: "SYSTEM",
          eventType: "WEBHOOK_PAYMENT_SUCCEEDED_RECONCILED",
          payload: {
            stripeEventId: event.id,
            settlementId: settlement.id,
            amountReceivedMinor: event.amountReceivedMinor,
            currency: event.currency,
          },
        },
        notifications: [
          {
            contractId: contract.id,
            recipientUserId: contract.buyerId,
            recipientRole: "BUYER",
            eventType: "PAYMENT_CAPTURED",
            title: "Stripe settlement confirmed",
            message: `Webhook verified capture of $${((event.amountReceivedMinor ?? 0) / 100).toFixed(2)} USD for ${contract.title}.`,
            destinationPath: `/contracts/${contract.id}/settlement`,
            dedupeKey: `webhook_settled:${settlement.id}:${contract.buyerId}`,
          },
        ],
      });

      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: settlement.id,
      };
    }

    if (event.type === "payment_intent.payment_failed") {
      if (settlement.status === "SETTLED") {
        const ignored = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: settlement.id,
            processingStatus: "IGNORED_DUPLICATE",
            payloadHash,
            errorMessage: "Out-of-order payment_failed ignored because settlement is already SETTLED",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: ignored.processingStatus,
          settlementId: settlement.id,
        };
      }

      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: settlement.id,
          processingStatus: "PROCESSED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
        settlementUpdate: {
          settlementId: settlement.id,
          status: "PAYMENT_FAILED",
        },
        contractUpdate: {
          contractId: contract.id,
          status: "PAYMENT_FAILED",
        },
        auditEvent: {
          contractId: contract.id,
          actorId: "system",
          actorRole: "SYSTEM",
          eventType: "WEBHOOK_PAYMENT_FAILED",
          payload: { stripeEventId: event.id, settlementId: settlement.id },
        },
        notifications: [
          {
            contractId: contract.id,
            recipientUserId: contract.buyerId,
            recipientRole: "BUYER",
            eventType: "PAYMENT_FAILED",
            title: "Payment capture failed",
            message: `Action required on ${contract.title}: payment failed.`,
            destinationPath: `/contracts/${contract.id}/settlement`,
            dedupeKey: `payment_failed:${event.id}`,
          },
        ],
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: settlement.id,
      };
    }

    if (event.type === "payment_intent.canceled") {
      // Protect settled settlements AND ignore stale cancel webhooks for superseded PIs
      const isSupersededOldPi =
        Boolean(contract.stripePaymentIntentId) && contract.stripePaymentIntentId !== piId;
      if (settlement.status === "SETTLED" || isSupersededOldPi) {
        const ignored = await repo.recordStripeEventTransactionally({
          event: {
            stripeEventId: event.id,
            eventType: event.type,
            livemode: event.livemode,
            paymentIntentId: piId,
            settlementId: settlement.id,
            processingStatus: "IGNORED_DUPLICATE",
            payloadHash,
            errorMessage: isSupersededOldPi
              ? "Delayed cancel webhook ignored for superseded PaymentIntent"
              : "Out-of-order canceled event ignored because settlement is already SETTLED",
            receivedAt: now,
            processedAt: now,
          },
        });
        return {
          received: true,
          eventId: event.id,
          processingStatus: ignored.processingStatus,
          settlementId: settlement.id,
        };
      }

      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: settlement.id,
          processingStatus: "PROCESSED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
        settlementUpdate: {
          settlementId: settlement.id,
          status: "CANCELLED",
          releaseAllocations: true,
        },
        contractUpdate: {
          contractId: contract.id,
          status:
            settlement.approvedAmountMinor === 0 ? "CANCELLED" : "AUTHORISATION_EXPIRED",
          authorisedAmountMinor: 0,
        },
        auditEvent: {
          contractId: contract.id,
          actorId: "system",
          actorRole: "SYSTEM",
          eventType: "WEBHOOK_PAYMENT_CANCELED",
          payload: { stripeEventId: event.id, settlementId: settlement.id },
        },
      });
      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: settlement.id,
      };
    }

    if (event.type === "charge.refunded") {
      const refundedMinor = Math.min(
        event.amountRefundedMinor ?? 0,
        settlement.capturedAmountMinor
      );
      const recorded = await repo.recordStripeEventTransactionally({
        event: {
          stripeEventId: event.id,
          eventType: event.type,
          livemode: event.livemode,
          paymentIntentId: piId,
          settlementId: settlement.id,
          processingStatus: "PROCESSED",
          payloadHash,
          errorMessage: null,
          receivedAt: now,
          processedAt: now,
        },
        auditEvent: {
          contractId: contract.id,
          actorId: "system",
          actorRole: "SYSTEM",
          eventType: "WEBHOOK_CHARGE_REFUNDED",
          payload: {
            stripeEventId: event.id,
            chargeId: event.chargeId || event.objectId,
            amountRefundedMinor: refundedMinor,
            settlementId: settlement.id,
          },
        },
        notifications: [
          {
            contractId: contract.id,
            recipientUserId: contract.buyerId,
            recipientRole: "BUYER",
            eventType: "REFUND_RECONCILED",
            title: "Refund reconciled from Stripe",
            message: `Refunded total $${(refundedMinor / 100).toFixed(2)} USD verified on ${contract.title}.`,
            destinationPath: `/contracts/${contract.id}/settlement`,
            dedupeKey: `charge_refunded:${event.id}`,
          },
        ],
      });

      if (recorded.processingStatus === "PROCESSED" && v2 && refundedMinor > 0) {
        const existingRefunds = (await v2.listRefundsAndAdjustments(contract.id)).filter(
          (r) => r.settlementId === settlement.id && r.kind === "REFUND"
        );
        const recordedTotal = existingRefunds
          .filter((r) => r.status === "SUCCEEDED")
          .reduce((acc, r) => acc + r.amountMinor, 0);
        if (refundedMinor > recordedTotal) {
          const deltaMinor = Math.min(
            refundedMinor - recordedTotal,
            Math.max(0, settlement.capturedAmountMinor - recordedTotal)
          );
          if (deltaMinor > 0) {
            await v2.createRefundOrAdjustment({
              contractId: contract.id,
              settlementId: settlement.id,
              kind: "REFUND",
              amountMinor: deltaMinor,
              currency: event.currency || settlement.currency,
              reason: `Webhook-reconciled charge refund (${event.chargeId || event.objectId || event.id})`,
              stripeRefundId: `wh_evt_${event.id}`,
              stripePaymentIntentId: settlement.stripePaymentIntentId,
              status: "SUCCEEDED",
              createdBy: contract.buyerId,
            });
          }
        }
      }

      return {
        received: true,
        eventId: event.id,
        processingStatus: recorded.processingStatus,
        settlementId: settlement.id,
      };
    }

    const recorded = await repo.recordStripeEventTransactionally({
      event: {
        stripeEventId: event.id,
        eventType: event.type,
        livemode: event.livemode,
        paymentIntentId: piId,
        settlementId: settlement.id,
        processingStatus: "PROCESSED",
        payloadHash,
        errorMessage: null,
        receivedAt: now,
        processedAt: now,
      },
    });
    return {
      received: true,
      eventId: event.id,
      processingStatus: recorded.processingStatus,
      settlementId: settlement.id,
    };
  });
}
