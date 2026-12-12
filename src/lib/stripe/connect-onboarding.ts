import Stripe from "stripe";
import { z } from "zod";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { discoverStripeCapabilitiesService } from "@/lib/stripe/capability-discovery";
import {
  checkCrossBorderEligibility,
  normalizeCountryCode,
} from "@/lib/stripe/cross-border";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import type { ConnectOnboardingSessionRecord } from "@/lib/types/stripe-first";
import type { ConnectStatus } from "@/lib/types/v2";

export const connectStartSchema = z.object({
  vendorOrgId: z.string().trim().min(1).optional(),
  country: z.string().trim().min(2).max(2).optional().default("US"),
  accountType: z.enum(["express", "custom"]).optional().default("express"),
  refreshOnly: z.boolean().optional().default(false),
});

function deriveConnectStatus(account: Stripe.Account): ConnectStatus {
  if (account.requirements?.disabled_reason) return "RESTRICTED";
  if (account.charges_enabled && account.payouts_enabled) return "ENABLED";
  if (
    account.capabilities?.transfers === "active" &&
    (account.payouts_enabled || account.charges_enabled)
  ) {
    return "ENABLED";
  }
  return "PENDING";
}

export async function getVendorConnectReadinessService(
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  actor: SessionActor,
  vendorOrgIdInput?: string
) {
  const targetOrgId =
    actor.role === "ADMIN" || actor.role === "BUYER"
      ? vendorOrgIdInput || actor.organisationId
      : actor.organisationId;

  if (actor.role === "VENDOR" && targetOrgId !== actor.organisationId) {
    throw new DomainError(
      "FORBIDDEN_ORG_ACCESS",
      403,
      "Vendor can only view their own Connect onboarding readiness."
    );
  }

  const org = await v2.getOrganisationProfile(targetOrgId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Vendor organisation not found.");
  }

  const [onboarding, capSnapshot] = await Promise.all([
    stripeFirst.getConnectOnboardingByOrg(org.id),
    discoverStripeCapabilitiesService(stripeFirst),
  ]);

  const corridor = checkCrossBorderEligibility({
    platformCountry: capSnapshot.country,
    vendorCountry: onboarding?.country || "US",
    sourceCurrency: capSnapshot.defaultCurrency || "usd",
    targetCurrency: capSnapshot.defaultCurrency || "usd",
    connectEnabled: capSnapshot.connectEnabled,
    fxQuotesSupported: capSnapshot.fxQuotesSupported,
  });

  return {
    organisation: org,
    onboarding,
    platformCapabilities: {
      paymentMode: capSnapshot.paymentMode,
      connectEnabled: capSnapshot.connectEnabled,
      connectBlocker: capSnapshot.connectBlocker,
      platformCountry: capSnapshot.country,
    },
    crossBorderEligibility: corridor,
  };
}

