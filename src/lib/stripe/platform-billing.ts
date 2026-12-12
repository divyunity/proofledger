import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { ensureBuyerStripeCustomerService } from "@/lib/stripe/buyer-onboarding";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type {
  PlatformSaasSubscriptionRecord,
  PlatformUsageMeterRecord,
} from "@/lib/types/stripe-first";

export const PLATFORM_PLAN_CATALOG: Record<
  PlatformSaasSubscriptionRecord["planTier"],
  {
    name: string;
    unitPriceMinor: number;
    description: string;
    includedUnits: string;
  }
> = {
  STARTER: {
    name: "ProofLedger Starter Metered SaaS",
    unitPriceMinor: 5, // $0.05 per metered verification/audit/plan unit
    description: "Pay-as-you-go PBW verification & settlement metering ($0.05/unit).",
    includedUnits: "Metered per verified task, audited invoice, or settlement plan run",
  },
  GROWTH: {
    name: "ProofLedger Growth Metered SaaS",
    unitPriceMinor: 3, // $0.03 per unit
    description: "Volume pricing for B2B AI data teams ($0.03/unit) with Dual Risk Engine.",
    includedUnits: "Metered across multi-vendor contracts + BalanceTransaction sync",
  },
  ENTERPRISE: {
    name: "ProofLedger Enterprise Infrastructure",
    unitPriceMinor: 2, // $0.02 per unit
    description: "Programmable global multi-vendor settlement & dispute packets ($0.02/unit).",
    includedUnits: "Dedicated enterprise billing & PostgreSQL tenant SLA",
  },
};

export async function ensurePlatformSaasSubscriptionService(
  v2: V2EcosystemStore,
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    planTier?: PlatformSaasSubscriptionRecord["planTier"];
    organisationId?: string;
    attachDefaultCardInTestMode?: boolean;
  }
): Promise<PlatformSaasSubscriptionRecord> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_PLATFORM_BILLING",
      403,
      "Only Buyer or Admin may manage ProofLedger SaaS platform billing."
    );
  }
  const orgId =
    actor.role === "ADMIN" && input.organisationId
      ? input.organisationId
      : actor.organisationId;
  const tier = input.planTier || "GROWTH";
  const tierConfig = PLATFORM_PLAN_CATALOG[tier];

  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "CONFIGURATION_ERROR",
      500,
      cfg.configurationError || "Invalid Stripe config."
    );
  }

  const cust = await ensureBuyerStripeCustomerService(v2, actor, { organisationId: orgId });
  const now = new Date();
  const periodStart = now.toISOString();
  const periodEnd = new Date(now.getTime() + 30 * 86_400_000).toISOString();

  if (cfg.mode === "LOCAL_SANDBOX_SIMULATOR" || !cfg.stripeSecretKey) {
    return sf.upsertPlatformSubscription({
      organisationId: orgId,
      planTier: tier,
      stripeCustomerId: cust.stripeCustomerId,
      stripeSubscriptionId: `sub_sim_saas_${orgId.slice(-8)}`,
      stripeMeterId: `mtr_sim_saas_${orgId.slice(-8)}`,
      stripeMeterEventName: "pl_platform_usage",
      stripePriceId: `price_sim_${tier.toLowerCase()}`,
      unitPriceMinor: tierConfig.unitPriceMinor,
      status: "ACTIVE",
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    });
  }

  const stripe = new Stripe(cfg.stripeSecretKey);
  const existing = await sf.getPlatformSubscriptionByOrg(orgId);
  const meterEventName = existing?.stripeMeterEventName || "pl_platform_usage";

  // Reuse or create Billing Meter
  let meterId = existing?.stripeMeterId ?? null;
  if (!meterId || meterId.startsWith("mtr_sim_")) {
    const meters = await stripe.billing.meters.list({ limit: 25 });
    const found = meters.data.find((m) => m.event_name === meterEventName);
    if (found) {
      meterId = found.id;
    } else {
      const createdMeter = await stripe.billing.meters.create({
        display_name: "ProofLedger Platform Usage Operations",
        event_name: meterEventName,
        default_aggregation: { formula: "sum" },
        customer_mapping: {
          type: "by_id",
          event_payload_key: "stripe_customer_id",
        },
        value_settings: {
          event_payload_key: "value",
        },
      });
      meterId = createdMeter.id;
    }
  }

  // Create Product & metered Price for selected tier
  const product = await stripe.products.create({
    name: tierConfig.name,
    metadata: { platformSaaS: "true", tier },
  });
  const price = await stripe.prices.create({
    currency: "usd",
    unit_amount: tierConfig.unitPriceMinor,
    product: product.id,
    recurring: {
      interval: "month",
      meter: meterId,
      usage_type: "metered",
    },
    metadata: { platformSaaS: "true", tier },
  });

  if (input.attachDefaultCardInTestMode) {
    const pm = await stripe.paymentMethods.attach("pm_card_visa", {
      customer: cust.stripeCustomerId,
    });
    await stripe.customers.update(cust.stripeCustomerId, {
      invoice_settings: { default_payment_method: pm.id },
    });
  }

  const sub = await stripe.subscriptions.create({
    customer: cust.stripeCustomerId,
    items: [{ price: price.id }],
    billing_cycle_anchor_config: { day_of_month: now.getUTCDate() },
    metadata: {
      organisationId: orgId,
      platformSaaS: "true",
      tier,
    },
  }).catch(async () => {
    // Fallback if customer doesn't have default payment method yet: create with default_incomplete
    return stripe.subscriptions.create({
      customer: cust.stripeCustomerId,
      items: [{ price: price.id }],
      payment_behavior: "default_incomplete",
      metadata: {
        organisationId: orgId,
        platformSaaS: "true",
        tier,
      },
    });
  });

  const mappedStatus: PlatformSaasSubscriptionRecord["status"] =
    sub.status === "active" || sub.status === "trialing"
      ? "ACTIVE"
      : sub.status === "past_due"
        ? "PAST_DUE"
        : sub.status === "canceled"
          ? "CANCELED"
          : "ACTIVE";

  return sf.upsertPlatformSubscription({
    organisationId: orgId,
    planTier: tier,
    stripeCustomerId: cust.stripeCustomerId,
    stripeSubscriptionId: sub.id,
    stripeMeterId: meterId,
    stripeMeterEventName: meterEventName,
    stripePriceId: price.id,
    unitPriceMinor: tierConfig.unitPriceMinor,
    status: mappedStatus,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
  });
}

