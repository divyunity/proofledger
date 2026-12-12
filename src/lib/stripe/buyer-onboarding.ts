import Stripe from "stripe";
import { z } from "zod";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type { BuyerPaymentMethodRecord } from "@/lib/types/stripe-first";

export const billingProfileUpdateSchema = z.object({
  billingEmail: z.string().trim().email().optional(),
  taxIdHint: z.string().trim().max(64).optional(),
  addressCountry: z.string().trim().length(2).optional(),
  addressPostalCode: z.string().trim().max(24).optional(),
});

export const setupIntentConsentSchema = z.object({
  paymentMethodId: z.string().trim().min(3),
  setAsDefault: z.boolean().optional().default(true),
  consentTextAccepted: z.boolean().refine((v) => v === true, {
    message: "Explicit buyer mandate consent is required before saving off-session payment methods.",
  }),
});

export const paymentMethodActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("sync_customer"),
    billingEmail: z.string().trim().email().optional(),
  }),
  z.object({
    action: z.literal("set_default"),
    paymentMethodId: z.string().trim().min(3),
  }),
  z.object({
    action: z.literal("detach"),
    paymentMethodId: z.string().trim().min(3),
  }),
  z.object({
    action: z.literal("create_portal_session"),
    returnPath: z.string().trim().max(180).optional(),
  }),
]);

function assertBuyerOrAdmin(actor: SessionActor): void {
  if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_BUYER_BILLING",
      403,
      "Only Buyer or Admin roles may manage customer payment onboarding."
    );
  }
}

export async function ensureBuyerStripeCustomerService(
  v2: V2EcosystemStore,
  actor: SessionActor,
  options?: { organisationId?: string; billingEmail?: string }
): Promise<{
  organisationId: string;
  stripeCustomerId: string;
  mode: "STRIPE_TEST_SANDBOX" | "LOCAL_SANDBOX_SIMULATOR";
}> {
  assertBuyerOrAdmin(actor);
  const targetOrgId =
    actor.role === "ADMIN" && options?.organisationId
      ? options.organisationId
      : actor.organisationId;

  const org = await v2.getOrganisationProfile(targetOrgId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
  }

  const runtime = resolvePaymentRuntimeConfig();
  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Stripe configuration error blocks customer sync."
    );
  }

  if (runtime.mode === "LOCAL_SANDBOX_SIMULATOR" || !runtime.stripeSecretKey) {
    if (org.stripeCustomerId && !org.stripeCustomerId.startsWith("cus_sim_")) {
      return {
        organisationId: org.id,
        stripeCustomerId: org.stripeCustomerId,
        mode: "LOCAL_SANDBOX_SIMULATOR",
      };
    }
    const simCustomerId = org.stripeCustomerId || `cus_sim_${org.id.slice(0, 12)}`;
    if (!org.stripeCustomerId) {
      await v2.updateOrganisationProfile({
        organisationId: org.id,
        stripeCustomerId: simCustomerId,
      });
    }
    return {
      organisationId: org.id,
      stripeCustomerId: simCustomerId,
      mode: "LOCAL_SANDBOX_SIMULATOR",
    };
  }

  const stripe = new Stripe(runtime.stripeSecretKey);
  // If previously seeded simulator ID exists on a sandbox org, replace with a real Stripe Customer
  if (org.stripeCustomerId && !org.stripeCustomerId.startsWith("cus_sim_")) {
    try {
      const existing = await stripe.customers.retrieve(org.stripeCustomerId);
      if (!("deleted" in existing && existing.deleted)) {
        return {
          organisationId: org.id,
          stripeCustomerId: existing.id,
          mode: "STRIPE_TEST_SANDBOX",
        };
      }
    } catch {
      // Fall through and recreate customer cleanly if missing on this test account
    }
  }

  const customer = await stripe.customers.create({
    name: org.name,
    email: options?.billingEmail || actor.email,
    metadata: {
      proofledger_org_id: org.id,
      workspace_scope: org.isDemoWorkspace ? "DEMO" : "SANDBOX",
    },
  });

  await v2.updateOrganisationProfile({
    organisationId: org.id,
    stripeCustomerId: customer.id,
  });

  return {
    organisationId: org.id,
    stripeCustomerId: customer.id,
    mode: "STRIPE_TEST_SANDBOX",
  };
}

