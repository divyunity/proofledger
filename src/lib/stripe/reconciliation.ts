import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type { StripeBalanceTransactionRecord } from "@/lib/types/stripe-first";

export interface ProviderReconciliationSummary {
  paymentMode: string;
  syncedCount: number;
  grossChargesMinor: number;
  stripeProcessingFeesMinor: number;
  netChargesMinor: number;
  transfersOutMinor: number;
  refundsAndReversalsMinor: number;
  platformRevenueMinor: number;
  planStatuses: {
    totalPlans: number;
    settledPlans: number;
    partiallyDistributedPlans: number;
    unreconciledPlans: number;
  };
  transactions: StripeBalanceTransactionRecord[];
  exceptions: Array<{
    entityType: "SETTLEMENT" | "SETTLEMENT_PLAN";
    entityId: string;
    message: string;
  }>;
}

export async function syncStripeReconciliationService(
  repo: ProofLedgerRepository,
  sf: StripeFirstStore,
  actor: SessionActor,
  options?: { limit?: number; planId?: string }
): Promise<ProviderReconciliationSummary> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_RECONCILIATION",
      403,
      "Only Buyer or Admin roles may run financial reconciliation."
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

  const limit = Math.min(Math.max(options?.limit ?? 25, 1), 100);
  const allPlans = await sf.listSettlementPlans(
    actor.role === "ADMIN"
      ? actor.isDemoWorkspace
        ? { workspaceScope: "DEMO" }
        : undefined
      : { buyerOrgId: actor.organisationId }
  );

  const piToPlan = new Map<string, { planId: string; contractId: string | null }>();
  for (const p of allPlans) {
    if (p.stripePaymentIntentId) {
      const allocs = await sf.listPlanAllocations(p.id);
      piToPlan.set(p.stripePaymentIntentId, {
        planId: p.id,
        contractId: allocs[0]?.contractId ?? null,
      });
    }
    if (p.stripeChargeId) {
      const allocs = await sf.listPlanAllocations(p.id);
      piToPlan.set(p.stripeChargeId, {
        planId: p.id,
        contractId: allocs[0]?.contractId ?? null,
      });
    }
  }

  let syncedCount = 0;

  if (cfg.mode === "STRIPE_TEST_SANDBOX" && cfg.stripeSecretKey) {
    const stripe = new Stripe(cfg.stripeSecretKey);
    const txns = await stripe.balanceTransactions.list({
      limit,
      expand: ["data.source"],
    });

    const mapped: StripeBalanceTransactionRecord[] = txns.data.map((bt) => {
      let sourceStripeId = typeof bt.source === "string" ? bt.source : bt.source?.id || bt.id;
      let linkedPlan: { planId: string; contractId: string | null } | undefined =
        piToPlan.get(sourceStripeId);

      if (bt.source && typeof bt.source === "object") {
        const srcObj = bt.source as unknown as Record<string, unknown>;
        const piRef =
          typeof srcObj.payment_intent === "string" ? srcObj.payment_intent : null;
        const meta =
          srcObj.metadata && typeof srcObj.metadata === "object"
            ? (srcObj.metadata as Record<string, string>)
            : null;
        if (!linkedPlan && piRef) linkedPlan = piToPlan.get(piRef);
        if (!linkedPlan && meta?.planId) {
          linkedPlan = {
            planId: meta.planId,
            contractId: meta.contractId ?? null,
          };
        }
        if (piRef) sourceStripeId = `${sourceStripeId}:${piRef}`;
      }

      return {
        id: bt.id,
        sourceStripeId,
        contractId: linkedPlan?.contractId ?? null,
        planId: linkedPlan?.planId ?? null,
        type: bt.type,
        currency: bt.currency,
        amountMinor: bt.amount,
        feeMinor: bt.fee,
        netMinor: bt.net,
        exchangeRate: bt.exchange_rate != null ? String(bt.exchange_rate) : null,
        reportingCategory: bt.reporting_category,
        status: bt.status,
        availableOn: bt.available_on ? new Date(bt.available_on * 1000).toISOString() : null,
        syncedAt: new Date().toISOString(),
      };
    });

    await sf.upsertBalanceTransactions(mapped);
    syncedCount = mapped.length;
  }

  const transactions = await sf.listBalanceTransactions(
    options?.planId ? { planId: options.planId } : undefined
  );

  // Scoped computation
  const visiblePlanIds = new Set(allPlans.map((p) => p.id));
  const scopedTxns =
    actor.role === "ADMIN" && !actor.isDemoWorkspace
      ? transactions
      : transactions.filter((t) => !t.planId || visiblePlanIds.has(t.planId));

  let grossChargesMinor = 0;
  let stripeProcessingFeesMinor = 0;
  let netChargesMinor = 0;
  let transfersOutMinor = 0;
  let refundsAndReversalsMinor = 0;

  for (const t of scopedTxns) {
    if (t.type === "charge" || t.type === "payment") {
      grossChargesMinor += t.amountMinor;
      stripeProcessingFeesMinor += t.feeMinor;
      netChargesMinor += t.netMinor;
    } else if (t.type === "transfer") {
      transfersOutMinor += Math.abs(t.amountMinor);
    } else if (t.type === "refund" || t.type === "transfer_reversal" || t.type === "payment_refund") {
      refundsAndReversalsMinor += Math.abs(t.amountMinor);
    }
  }

  const platformRevenueMinor = allPlans.reduce((s, p) => s + p.platformFeeMinor, 0);

  const exceptions: ProviderReconciliationSummary["exceptions"] = [];
  let unreconciledPlans = 0;
  for (const p of allPlans) {
    if (p.status === "PARTIALLY_DISTRIBUTED") {
      exceptions.push({
        entityType: "SETTLEMENT_PLAN",
        entityId: p.id,
        message: `Settlement plan '${p.title}' is PARTIALLY_DISTRIBUTED — one or more vendor transfers failed or are blocked and require retry or Connect onboarding.`,
      });
    }
    if (
      p.paymentGateway === "STRIPE_SANDBOX" &&
      (p.status === "SETTLED" || p.status === "CAPTURED_DISTRIBUTING") &&
      p.stripeChargeId &&
      !scopedTxns.some((t) => t.planId === p.id || t.sourceStripeId.includes(p.stripeChargeId!))
    ) {
      unreconciledPlans += 1;
      exceptions.push({
        entityType: "SETTLEMENT_PLAN",
        entityId: p.id,
        message: `Stripe Charge ${p.stripeChargeId} for plan '${p.title}' has not been matched in synced balance transactions yet.`,
      });
    }
  }

  // Also flag settled contracts without reconciledAt in standard contracts
  const contracts =
    actor.role === "ADMIN"
      ? await repo.listAllContractsForAdmin()
      : await repo.listContractsForUser({
          id: actor.userId,
          organisationId: actor.organisationId,
          role: actor.role,
          email: actor.email,
          displayName: actor.displayName,
          createdAt: "",
        });
  for (const c of contracts) {
    if (actor.isDemoWorkspace && c.workspaceScope !== "DEMO") continue;
    const settlements = await repo.listSettlements(c.id);
    for (const st of settlements) {
      if (st.status === "CAPTURE_PENDING") {
        exceptions.push({
          entityType: "SETTLEMENT",
          entityId: st.id,
          message: `Contract '${c.title}' settlement ${st.id} is CAPTURE_PENDING and requires Stripe reconciliation.`,
        });
      }
    }
  }

  return {
    paymentMode: cfg.mode,
    syncedCount,
    grossChargesMinor,
    stripeProcessingFeesMinor,
    netChargesMinor,
    transfersOutMinor,
    refundsAndReversalsMinor,
    platformRevenueMinor,
    planStatuses: {
      totalPlans: allPlans.length,
      settledPlans: allPlans.filter((p) => p.status === "SETTLED").length,
      partiallyDistributedPlans: allPlans.filter((p) => p.status === "PARTIALLY_DISTRIBUTED").length,
      unreconciledPlans,
    },
    transactions: scopedTxns,
    exceptions,
  };
}
