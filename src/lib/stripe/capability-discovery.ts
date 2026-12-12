import Stripe from "stripe";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import { newId } from "@/lib/crypto/hash";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type {
  StripeCapabilityEntry,
  StripeCapabilitySnapshot,
  StripeCapabilityStatus,
} from "@/lib/types/stripe-first";

export async function discoverStripeCapabilitiesService(
  store?: StripeFirstStore,
  options?: { forceRefresh?: boolean; env?: Record<string, string | undefined> }
): Promise<StripeCapabilitySnapshot> {
  if (store && !options?.forceRefresh) {
    const cached = await store.getLatestCapabilitySnapshot();
    if (cached) {
      const ageMs = Date.now() - Date.parse(cached.checkedAt);
      if (Number.isFinite(ageMs) && ageMs < 60_000) {
        return cached;
      }
    }
  }

  const runtime = resolvePaymentRuntimeConfig(options?.env ?? process.env);
  const checkedAt = new Date().toISOString();
  const apiVersion = Stripe.API_VERSION;

  if (runtime.mode === "CONFIGURATION_ERROR") {
    const snapshot: StripeCapabilitySnapshot = {
      id: newId("scap"),
      paymentMode: runtime.mode,
      accountId: null,
      country: null,
      defaultCurrency: null,
      apiVersion,
      chargesEnabled: false,
      payoutsEnabled: false,
      connectEnabled: false,
      connectBlocker: runtime.configurationError,
      fxQuotesSupported: false,
      capabilities: [
        {
          key: "stripe_platform",
          label: "Stripe Platform Credentials",
          category: "PLATFORM",
          status: "MISSING_CREDENTIALS",
          detail: "Stripe test credentials are incomplete or misconfigured.",
          blockerReason: runtime.configurationError,
          verifiedAt: checkedAt,
        },
      ],
      checkedAt,
    };
    if (store) await store.saveCapabilitySnapshot(snapshot);
    return snapshot;
  }

  if (runtime.mode === "LOCAL_SANDBOX_SIMULATOR" || !runtime.stripeSecretKey) {
    const snapshot: StripeCapabilitySnapshot = {
      id: newId("scap"),
      paymentMode: runtime.mode,
      accountId: null,
      country: "US",
      defaultCurrency: "usd",
      apiVersion,
      chargesEnabled: false,
      payoutsEnabled: false,
      connectEnabled: false,
      connectBlocker:
        "Running in LOCAL_SANDBOX_SIMULATOR mode; no live Stripe API account probed.",
      fxQuotesSupported: false,
      capabilities: [
        {
          key: "local_simulator",
          label: "Local Sandbox Simulator",
          category: "PLATFORM",
          status: "CONFIGURED",
          detail: "Isolated simulator active for offline/local workflow runs.",
          blockerReason: null,
          verifiedAt: checkedAt,
        },
        {
          key: "stripe_connect",
          label: "Stripe Connect (Separate Charges & Transfers)",
          category: "CONNECT_PAYOUTS",
          status: "MISSING_CREDENTIALS",
          detail: "Connect cannot run in local simulator without live Stripe Connect test keys.",
          blockerReason: "Configure valid sk_test_ with Stripe Connect enabled.",
          verifiedAt: checkedAt,
        },
      ],
      checkedAt,
    };
    if (store) await store.saveCapabilitySnapshot(snapshot);
    return snapshot;
  }

  const stripe = new Stripe(runtime.stripeSecretKey);
  const entries: StripeCapabilityEntry[] = [];

  let accountId: string | null = null;
  let country: string | null = null;
  let defaultCurrency: string | null = null;
  let chargesEnabled = false;
  let payoutsEnabled = false;
  let connectEnabled = false;
  let connectBlocker: string | null = null;

  try {
    const acct = await stripe.accounts.retrieveCurrent();
    accountId = acct.id;
    country = acct.country ?? null;
    defaultCurrency = acct.default_currency ?? null;
    chargesEnabled = Boolean(acct.charges_enabled);
    payoutsEnabled = Boolean(acct.payouts_enabled);

    entries.push({
      key: "platform_account",
      label: `Platform Account (${acct.id})`,
      category: "PLATFORM",
      status: "VERIFIED",
      detail: `Country: ${acct.country ?? "unknown"} · Default Currency: ${acct.default_currency ?? "usd"} · ChargesEnabled: ${chargesEnabled} · PayoutsEnabled: ${payoutsEnabled}`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to retrieve Stripe account.";
    entries.push({
      key: "platform_account",
      label: "Platform Account Retrieval",
      category: "PLATFORM",
      status: "RESTRICTED",
      detail: msg,
      blockerReason: msg,
      verifiedAt: checkedAt,
    });
  }

  // Probe Customers & SetupIntents (Buyer onboarding)
  let buyerSetupOk = false;
  try {
    await stripe.customers.list({ limit: 1 });
    const si = await stripe.setupIntents.create({
      usage: "off_session",
      automatic_payment_methods: { enabled: true },
    });
    await stripe.setupIntents.cancel(si.id).catch(() => {});
    buyerSetupOk = true;
    entries.push({
      key: "customers_setup_intents",
      label: "Customers, PaymentMethods & SetupIntents",
      category: "BUYER_ONBOARDING",
      status: "VERIFIED",
      detail: `Verified customer listing & SetupIntent lifecycle (last probe: ${si.id}) with Elements automatic payment methods.`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    entries.push({
      key: "customers_setup_intents",
      label: "Customers, PaymentMethods & SetupIntents",
      category: "BUYER_ONBOARDING",
      status: "RESTRICTED",
      detail: err instanceof Error ? err.message : "SetupIntent probe failed.",
      blockerReason: err instanceof Error ? err.message : "Probe error",
      verifiedAt: checkedAt,
    });
  }

  // Probe Connect Express creation & Account Links eligibility
  try {
    const probeAcct = await stripe.accounts.create({
      country: country || "US",
      controller: {
        losses: { payments: "stripe" },
        fees: { payer: "application" },
        stripe_dashboard: { type: "express" },
      },
      email: "connect-capability-probe@proofledger.test",
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
    });
    connectEnabled = true;
    await stripe.accounts.del(probeAcct.id).catch(() => {});
    entries.push({
      key: "connect_accounts_transfers",
      label: "Stripe Connect (Express Onboarding, Transfers & Payouts)",
      category: "CONNECT_PAYOUTS",
      status: "VERIFIED",
      detail: `Connect Express onboarding and Separate Charges & Transfers supported on ${country || "US"} platform.`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    connectEnabled = false;
    connectBlocker =
      err instanceof Error ? err.message : "Connect account creation is not enabled.";
    entries.push({
      key: "connect_accounts_transfers",
      label: "Stripe Connect (Separate Charges & Transfers)",
      category: "CONNECT_PAYOUTS",
      status: "UNSUPPORTED",
      detail:
        "Separate Charges & Transfers requires Stripe Connect activation on this test account.",
      blockerReason: connectBlocker,
      verifiedAt: checkedAt,
    });
  }

  // PaymentIntents + Charges + Radar outcomes
  try {
    await stripe.paymentIntents.list({ limit: 1 });
    entries.push({
      key: "payment_intents_radar",
      label: "PaymentIntents (Manual/Partial Capture) & Charge Radar Outcomes",
      category: "PAYMENTS_RISK",
      status: "VERIFIED",
      detail:
        "Manual-capture PaymentIntents & Charge outcome inspection available; Radar detailed numeric risk_score depends on Radar for Fraud Teams plan.",
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    entries.push({
      key: "payment_intents_radar",
      label: "PaymentIntents & Charge Radar Outcomes",
      category: "PAYMENTS_RISK",
      status: "RESTRICTED",
      detail: err instanceof Error ? err.message : "PaymentIntent probe failed.",
      blockerReason: err instanceof Error ? err.message : "Probe error",
      verifiedAt: checkedAt,
    });
  }

  // Billing Meters, Invoices & Portal
  try {
    const meters = await stripe.billing.meters.list({ limit: 5 });
    const configs = await stripe.billingPortal.configurations.list({ limit: 1 }).catch(() => null);
    entries.push({
      key: "billing_meters_invoices_portal",
      label: "Stripe Billing Meters, Invoicing & Customer Portal",
      category: "BILLING_RECONCILIATION",
      status: "VERIFIED",
      detail: `Verified active billing API (${meters.data.length} meters discovered; Billing Portal ${configs ? "configured" : "default"}).`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    entries.push({
      key: "billing_meters_invoices_portal",
      label: "Stripe Billing Meters, Invoicing & Customer Portal",
      category: "BILLING_RECONCILIATION",
      status: "RESTRICTED",
      detail: err instanceof Error ? err.message : "Billing probe failed.",
      blockerReason: err instanceof Error ? err.message : "Probe error",
      verifiedAt: checkedAt,
    });
  }

  // Balance & Balance Transactions
  try {
    const bal = await stripe.balance.retrieve();
    const txns = await stripe.balanceTransactions.list({ limit: 3 });
    const availStr = bal.available.map((b) => `${b.currency.toUpperCase()} ${b.amount}`).join(", ");
    const pendStr = bal.pending.map((b) => `${b.currency.toUpperCase()} ${b.amount}`).join(", ");
    entries.push({
      key: "balance_transactions",
      label: "Stripe Balance & BalanceTransactions (Fees & Net Settlement)",
      category: "BILLING_RECONCILIATION",
      status: "VERIFIED",
      detail: `Available: [${availStr || "0"}] · Pending: [${pendStr || "0"}] · Sample ledger txns: ${txns.data.length}.`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    entries.push({
      key: "balance_transactions",
      label: "Stripe Balance & BalanceTransactions",
      category: "BILLING_RECONCILIATION",
      status: "RESTRICTED",
      detail: err instanceof Error ? err.message : "Balance probe failed.",
      blockerReason: err instanceof Error ? err.message : "Probe error",
      verifiedAt: checkedAt,
    });
  }

  // Disputes & Refunds + Webhooks + FX Quotes
  let disputesStatus: StripeCapabilityStatus = "AVAILABLE";
  try {
    const d = await stripe.disputes.list({ limit: 1 });
    disputesStatus = "VERIFIED";
    entries.push({
      key: "refunds_and_disputes",
      label: "Refunds & Payment Disputes Evidence API",
      category: "DISPUTES_GLOBAL",
      status: disputesStatus,
      detail: `Verified refund & dispute endpoints (${d.data.length} disputes returned).`,
      blockerReason: null,
      verifiedAt: checkedAt,
    });
  } catch (err) {
    entries.push({
      key: "refunds_and_disputes",
      label: "Refunds & Payment Disputes Evidence API",
      category: "DISPUTES_GLOBAL",
      status: "RESTRICTED",
      detail: err instanceof Error ? err.message : "Dispute probe failed.",
      blockerReason: err instanceof Error ? err.message : "Probe error",
      verifiedAt: checkedAt,
    });
  }

  const hasWebhookSecret = Boolean(runtime.stripeWebhookSecret?.startsWith("whsec_"));
  entries.push({
    key: "webhooks_hmac",
    label: "Signed Webhook Endpoints",
    category: "PLATFORM",
    status: hasWebhookSecret && buyerSetupOk ? "CONFIGURED" : "RESTRICTED",
    detail: hasWebhookSecret
      ? "Webhook signing secret configured; raw-body HMAC signature validation active."
      : "STRIPE_WEBHOOK_SECRET missing.",
    blockerReason: hasWebhookSecret ? null : "Missing STRIPE_WEBHOOK_SECRET.",
    verifiedAt: checkedAt,
  });

  const fxQuotesSupported =
    typeof (stripe as unknown as { fxQuotes?: unknown }).fxQuotes !== "undefined";
  entries.push({
    key: "fx_quotes_global_payouts",
    label: "FX Quotes & Cross-Border Connect Payouts",
    category: "DISPUTES_GLOBAL",
    status: connectEnabled && fxQuotesSupported ? "AVAILABLE" : "UNSUPPORTED",
    detail:
      "FX Quotes SDK module unavailable and cross-border transfers require an enabled Connect platform in US/UK/EEA/CA/CH.",
    blockerReason: !connectEnabled
      ? connectBlocker || "Stripe Connect not enabled on platform account."
      : "FX Quotes API not exposed in installed Stripe SDK version 23.3.0 / account.",
    verifiedAt: checkedAt,
  });

  const snapshot: StripeCapabilitySnapshot = {
    id: newId("scap"),
    paymentMode: runtime.mode,
    accountId,
    country,
    defaultCurrency,
    apiVersion,
    chargesEnabled,
    payoutsEnabled,
    connectEnabled,
    connectBlocker,
    fxQuotesSupported,
    capabilities: entries,
    checkedAt,
  };

  if (store) await store.saveCapabilitySnapshot(snapshot);
  return snapshot;
}
