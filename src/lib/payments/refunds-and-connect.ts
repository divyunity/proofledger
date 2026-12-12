import Stripe from "stripe";
import { z } from "zod";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { ensureContractV2Metadata } from "@/lib/domain/negotiation";
import { withEntityLock } from "@/lib/payments/locks";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type { ConnectStatus } from "@/lib/types/v2";

export const refundInputSchema = z.object({
  settlementId: z.string().trim().min(1),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});

export const adjustmentInputSchema = z.object({
  settlementId: z.string().trim().min(1),
  kind: z.enum(["CREDIT_ADJUSTMENT", "DEBIT_ADJUSTMENT"]),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(5).max(500),
});

export async function issueSettlementRefundService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  rawInput: unknown
) {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_REFUND",
      403,
      "Only Buyer or Admin may initiate a refund."
    );
  }

  const parsed = refundInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_REFUND_INPUT",
      400,
      "Valid settlementId, amountMinor, and reason required."
    );
  }
  const input = parsed.data;

  // Enforce fail-closed payment runtime configuration BEFORE touching any refund path
  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      cfg.configurationError || "Payment gateway configuration error blocks refunds."
    );
  }

  return withEntityLock(`refund:${input.settlementId}`, async () => {
    const settlement = await repo.getSettlementById(input.settlementId);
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
        "Demo users cannot refund non-demo contracts."
      );
    }
    if (
      actor.role === "BUYER" &&
      contract.buyerId !== actor.userId &&
      contract.buyerOrgId !== actor.organisationId
    ) {
      throw new DomainError(
        "FORBIDDEN_CONTRACT_ACCESS",
        403,
        "Buyer does not own contract."
      );
    }
    if (settlement.status !== "SETTLED" || settlement.capturedAmountMinor <= 0) {
      throw new DomainError(
        "SETTLEMENT_NOT_REFUNDABLE",
        409,
        "Refunds can only be issued against settled captured payments."
      );
    }
    if (
      settlement.paymentGateway === "STRIPE_SANDBOX" &&
      cfg.mode !== "STRIPE_TEST_SANDBOX"
    ) {
      throw new DomainError(
        "PAYMENT_GATEWAY_ISOLATION_VIOLATION",
        409,
        "Cannot process STRIPE_SANDBOX refund while simulator runtime is active."
      );
    }

    const existingRefunds = (await v2.listRefundsAndAdjustments(contract.id)).filter(
      (r) => r.settlementId === settlement.id && r.kind === "REFUND"
    );
    const priorSucceededRefunds = existingRefunds
      .filter((r) => r.status === "SUCCEEDED")
      .reduce((s, r) => s + r.amountMinor, 0);

    const remainingRefundable = settlement.capturedAmountMinor - priorSucceededRefunds;
    if (input.amountMinor > remainingRefundable) {
      throw new DomainError(
        "REFUND_EXCEEDS_CAPTURED",
        409,
        `Requested refund (${input.amountMinor}) exceeds remaining refundable balance (${remainingRefundable}).`
      );
    }

    let stripeRefundId: string | null = null;
    let resolvedPiId = settlement.stripePaymentIntentId;
    let status: "SUCCEEDED" | "FAILED" = "SUCCEEDED";

    if (settlement.paymentGateway === "STRIPE_SANDBOX") {
      if (!cfg.stripeSecretKey) {
        throw new DomainError(
          "STRIPE_SANDBOX_REQUIRED",
          500,
          "Cannot issue real Stripe refund without active STRIPE_TEST_SANDBOX keys."
        );
      }
      const stripe = new Stripe(cfg.stripeSecretKey);

      // For METERED_BILLING settlements, resolve underlying payment_intent / charge from paid invoice
      let refundTarget: { payment_intent?: string; charge?: string } = {};
      if (settlement.stripePaymentIntentId.startsWith("pi_")) {
        refundTarget = { payment_intent: settlement.stripePaymentIntentId };
      } else {
        const invoices = await v2.listStripeInvoices(contract.id);
        const matchingInv =
          invoices.find((i) => i.settlementId === settlement.id && i.status === "PAID") ??
          invoices.find((i) => i.status === "PAID");
        if (!matchingInv) {
          throw new DomainError(
            "INVOICE_PAYMENT_TARGET_MISSING",
            409,
            "No paid Stripe invoice found for metered settlement refund."
          );
        }
        const stripeInv = await stripe.invoices.retrieve(matchingInv.stripeInvoiceId, {
          expand: ["payments.data.payment.payment_intent", "payments.data.payment.charge"],
        });
        const invPayments = (stripeInv as unknown as {
          payments?: {
            data?: Array<{
              payment?: {
                payment_intent?: string | { id?: string };
                charge?: string | { id?: string };
              };
            }>;
          };
        }).payments?.data;
        const firstPay = invPayments?.[0]?.payment;
        const piVal =
          typeof firstPay?.payment_intent === "string"
            ? firstPay.payment_intent
            : firstPay?.payment_intent?.id;
        const chVal =
          typeof firstPay?.charge === "string" ? firstPay.charge : firstPay?.charge?.id;
        if (piVal) {
          resolvedPiId = piVal;
          refundTarget = { payment_intent: piVal };
        } else if (chVal) {
          refundTarget = { charge: chVal };
        } else {
          throw new DomainError(
            "STRIPE_REFUND_TARGET_MISSING",
            409,
            "Paid metered invoice does not have an associated PaymentIntent or Charge in Stripe."
          );
        }
      }

      try {
        const refund = await stripe.refunds.create(
          {
            ...refundTarget,
            amount: input.amountMinor,
            reason: "requested_by_customer",
            metadata: {
              contractId: contract.id,
              settlementId: settlement.id,
              proofledgerReason: input.reason.slice(0, 200),
            },
          },
          {
            idempotencyKey: `refund:${settlement.id}:attempt:${existingRefunds.length + 1}:${input.amountMinor}`,
          }
        );
        stripeRefundId = refund.id;
        status =
          refund.status === "failed" || refund.status === "canceled" ? "FAILED" : "SUCCEEDED";
      } catch (err) {
        const failedRec = await v2.createRefundOrAdjustment({
          contractId: contract.id,
          settlementId: settlement.id,
          kind: "REFUND",
          amountMinor: input.amountMinor,
          currency: settlement.currency,
          reason: input.reason,
          stripeRefundId: null,
          stripePaymentIntentId: resolvedPiId,
          status: "FAILED",
          createdBy: actor.userId,
        });
        await repo.appendAuditEvent({
          contractId: contract.id,
          actorId: actor.userId,
          actorRole: actor.role,
          eventType: "SETTLEMENT_REFUND_FAILED",
          payload: {
            refundId: failedRec.id,
            amountMinor: input.amountMinor,
            error: err instanceof Error ? err.message : "Stripe refund failed",
          },
        });
        throw err;
      }
    } else {
      stripeRefundId = `re_sim_${settlement.id.slice(-8)}_${existingRefunds.length + 1}_${Date.now()}`;
    }

    const rec = await v2.createRefundOrAdjustment({
      contractId: contract.id,
      settlementId: settlement.id,
      kind: "REFUND",
      amountMinor: input.amountMinor,
      currency: settlement.currency,
      reason: input.reason,
      stripeRefundId,
      stripePaymentIntentId: resolvedPiId,
      status,
      createdBy: actor.userId,
    });

    await repo.appendAuditEvent({
      contractId: contract.id,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "SETTLEMENT_REFUND_ISSUED",
      payload: {
        refundId: rec.id,
        stripeRefundId,
        amountMinor: input.amountMinor,
        reason: input.reason,
        status,
      },
    });

    return rec;
  });
}