export async function reportPlatformUsageService(
  sf: StripeFirstStore,
  actor: SessionActor,
  input: {
    metricType: PlatformUsageMeterRecord["metricType"];
    referenceEntityId: string;
    quantity: number;
    organisationId?: string;
  }
): Promise<PlatformUsageMeterRecord> {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_USAGE_REPORT",
      403,
      "Only Buyer or Admin may report ProofLedger platform SaaS usage."
    );
  }
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new DomainError("INVALID_QUANTITY", 400, "Usage quantity must be a positive integer.");
  }

  const orgId =
    actor.role === "ADMIN" && input.organisationId
      ? input.organisationId
      : actor.organisationId;
  const sub = await sf.getPlatformSubscriptionByOrg(orgId);
  if (!sub || sub.status !== "ACTIVE") {
    throw new DomainError(
      "PLATFORM_SUBSCRIPTION_INACTIVE",
      409,
      "Activate a ProofLedger Platform SaaS subscription before reporting metered usage."
    );
  }

  const idempotencyKey = `pl-saas:${orgId}:${input.metricType}:${input.referenceEntityId.trim()}`;
  const existingMeters = await sf.listPlatformUsageMeters(orgId);
  const already = existingMeters.find((m) => m.idempotencyKey === idempotencyKey);
  if (already) {
    return already;
  }

  const cfg = resolvePaymentRuntimeConfig();
  let recorded: PlatformUsageMeterRecord | null = null;
  if (
    cfg.mode === "STRIPE_TEST_SANDBOX" &&
    cfg.stripeSecretKey &&
    sub.stripeCustomerId &&
    !sub.stripeCustomerId.startsWith("cus_sim_")
  ) {
    try {
      const stripe = new Stripe(cfg.stripeSecretKey);
      const evt = await stripe.billing.meterEvents.create({
        event_name: sub.stripeMeterEventName || "pl_platform_usage",
        identifier: idempotencyKey,
        payload: {
          stripe_customer_id: sub.stripeCustomerId,
          value: String(input.quantity),
        },
      });
      recorded = await sf.recordPlatformUsageMeter({
        organisationId: orgId,
        subscriptionId: sub.id,
        metricType: input.metricType,
        referenceEntityId: input.referenceEntityId.trim(),
        quantity: input.quantity,
        stripeMeterEventId: evt.identifier,
        idempotencyKey,
        status: "REPORTED",
        errorMessage: null,
      });
    } catch (err) {
      recorded = await sf.recordPlatformUsageMeter({
        organisationId: orgId,
        subscriptionId: sub.id,
        metricType: input.metricType,
        referenceEntityId: input.referenceEntityId.trim(),
        quantity: input.quantity,
        stripeMeterEventId: null,
        idempotencyKey,
        status: "FAILED",
        errorMessage: err instanceof Error ? err.message : "Stripe meter event failed.",
      });
    }
  } else {
    recorded = await sf.recordPlatformUsageMeter({
      organisationId: orgId,
      subscriptionId: sub.id,
      metricType: input.metricType,
      referenceEntityId: input.referenceEntityId.trim(),
      quantity: input.quantity,
      stripeMeterEventId: `mtr_evt_sim_${Date.now()}`,
      idempotencyKey,
      status: "REPORTED",
      errorMessage: null,
    });
  }

  if (recorded) return recorded;
  const fallback = (await sf.listPlatformUsageMeters(orgId)).find(
    (m) => m.idempotencyKey === idempotencyKey
  );
  if (!fallback) {
    throw new DomainError("USAGE_METER_RECORD_FAILED", 500, "Failed to persist usage meter record.");
  }
  return fallback;
}

export async function getPlatformBillingDashboardService(
  sf: StripeFirstStore,
  actor: SessionActor
) {
  const orgId = actor.organisationId;
  const [subscription, meters] = await Promise.all([
    sf.getPlatformSubscriptionByOrg(orgId),
    sf.listPlatformUsageMeters(orgId),
  ]);

  const reported = meters.filter((m) => m.status === "REPORTED");
  const totalQuantity = reported.reduce((s, m) => s + m.quantity, 0);
  const estimatedSaasChargeMinor = subscription ? totalQuantity * subscription.unitPriceMinor : 0;

  return {
    subscription,
    catalog: PLATFORM_PLAN_CATALOG,
    usageSummary: {
      totalReportedUnits: totalQuantity,
      verifiedTaskUnits: reported
        .filter((m) => m.metricType === "VERIFIED_TASK")
        .reduce((s, m) => s + m.quantity, 0),
      auditedInvoiceUnits: reported
        .filter((m) => m.metricType === "AUDITED_INVOICE")
        .reduce((s, m) => s + m.quantity, 0),
      settlementPlanRunUnits: reported
        .filter((m) => m.metricType === "SETTLEMENT_PLAN_RUN")
        .reduce((s, m) => s + m.quantity, 0),
      estimatedSaasChargeMinor,
    },
    meters,
  };
}