export async function createBuyerSetupIntentService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  organisationId?: string
): Promise<{
  mode: "STRIPE_TEST_SANDBOX" | "LOCAL_SANDBOX_SIMULATOR";
  stripeCustomerId: string;
  setupIntentId: string;
  clientSecret: string | null;
  status: string;
}> {
  assertBuyerOrAdmin(actor);
  const customer = await ensureBuyerStripeCustomerService(v2, actor, { organisationId });
  const runtime = resolvePaymentRuntimeConfig();

  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Payment config invalid."
    );
  }

  if (customer.mode === "LOCAL_SANDBOX_SIMULATOR" || !runtime.stripeSecretKey) {
    const simId = `seti_sim_${newId("pm").slice(0, 12)}`;
    return {
      mode: "LOCAL_SANDBOX_SIMULATOR",
      stripeCustomerId: customer.stripeCustomerId,
      setupIntentId: simId,
      clientSecret: null,
      status: "requires_payment_method",
    };
  }

  const stripe = new Stripe(runtime.stripeSecretKey);
  const setupIntent = await stripe.setupIntents.create({
    customer: customer.stripeCustomerId,
    usage: "off_session",
    automatic_payment_methods: { enabled: true },
    metadata: {
      proofledger_org_id: customer.organisationId,
      initiated_by_user: actor.userId,
    },
  });

  await v2.recordSecurityEvent({
    userId: actor.userId,
    organisationId: customer.organisationId,
    eventType: "STRIPE_SETUP_INTENT_CREATED",
    severity: "INFO",
    details: {
      stripeCustomerId: customer.stripeCustomerId,
      setupIntentId: setupIntent.id,
    },
  });

  return {
    mode: "STRIPE_TEST_SANDBOX",
    stripeCustomerId: customer.stripeCustomerId,
    setupIntentId: setupIntent.id,
    clientSecret: setupIntent.client_secret,
    status: setupIntent.status,
  };
}

export async function recordBuyerPaymentMethodConsentService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  actor: SessionActor,
  rawInput: unknown
): Promise<BuyerPaymentMethodRecord> {
  assertBuyerOrAdmin(actor);
  const parsed = setupIntentConsentSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_PAYMENT_METHOD_CONSENT",
      400,
      parsed.error.issues.map((i) => i.message).join("; ")
    );
  }

  const customer = await ensureBuyerStripeCustomerService(v2, actor);
  const runtime = resolvePaymentRuntimeConfig();
  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Payment config invalid."
    );
  }

  const consentAt = new Date().toISOString();
  let brand: string | null = "visa";
  let last4: string | null = "4242";
  let expMonth: number | null = 12;
  let expYear: number | null = 2030;
  let funding: string | null = "credit";
  let setupIntentId: string | null = null;
  let pmId = parsed.data.paymentMethodId;

  if (runtime.mode === "STRIPE_TEST_SANDBOX" && runtime.stripeSecretKey) {
    const stripe = new Stripe(runtime.stripeSecretKey);
    const pm = await stripe.paymentMethods.retrieve(pmId);
    if (pm.customer && pm.customer !== customer.stripeCustomerId) {
      throw new DomainError(
        "PAYMENT_METHOD_ORG_MISMATCH",
        403,
        "PaymentMethod belongs to a different Stripe Customer."
      );
    }
    if (!pm.customer) {
      await stripe.paymentMethods.attach(pmId, {
        customer: customer.stripeCustomerId,
      });
    }
    if (parsed.data.setAsDefault) {
      await stripe.customers.update(customer.stripeCustomerId, {
        invoice_settings: { default_payment_method: pmId },
      });
    }
    brand = pm.card?.brand ?? pm.type ?? null;
    last4 = pm.card?.last4 ?? pm.us_bank_account?.last4 ?? null;
    expMonth = pm.card?.exp_month ?? null;
    expYear = pm.card?.exp_year ?? null;
    funding = pm.card?.funding ?? null;
    pmId = pm.id;
  } else {
    setupIntentId = `seti_sim_${customer.organisationId.slice(0, 8)}`;
  }

  const saved = await stripeFirst.upsertBuyerPaymentMethod({
    organisationId: customer.organisationId,
    stripeCustomerId: customer.stripeCustomerId,
    stripeSetupIntentId: setupIntentId,
    stripePaymentMethodId: pmId,
    brand,
    last4,
    expMonth,
    expYear,
    funding,
    isDefault: parsed.data.setAsDefault,
    status: "ACTIVE",
    consentRecordedAt: consentAt,
  });

  if (parsed.data.setAsDefault) {
    await stripeFirst.setDefaultPaymentMethod(customer.organisationId, pmId);
  }

  await v2.recordSecurityEvent({
    userId: actor.userId,
    organisationId: customer.organisationId,
    eventType: "BUYER_PAYMENT_METHOD_SAVED",
    severity: "INFO",
    details: {
      stripeCustomerId: customer.stripeCustomerId,
      paymentMethodId: pmId,
      brand,
      last4,
      isDefault: parsed.data.setAsDefault,
      consentRecordedAt: consentAt,
    },
  });

  return saved;
}