export async function createFinancialAdjustmentService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  rawInput: unknown
) {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_ADJUSTMENT",
      403,
      "Only Buyer or Admin may record financial adjustments."
    );
  }
  const parsed = adjustmentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_ADJUSTMENT", 400, "Invalid adjustment payload.");
  }
  const settlement = await repo.getSettlementById(parsed.data.settlementId);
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
      "Demo users cannot create adjustments on non-demo contracts."
    );
  }
  if (
    actor.role === "BUYER" &&
    contract.buyerId !== actor.userId &&
    contract.buyerOrgId !== actor.organisationId
  ) {
    throw new DomainError(
      "FORBIDDEN_CONTRACT_ACCESS",
      403,
      "Buyer organisation does not own this contract."
    );
  }
  if (settlement.status !== "SETTLED") {
    throw new DomainError(
      "SETTLEMENT_NOT_SETTLED",
      409,
      "Financial adjustments can only be recorded against SETTLED settlements."
    );
  }

  const rec = await v2.createRefundOrAdjustment({
    contractId: settlement.contractId,
    settlementId: settlement.id,
    kind: parsed.data.kind,
    amountMinor: parsed.data.amountMinor,
    currency: settlement.currency,
    reason: parsed.data.reason,
    stripeRefundId: null,
    stripePaymentIntentId: settlement.stripePaymentIntentId,
    status: "SUCCEEDED",
    createdBy: actor.userId,
  });

  await repo.appendAuditEvent({
    contractId: settlement.contractId,
    actorId: actor.userId,
    actorRole: actor.role,
    eventType: `FINANCIAL_${parsed.data.kind}`,
    payload: {
      adjustmentId: rec.id,
      settlementId: settlement.id,
      amountMinor: rec.amountMinor,
      reason: rec.reason,
    },
  });

  return rec;
}

