import { DomainError } from "@/lib/types/domain";

export type PaymentRuntimeMode =
  | "STRIPE_TEST_SANDBOX"
  | "LOCAL_SANDBOX_SIMULATOR"
  | "CONFIGURATION_ERROR";

export interface PaymentRuntimeConfig {
  mode: PaymentRuntimeMode;
  stripeSecretKey: string | null;
  stripePublishableKey: string | null;
  stripeWebhookSecret: string | null;
  simulatorWebhookSecret: string | null;
  configurationError: string | null;
  environmentBanner: string;
}

export function resolvePaymentRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): PaymentRuntimeConfig {
  const secretKey = env.STRIPE_SECRET_KEY?.trim() || "";
  const publishableKey = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || "";
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  const simulatorFlag = env.ENABLE_LOCAL_PAYMENT_SIMULATOR?.trim().toLowerCase();
  const nodeEnv = env.NODE_ENV || "development";

  const hasAnyStripeKey = Boolean(secretKey || publishableKey || webhookSecret);

  if (hasAnyStripeKey) {
    // Reject live-mode credentials immediately (sandbox/hackathon only)
    if (
      secretKey.startsWith("sk_live_") ||
      secretKey.startsWith("rk_live_") ||
      publishableKey.startsWith("pk_live_")
    ) {
      return {
        mode: "CONFIGURATION_ERROR",
        stripeSecretKey: null,
        stripePublishableKey: null,
        stripeWebhookSecret: null,
        simulatorWebhookSecret: null,
        configurationError:
          "Live-mode Stripe credentials (sk_live_/pk_live_) are rejected in ProofLedger Hackathon MVP. Supply Stripe test-mode keys (sk_test_/pk_test_).",
        environmentBanner: "STRIPE CONFIGURATION ERROR — LIVE KEYS REJECTED",
      };
    }

    const missing: string[] = [];
    if (!secretKey) missing.push("STRIPE_SECRET_KEY");
    if (!publishableKey) missing.push("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY");
    if (!webhookSecret) missing.push("STRIPE_WEBHOOK_SECRET");

    if (missing.length > 0) {
      return {
        mode: "CONFIGURATION_ERROR",
        stripeSecretKey: null,
        stripePublishableKey: null,
        stripeWebhookSecret: null,
        simulatorWebhookSecret: null,
        configurationError: `Partial Stripe configuration detected (missing: ${missing.join(", ")}). Failing closed instead of silently activating simulation.`,
        environmentBanner: "STRIPE CONFIGURATION ERROR — PARTIAL CREDENTIALS",
      };
    }

    if (
      !(secretKey.startsWith("sk_test_") || secretKey.startsWith("rk_test_")) ||
      !publishableKey.startsWith("pk_test_") ||
      !webhookSecret.startsWith("whsec_")
    ) {
      return {
        mode: "CONFIGURATION_ERROR",
        stripeSecretKey: null,
        stripePublishableKey: null,
        stripeWebhookSecret: null,
        simulatorWebhookSecret: null,
        configurationError:
          "Invalid Stripe test-mode credential format. Expected sk_test_/rk_test_, pk_test_, and whsec_.",
        environmentBanner: "STRIPE CONFIGURATION ERROR — INVALID CREDENTIALS",
      };
    }

    return {
      mode: "STRIPE_TEST_SANDBOX",
      stripeSecretKey: secretKey,
      stripePublishableKey: publishableKey,
      stripeWebhookSecret: webhookSecret,
      simulatorWebhookSecret: null,
      configurationError: null,
      environmentBanner: "STRIPE TEST SANDBOX — REAL TEST-MODE API",
    };
  }

  // No Stripe keys supplied: allow simulator ONLY when explicitly enabled in non-production
  if (nodeEnv !== "production" && simulatorFlag === "true") {
    const simWebhookSecret =
      env.PROOFLEDGER_SIMULATOR_WEBHOOK_SECRET?.trim() ||
      "whsec_proofledger_local_simulator_secret_v1";
    return {
      mode: "LOCAL_SANDBOX_SIMULATOR",
      stripeSecretKey: null,
      stripePublishableKey: null,
      stripeWebhookSecret: null,
      simulatorWebhookSecret: simWebhookSecret,
      configurationError: null,
      environmentBanner: "LOCAL SANDBOX SIMULATOR — NO REAL STRIPE TRANSACTION",
    };
  }

  return {
    mode: "CONFIGURATION_ERROR",
    stripeSecretKey: null,
    stripePublishableKey: null,
    stripeWebhookSecret: null,
    simulatorWebhookSecret: null,
    configurationError:
      nodeEnv === "production"
        ? "Stripe test-mode credentials are required in production; Local Sandbox Simulator is disabled."
        : "Neither Stripe sandbox keys nor ENABLE_LOCAL_PAYMENT_SIMULATOR=true are configured.",
    environmentBanner: "PAYMENT GATEWAY UNCONFIGURED — PAYMENTS DISABLED",
  };
}

export function getSessionSecret(
  env: Record<string, string | undefined> = process.env
): string {
  const configured = env.PROOFLEDGER_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (env.NODE_ENV === "production") {
    throw new DomainError(
      "SESSION_SECRET_MISSING",
      500,
      "PROOFLEDGER_SESSION_SECRET must be set with >= 16 characters in production."
    );
  }
  return "proofledger_dev_session_secret_fallback_2026";
}

export function isDemoRoleSwitchAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.ALLOW_DEMO_ROLE_SWITCH === "false") {
    return false;
  }
  if (env.NODE_ENV === "production") {
    return env.ALLOW_DEMO_MODE === "true";
  }
  return env.ALLOW_DEMO_MODE !== "false";
}

export function assertPersistentRuntimeSafe(
  env: Record<string, string | undefined> = process.env
): void {
  const dbPath = env.PROOFLEDGER_DB_PATH?.trim() || ".data/proofledger.sqlite";
  if (env.VERCEL && dbPath !== ":memory:" && !env.DATABASE_URL) {
    throw new DomainError(
      "UNSUPPORTED_EPHEMERAL_SQLITE_DEPLOYMENT",
      500,
      "Persistent SQLite must not be deployed on ephemeral Vercel serverless storage without a persistent Node.js host or configured PostgreSQL runtime adapter."
    );
  }
}