export async function getBuyerBillingOverviewService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  actor: SessionActor
) {
  assertBuyerOrAdmin(actor);
  const org = await v2.getOrganisationProfile(actor.organisationId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
  }

  const savedMethods = await stripeFirst.listBuyerPaymentMethods(org.id);
  const invoices = await v2.listStripeInvoices(undefined);
  const runtime = resolvePaymentRuntimeConfig();

  let stripePaymentHistory: Array<{
    id: string;
    amountMinor: number;
    currency: string;
    status: string;
    createdAt: string;
    description: string | null;
  }> = [];
  let stripeInvoicesLive: Array<{
    id: string;
    number: string | null;
    amountDueMinor: number;
    amountPaidMinor: number;
    currency: string;
    status: string | null;
    hostedInvoiceUrl: string | null;
  }> = [];

  if (
    runtime.mode === "STRIPE_TEST_SANDBOX" &&
    runtime.stripeSecretKey &&
    org.stripeCustomerId &&
    !org.stripeCustomerId.startsWith("cus_sim_")
  ) {
    try {
      const stripe = new Stripe(runtime.stripeSecretKey);
      const [pis, invs] = await Promise.all([
        stripe.paymentIntents.list({ customer: org.stripeCustomerId, limit: 15 }),
        stripe.invoices.list({ customer: org.stripeCustomerId, limit: 15 }),
      ]);
      stripePaymentHistory = pis.data.map((pi) => ({
        id: pi.id,
        amountMinor: pi.amount,
        currency: pi.currency,
        status: pi.status,
        createdAt: new Date(pi.created * 1000).toISOString(),
        description: pi.description,
      }));
      stripeInvoicesLive = invs.data.map((inv) => ({
        id: inv.id,
        number: inv.number,
        amountDueMinor: inv.amount_due,
        amountPaidMinor: inv.amount_paid,
        currency: inv.currency,
        status: inv.status,
        hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
      }));
    } catch {
      // Keep local data without masking; runtime config already verified
    }
  }

  const buyerContracts = await repo.listContractsForUser({
    id: actor.userId,
    organisationId: actor.organisationId,
    role: actor.role,
    email: actor.email,
    displayName: actor.displayName,
    createdAt: "",
  });
  const contractIds = new Set(buyerContracts.map((c) => c.id));

  return {
    organisation: org,
    paymentMode: runtime.mode,
    paymentMethods: savedMethods,
    localInvoices: invoices.filter((i) => contractIds.has(i.contractId)),
    stripePaymentHistory,
    stripeInvoicesLive,
  };
}