export async function refreshVendorConnectStatusService(
  v2: V2EcosystemStore,
  actor: SessionActor,
  vendorOrgId: string
): Promise<{ connectStatus: ConnectStatus; accountId: string | null }> {
  if (actor.role !== "VENDOR" && actor.role !== "ADMIN") {
    throw new DomainError("FORBIDDEN_CONNECT", 403, "Unauthorized Connect status refresh.");
  }
  if (actor.role === "VENDOR" && actor.organisationId !== vendorOrgId) {
    throw new DomainError("FORBIDDEN_ORG", 403, "Vendor can only refresh own organisation.");
  }
  const org = await v2.getOrganisationProfile(vendorOrgId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
  }
  if (!org.stripeConnectAccountId) {
    return { connectStatus: org.connectStatus, accountId: null };
  }

  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode !== "STRIPE_TEST_SANDBOX" || !cfg.stripeSecretKey) {
    return { connectStatus: org.connectStatus, accountId: org.stripeConnectAccountId };
  }

  const stripe = new Stripe(cfg.stripeSecretKey);
  try {
    const acct = await stripe.accounts.retrieve(org.stripeConnectAccountId);
    const transfersActive = acct.capabilities?.transfers === "active";
    const newStatus: ConnectStatus =
      acct.charges_enabled && transfersActive
        ? "ENABLED"
        : acct.requirements?.disabled_reason
          ? "RESTRICTED"
          : "PENDING";
    if (newStatus !== org.connectStatus) {
      await v2.updateOrganisationProfile({
        organisationId: org.id,
        connectStatus: newStatus,
      });
    }
    return { connectStatus: newStatus, accountId: acct.id };
  } catch {
    return { connectStatus: org.connectStatus, accountId: org.stripeConnectAccountId };
  }
}