export async function startOrRefreshConnectOnboardingService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  actor: SessionActor,
  rawInput: unknown
) {
  if (actor.role !== "VENDOR" && actor.role !== "ADMIN") {
    throw new DomainError(
      "FORBIDDEN_CONNECT_ONBOARDING",
      403,
      "Only Vendor or Admin may start or refresh Stripe Connect onboarding."
    );
  }

  const parsed = connectStartSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_CONNECT_INPUT",
      400,
      "Valid country (2-letter ISO code) and accountType required."
    );
  }

  const targetOrgId =
    actor.role === "ADMIN" && parsed.data.vendorOrgId
      ? parsed.data.vendorOrgId
      : actor.organisationId;

  const org = await v2.getOrganisationProfile(targetOrgId);
  if (!org) {
    throw new DomainError("ORG_NOT_FOUND", 404, "Vendor organisation not found.");
  }

  const runtime = resolvePaymentRuntimeConfig();
  if (runtime.mode === "CONFIGURATION_ERROR") {
    throw new DomainError(
      "PAYMENT_CONFIGURATION_ERROR",
      500,
      runtime.configurationError || "Payment runtime misconfigured."
    );
  }

  const country = normalizeCountryCode(parsed.data.country);
  if (runtime.mode !== "STRIPE_TEST_SANDBOX" || !runtime.stripeSecretKey) {
    await v2.updateOrganisationProfile({
      organisationId: org.id,
      connectStatus: "UNSUPPORTED",
    });
    return {
      eligible: false,
      status: "UNSUPPORTED" as ConnectStatus,
      accountId: null,
      accountLinkUrl: null,
      onboarding: await stripeFirst.getConnectOnboardingByOrg(org.id),
      blockerReason:
        "Stripe Connect onboarding requires STRIPE_TEST_SANDBOX credentials with Connect enabled on the platform account.",
    };
  }

  const stripe = new Stripe(runtime.stripeSecretKey);
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";

  try {
    let account: Stripe.Account;
    if (org.stripeConnectAccountId && !org.stripeConnectAccountId.startsWith("acct_sim_")) {
      account = await stripe.accounts.retrieve(org.stripeConnectAccountId);
    } else if (parsed.data.refreshOnly) {
      throw new DomainError(
        "CONNECT_ACCOUNT_NOT_CREATED",
        409,
        "No Stripe Connect account exists yet for this vendor."
      );
    } else {
      account = await stripe.accounts.create({
        country,
        email: actor.email,
        controller: {
          losses: { payments: "stripe" },
          fees: { payer: "application" },
          stripe_dashboard: {
            type: parsed.data.accountType === "custom" ? "none" : "express",
          },
        },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: {
          proofledger_org_id: org.id,
          workspace_scope: org.isDemoWorkspace ? "DEMO" : "SANDBOX",
        },
      });
    }

    let accountLinkUrl: string | null = null;
    let accountLinkExpiresAt: string | null = null;
    const status = deriveConnectStatus(account);

    if (!parsed.data.refreshOnly || status !== "ENABLED") {
      const link = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: `${baseUrl}/vendor/payouts?connect_refresh=1`,
        return_url: `${baseUrl}/vendor/payouts?connect_return=1`,
        type: "account_onboarding",
      });
      accountLinkUrl = link.url;
      accountLinkExpiresAt = new Date(link.expires_at * 1000).toISOString();
    }

    await v2.updateOrganisationProfile({
      organisationId: org.id,
      stripeConnectAccountId: account.id,
      connectStatus: status,
    });

    const session = await stripeFirst.upsertConnectOnboarding({
      vendorOrgId: org.id,
      stripeConnectAccountId: account.id,
      country: account.country || country,
      accountType: parsed.data.accountType,
      chargesEnabled: Boolean(account.charges_enabled),
      payoutsEnabled: Boolean(account.payouts_enabled),
      transfersCapability: String(account.capabilities?.transfers ?? "inactive"),
      requirementsCurrentlyDue: account.requirements?.currently_due ?? [],
      requirementsDisabledReason: account.requirements?.disabled_reason ?? null,
      lastAccountLinkUrl: accountLinkUrl,
      accountLinkExpiresAt,
      lastSyncedAt: new Date().toISOString(),
    });

    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: org.id,
      eventType: parsed.data.refreshOnly
        ? "STRIPE_CONNECT_STATUS_SYNCED"
        : "STRIPE_CONNECT_ONBOARDING_LINK_CREATED",
      severity: "INFO",
      details: {
        stripeConnectAccountId: account.id,
        status,
        chargesEnabled: Boolean(account.charges_enabled),
        payoutsEnabled: Boolean(account.payouts_enabled),
        transfersCapability: session.transfersCapability,
      },
    });

    return {
      eligible: true,
      status,
      accountId: account.id,
      accountLinkUrl,
      onboarding: session,
      blockerReason: null,
    };
  } catch (err) {
    if (err instanceof DomainError) throw err;
    const msg = err instanceof Error ? err.message : "Stripe Connect error.";
    await v2.updateOrganisationProfile({
      organisationId: org.id,
      connectStatus: "UNSUPPORTED",
    });
    return {
      eligible: false,
      status: "UNSUPPORTED" as ConnectStatus,
      accountId: org.stripeConnectAccountId,
      accountLinkUrl: null,
      onboarding: await stripeFirst.getConnectOnboardingByOrg(org.id),
      blockerReason: msg,
    };
  }
}

export async function syncConnectAccountFromWebhookService(
  v2: V2EcosystemStore,
  stripeFirst: StripeFirstStore,
  account: Stripe.Account
): Promise<ConnectOnboardingSessionRecord | null> {
  const existing = await stripeFirst.getConnectOnboardingByAccount(account.id);
  const orgId =
    existing?.vendorOrgId || account.metadata?.proofledger_org_id || null;
  if (!orgId) return null;

  const status = deriveConnectStatus(account);
  await v2.updateOrganisationProfile({
    organisationId: orgId,
    stripeConnectAccountId: account.id,
    connectStatus: status,
  });

  return stripeFirst.upsertConnectOnboarding({
    vendorOrgId: orgId,
    stripeConnectAccountId: account.id,
    country: account.country || existing?.country || "US",
    accountType: existing?.accountType || "express",
    chargesEnabled: Boolean(account.charges_enabled),
    payoutsEnabled: Boolean(account.payouts_enabled),
    transfersCapability: String(account.capabilities?.transfers ?? "inactive"),
    requirementsCurrentlyDue: account.requirements?.currently_due ?? [],
    requirementsDisabledReason: account.requirements?.disabled_reason ?? null,
    lastAccountLinkUrl: existing?.lastAccountLinkUrl ?? null,
    accountLinkExpiresAt: existing?.accountLinkExpiresAt ?? null,
    lastSyncedAt: new Date().toISOString(),
  });
}