export async function handleBuyerBillingActionService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  actor: SessionActor,
  rawInput: unknown
) {
  assertBuyerOrAdmin(actor);
  const parsed = paymentMethodActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_BILLING_ACTION",
      400,
      "Invalid buyer billing action payload."
    );
  }
  const input = parsed.data;
  const runtime = resolvePaymentRuntimeConfig();
  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Payment config error."
    );
  }

  if (input.action === "sync_customer") {
    return ensureBuyerStripeCustomerService(v2, actor, { billingEmail: input.billingEmail });
  }

  if (input.action === "set_default") {
    const methods = await stripeFirst.listBuyerPaymentMethods(actor.organisationId);
    const match = methods.find((m) => m.stripePaymentMethodId === input.paymentMethodId);
    if (!match || match.status !== "ACTIVE") {
      throw new DomainError("PAYMENT_METHOD_NOT_FOUND", 404, "Saved payment method not found.");
    }
    if (
      runtime.mode === "STRIPE_TEST_SANDBOX" &&
      runtime.stripeSecretKey &&
      !match.stripeCustomerId.startsWith("cus_sim_")
    ) {
      const stripe = new Stripe(runtime.stripeSecretKey);
      await stripe.customers.update(match.stripeCustomerId, {
        invoice_settings: { default_payment_method: match.stripePaymentMethodId },
      });
    }
    await stripeFirst.setDefaultPaymentMethod(actor.organisationId, match.stripePaymentMethodId);
    return { ok: true, defaultPaymentMethodId: match.stripePaymentMethodId };
  }

  if (input.action === "detach") {
    const methods = await stripeFirst.listBuyerPaymentMethods(actor.organisationId);
    const match = methods.find((m) => m.stripePaymentMethodId === input.paymentMethodId);
    if (!match) {
      throw new DomainError("PAYMENT_METHOD_NOT_FOUND", 404, "Saved payment method not found.");
    }
    if (
      runtime.mode === "STRIPE_TEST_SANDBOX" &&
      runtime.stripeSecretKey &&
      !match.stripePaymentMethodId.startsWith("pm_sim_")
    ) {
      const stripe = new Stripe(runtime.stripeSecretKey);
      await stripe.paymentMethods.detach(match.stripePaymentMethodId);
    }
    await stripeFirst.upsertBuyerPaymentMethod({
      organisationId: match.organisationId,
      stripeCustomerId: match.stripeCustomerId,
      stripeSetupIntentId: match.stripeSetupIntentId,
      stripePaymentMethodId: match.stripePaymentMethodId,
      brand: match.brand,
      last4: match.last4,
      expMonth: match.expMonth,
      expYear: match.expYear,
      funding: match.funding,
      isDefault: false,
      status: "DETACHED",
      consentRecordedAt: match.consentRecordedAt,
    });
    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: actor.organisationId,
      eventType: "BUYER_PAYMENT_METHOD_DETACHED",
      severity: "INFO",
      details: { paymentMethodId: match.stripePaymentMethodId },
    });
    return { ok: true, detachedPaymentMethodId: match.stripePaymentMethodId };
  }

  // create_portal_session
  const customer = await ensureBuyerStripeCustomerService(v2, actor);
  if (runtime.mode !== "STRIPE_TEST_SANDBOX" || !runtime.stripeSecretKey) {
    throw new DomainError(
      "BILLING_PORTAL_UNAVAILABLE_IN_SIMULATOR",
      409,
      "Stripe Billing Portal sessions require live STRIPE_TEST_SANDBOX credentials."
    );
  }
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
  const safePath =
    input.returnPath && input.returnPath.startsWith("/") ? input.returnPath : "/stripe";
  const stripe = new Stripe(runtime.stripeSecretKey);
  const portal = await stripe.billingPortal.sessions.create({
    customer: customer.stripeCustomerId,
    return_url: `${baseUrl}${safePath}`,
  });
  return { ok: true, url: portal.url };
}