export async function probeAndOnboardVendorConnectService(
  v2: V2EcosystemStore,
  actor: SessionActor,
  vendorOrgId: string
): Promise<{
  eligible: boolean;
  connectStatus: string;
  accountId: string | null;
  onboardingUrl: string | null;
  message: string;
}> {
  if (actor.role !== "VENDOR" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_CONNECT",
      403,
      "Only Vendor or Admin may initiate Connect onboarding."
    );
  }
  if (actor.role === "VENDOR" && actor.organisationId !== vendorOrgId) {
    throw new DomainError(
      "FORBIDDEN_ORG",
      403,
      "Vendor can only onboard their own organisation."
    );
  }

  const org = await v2.getOrganisationProfile(vendorOrgId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
  }

  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      cfg.configurationError || "Stripe Connect configuration error."
    );
  }
  if (cfg.mode !== "STRIPE_TEST_SANDBOX" || !cfg.stripeSecretKey) {
    await v2.updateOrganisationProfile({
      organisationId: vendorOrgId,
      connectStatus: "UNSUPPORTED",
    });
    return {
      eligible: false,
      connectStatus: "UNSUPPORTED",
      accountId: null,
      onboardingUrl: null,
      message: "Stripe Connect requires active STRIPE_TEST_SANDBOX credentials.",
    };
  }

  const stripe = new Stripe(cfg.stripeSecretKey);
  try {
    let accountId = org.stripeConnectAccountId;
    if (!accountId) {
      const acct = await stripe.accounts.create({
        country: "US",
        email: actor.email,
        controller: {
          losses: { payments: "stripe" },
          fees: { payer: "application" },
          stripe_dashboard: { type: "express" },
        },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: { organisationId: org.id },
      });
      accountId = acct.id;
    }

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${baseUrl}/vendor/payouts`,
      return_url: `${baseUrl}/vendor/payouts?connected=1`,
      type: "account_onboarding",
    });

    await v2.updateOrganisationProfile({
      organisationId: org.id,
      stripeConnectAccountId: accountId,
      connectStatus: "PENDING",
    });

    return {
      eligible: true,
      connectStatus: "PENDING",
      accountId,
      onboardingUrl: link.url,
      message: "Stripe Connect Express onboarding link created.",
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Stripe Connect unavailable on platform account.";
    await v2.updateOrganisationProfile({
      organisationId: org.id,
      connectStatus: "UNSUPPORTED",
    });
    return {
      eligible: false,
      connectStatus: "UNSUPPORTED",
      accountId: null,
      onboardingUrl: null,
      message,
    };
  }
}

export async function createVendorTransferForSettlementService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  settlementId: string
) {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_TRANSFER",
      403,
      "Only Buyer or Admin may initiate vendor payout transfer."
    );
  }

  return withEntityLock(`transfer:${settlementId}`, async () => {
    const settlement = await repo.getSettlementById(settlementId);
    if (!settlement || settlement.status !== "SETTLED") {
      throw new DomainError(
        "SETTLEMENT_NOT_SETTLED",
        409,
        "Settlement must be SETTLED before transfer."
      );
    }
    const contract = await repo.getContractById(settlement.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot trigger transfers on non-demo contracts."
      );
    }
    if (
      actor.role === "BUYER" &&
      contract.buyerId !== actor.userId &&
      contract.buyerOrgId !== actor.organisationId
    ) {
      throw new DomainError(
        "FORBIDDEN_CONTRACT_ACCESS",
        403,
        "Buyer organisation does not own this contract."
      );
    }

    const existingTransfers = (await v2.listConnectTransfersAndPayouts(contract.vendorOrgId)).filter(
      (t) => t.settlementId === settlement.id && t.status === "PAID"
    );
    if (existingTransfers.length > 0) {
      throw new DomainError(
        "TRANSFER_ALREADY_PAID",
        409,
        "A Connect payout transfer has already succeeded for this settlement."
      );
    }

    const vendorOrg = await v2.getOrganisationProfile(contract.vendorOrgId);
    const meta = await ensureContractV2Metadata(v2, contract.id);

    const priorSucceededRefunds = (await v2.listRefundsAndAdjustments(contract.id))
      .filter(
        (r) =>
          r.settlementId === settlement.id &&
          r.kind === "REFUND" &&
          r.status === "SUCCEEDED"
      )
      .reduce((s, r) => s + r.amountMinor, 0);

    const grossAmountMinor = Math.max(0, settlement.capturedAmountMinor - priorSucceededRefunds);
    const platformFeeMinor = Math.floor((grossAmountMinor * meta.platformFeeBps) / 10000);
    const netAmountMinor = grossAmountMinor - platformFeeMinor;

    if (grossAmountMinor <= 0 || netAmountMinor <= 0) {
      throw new DomainError(
        "NO_REMAINING_TRANSFERABLE_BALANCE",
        409,
        "No positive remaining captured balance is available to transfer after refunds."
      );
    }

    if (
      settlement.paymentGateway !== "STRIPE_SANDBOX" ||
      !vendorOrg?.stripeConnectAccountId ||
      vendorOrg.connectStatus !== "ENABLED"
    ) {
      return v2.recordConnectTransferOrPayout({
        contractId: contract.id,
        settlementId: settlement.id,
        vendorOrgId: contract.vendorOrgId,
        stripeConnectAccountId: vendorOrg?.stripeConnectAccountId ?? null,
        stripeTransferId: null,
        stripePayoutId: null,
        grossAmountMinor,
        platformFeeMinor,
        netAmountMinor,
        currency: settlement.currency,
        status: "BLOCKED_NOT_ELIGIBLE",
        errorMessage:
          settlement.paymentGateway !== "STRIPE_SANDBOX"
            ? "Connect transfers are blocked on LOCAL_SIMULATOR settlements."
            : "Stripe Connect payouts are blocked: platform Connect capability or vendor connected account onboarding is not enabled.",
      });
    }

    const cfg = resolvePaymentRuntimeConfig();
    if (cfg.mode !== "STRIPE_TEST_SANDBOX" || !cfg.stripeSecretKey) {
      throw new DomainError(
        "STRIPE_SANDBOX_REQUIRED",
        500,
        "Active Stripe keys required for transfers."
      );
    }
    const stripe = new Stripe(cfg.stripeSecretKey);
    const transfer = await stripe.transfers.create(
      {
        amount: netAmountMinor,
        currency: settlement.currency,
        destination: vendorOrg.stripeConnectAccountId,
        metadata: {
          contractId: contract.id,
          settlementId: settlement.id,
          platformFeeMinor: String(platformFeeMinor),
        },
      },
      { idempotencyKey: `transfer:${settlement.id}` }
    );

    return v2.recordConnectTransferOrPayout({
      contractId: contract.id,
      settlementId: settlement.id,
      vendorOrgId: contract.vendorOrgId,
      stripeConnectAccountId: vendorOrg.stripeConnectAccountId,
      stripeTransferId: transfer.id,
      stripePayoutId: null,
      grossAmountMinor,
      platformFeeMinor,
      netAmountMinor,
      currency: settlement.currency,
      status: "PAID",
      errorMessage: null,
    });
  });
}
