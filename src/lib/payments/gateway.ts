import Stripe from "stripe";
import { resolvePaymentRuntimeConfig, type PaymentRuntimeConfig } from "@/lib/config/env";
import { newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository, SimulatedIntentRow } from "@/lib/db/repository";
import { DomainError, type PaymentGatewayKind } from "@/lib/types/domain";

export interface GatewayPaymentIntent {
  id: string;
  gateway: PaymentGatewayKind;
  amountMinor: number;
  amountCapturableMinor: number;
  amountReceivedMinor: number;
  currency: string;
  status: string;
  clientSecret: string;
  expiresAt: string | null;
  livemode: boolean;
  metadata: Record<string, string>;
}

export interface VerifiedWebhookEvent {
  id: string;
  type: string;
  livemode: boolean;
  paymentIntentId: string | null;
  objectId?: string | null;
  invoiceId?: string | null;
  subscriptionId?: string | null;
  chargeId?: string | null;
  customerId?: string | null;
  accountId?: string | null;
  transferId?: string | null;
  payoutId?: string | null;
  chargesEnabled?: boolean | null;
  transfersCapabilityActive?: boolean | null;
  amountCapturableMinor: number | null;
  amountReceivedMinor: number | null;
  amountDueMinor?: number | null;
  amountPaidMinor?: number | null;
  amountRefundedMinor?: number | null;
  hostedInvoiceUrl?: string | null;
  invoicePdfUrl?: string | null;
  currency: string | null;
  status: string | null;
  metadata: Record<string, string>;
}

function intOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isInteger(val) ? val : null;
}

function mapWebhookObject(event: Stripe.Event): VerifiedWebhookEvent {
  const obj = event.data.object as unknown as Record<string, unknown>;
  const objectId = typeof obj.id === "string" ? obj.id : null;
  const parent =
    obj.parent && typeof obj.parent === "object"
      ? (obj.parent as Record<string, unknown>)
      : null;
  const subDetails =
    parent?.subscription_details && typeof parent.subscription_details === "object"
      ? (parent.subscription_details as Record<string, unknown>)
      : null;

  const paymentIntentId = event.type.startsWith("payment_intent.")
    ? objectId
    : typeof obj.payment_intent === "string"
      ? obj.payment_intent
      : null;

  const subscriptionId = event.type.startsWith("customer.subscription.")
    ? objectId
    : typeof obj.subscription === "string"
      ? obj.subscription
      : typeof subDetails?.subscription === "string"
        ? subDetails.subscription
        : null;

  const capabilities =
    obj.capabilities && typeof obj.capabilities === "object"
      ? (obj.capabilities as Record<string, unknown>)
      : null;

  const baseMetadata =
    obj.metadata && typeof obj.metadata === "object"
      ? (obj.metadata as Record<string, string>)
      : {};
  const subMeta =
    subDetails?.metadata && typeof subDetails.metadata === "object"
      ? (subDetails.metadata as Record<string, string>)
      : {};

  return {
    id: event.id,
    type: event.type,
    livemode: event.livemode,
    paymentIntentId,
    objectId,
    invoiceId: event.type.startsWith("invoice.")
      ? objectId
      : typeof obj.invoice === "string"
        ? obj.invoice
        : null,
    subscriptionId,
    chargeId: event.type.startsWith("charge.") ? objectId : null,
    customerId: typeof obj.customer === "string" ? obj.customer : null,
    accountId:
      event.type === "account.updated"
        ? objectId
        : typeof event.account === "string"
          ? event.account
          : null,
    transferId: event.type.startsWith("transfer.") ? objectId : null,
    payoutId: event.type.startsWith("payout.") ? objectId : null,
    chargesEnabled:
      typeof obj.charges_enabled === "boolean" ? obj.charges_enabled : null,
    transfersCapabilityActive:
      capabilities?.transfers === "active"
        ? true
        : typeof capabilities?.transfers === "string"
          ? false
          : null,
    amountCapturableMinor: intOrNull(obj.amount_capturable),
    amountReceivedMinor: intOrNull(obj.amount_received),
    amountDueMinor: intOrNull(obj.amount_due),
    amountPaidMinor: intOrNull(obj.amount_paid),
    amountRefundedMinor: intOrNull(obj.amount_refunded),
    hostedInvoiceUrl:
      typeof obj.hosted_invoice_url === "string" ? obj.hosted_invoice_url : null,
    invoicePdfUrl: typeof obj.invoice_pdf === "string" ? obj.invoice_pdf : null,
    currency: typeof obj.currency === "string" ? obj.currency : null,
    status: typeof obj.status === "string" ? obj.status : null,
    metadata: { ...subMeta, ...baseMetadata },
  };
}

export interface PaymentGateway {
  readonly kind: PaymentGatewayKind;
  createManualAuthIntent(params: {
    contractId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<GatewayPaymentIntent>;

  retrieveIntent(paymentIntentId: string): Promise<GatewayPaymentIntent>;

  captureIntent(params: {
    paymentIntentId: string;
    amountToCaptureMinor: number;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent>;

  cancelIntent(params: {
    paymentIntentId: string;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent>;

  verifyAndConstructWebhookEvent(
    rawBody: string,
    signatureHeader: string
  ): VerifiedWebhookEvent;

  confirmSimulatorIntent?(params: {
    paymentIntentId: string;
    outcome?: "SUCCEEDED_AUTH" | "CARD_DECLINED" | "EXPIRED" | "CANCELLED";
  }): Promise<GatewayPaymentIntent>;
}

function mapStripeIntent(pi: Stripe.PaymentIntent): GatewayPaymentIntent {
  return {
    id: pi.id,
    gateway: "STRIPE_SANDBOX",
    amountMinor: pi.amount,
    amountCapturableMinor: pi.amount_capturable ?? 0,
    amountReceivedMinor: pi.amount_received ?? 0,
    currency: pi.currency,
    status: pi.status,
    clientSecret: pi.client_secret || "",
    expiresAt: null,
    livemode: pi.livemode,
    metadata: (pi.metadata || {}) as Record<string, string>,
  };
}

export class StripeSandboxGateway implements PaymentGateway {
  readonly kind: PaymentGatewayKind = "STRIPE_SANDBOX";
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;

  constructor(secretKey: string, webhookSecret: string) {
    if (secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_")) {
      throw new DomainError(
        "LIVEMODE_REJECTED",
        500,
        "Live-mode Stripe keys are strictly rejected in ProofLedger."
      );
    }
    this.stripe = new Stripe(secretKey);
    this.webhookSecret = webhookSecret;
  }

  async createManualAuthIntent(params: {
    contractId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<GatewayPaymentIntent> {
    const pi = await this.stripe.paymentIntents.create(
      {
        amount: params.amountMinor,
        currency: params.currency,
        capture_method: "manual",
        automatic_payment_methods: {
          enabled: true,
          allow_redirects: "never",
        },
        metadata: {
          ...params.metadata,
          contractId: params.contractId,
          proofledgerGateway: "STRIPE_SANDBOX",
        },
      },
      { idempotencyKey: params.idempotencyKey }
    );
    if (pi.livemode) {
      throw new DomainError("LIVEMODE_REJECTED", 400, "Live-mode PaymentIntent rejected.");
    }
    return mapStripeIntent(pi);
  }

  async retrieveIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    const pi = await this.stripe.paymentIntents.retrieve(paymentIntentId);
    if (pi.livemode) {
      throw new DomainError("LIVEMODE_REJECTED", 400, "Live-mode PaymentIntent rejected.");
    }
    return mapStripeIntent(pi);
  }

  async captureIntent(params: {
    paymentIntentId: string;
    amountToCaptureMinor: number;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent> {
    const pi = await this.stripe.paymentIntents.capture(
      params.paymentIntentId,
      { amount_to_capture: params.amountToCaptureMinor },
      { idempotencyKey: params.idempotencyKey }
    );
    if (pi.livemode) {
      throw new DomainError("LIVEMODE_REJECTED", 400, "Live-mode PaymentIntent rejected.");
    }
    return mapStripeIntent(pi);
  }

  async cancelIntent(params: {
    paymentIntentId: string;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent> {
    const pi = await this.stripe.paymentIntents.cancel(
      params.paymentIntentId,
      { cancellation_reason: "abandoned" },
      { idempotencyKey: params.idempotencyKey }
    );
    if (pi.livemode) {
      throw new DomainError("LIVEMODE_REJECTED", 400, "Live-mode PaymentIntent rejected.");
    }
    return mapStripeIntent(pi);
  }

  verifyAndConstructWebhookEvent(
    rawBody: string,
    signatureHeader: string
  ): VerifiedWebhookEvent {
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        rawBody,
        signatureHeader,
        this.webhookSecret
      );
    } catch (err) {
      throw new DomainError(
        "INVALID_WEBHOOK_SIGNATURE",
        400,
        `Stripe webhook signature verification failed: ${
          err instanceof Error ? err.message : "unknown error"
        }`
      );
    }

    if (event.livemode) {
      throw new DomainError(
        "LIVEMODE_WEBHOOK_REJECTED",
        400,
        "Live-mode Stripe webhook events are rejected in ProofLedger sandbox."
      );
    }

    return mapWebhookObject(event);
  }
}

export class LocalSandboxSimulatorGateway implements PaymentGateway {
  readonly kind: PaymentGatewayKind = "LOCAL_SIMULATOR";
  private readonly cryptoStripe = new Stripe("sk_test_simulator_placeholder_key");

  constructor(
    private readonly repo: ProofLedgerRepository,
    private readonly webhookSecret: string
  ) {}

  private mapSim(row: SimulatedIntentRow): GatewayPaymentIntent {
    return {
      id: row.id,
      gateway: "LOCAL_SIMULATOR",
      amountMinor: row.amountMinor,
      amountCapturableMinor: row.amountCapturableMinor,
      amountReceivedMinor: row.amountReceivedMinor,
      currency: row.currency,
      status: row.status,
      clientSecret: row.clientSecret,
      expiresAt: row.expiresAt,
      livemode: false,
      metadata: row.metadata,
    };
  }

  async createManualAuthIntent(params: {
    contractId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<GatewayPaymentIntent> {
    const id = newId("pi_sim");
    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const saved = await this.repo.upsertSimulatedIntent({
      id,
      contractId: params.contractId,
      amountMinor: params.amountMinor,
      amountCapturableMinor: 0,
      amountReceivedMinor: 0,
      currency: params.currency,
      captureMethod: "manual",
      status: "requires_payment_method",
      clientSecret: `${id}_secret_sim`,
      expiresAt: expires.toISOString(),
      metadata: {
        ...params.metadata,
        contractId: params.contractId,
        proofledgerGateway: "LOCAL_SIMULATOR",
      },
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    return this.mapSim(saved);
  }

  async confirmSimulatorIntent(params: {
    paymentIntentId: string;
    outcome?: "SUCCEEDED_AUTH" | "CARD_DECLINED" | "EXPIRED" | "CANCELLED";
  }): Promise<GatewayPaymentIntent> {
    const row = await this.repo.getSimulatedIntent(params.paymentIntentId);
    if (!row) {
      throw new DomainError(
        "SIMULATED_INTENT_NOT_FOUND",
        404,
        `Simulated PaymentIntent ${params.paymentIntentId} not found.`
      );
    }

    const outcome = params.outcome ?? "SUCCEEDED_AUTH";
    const nowIso = new Date().toISOString();

    if (outcome === "CARD_DECLINED") {
      throw new DomainError(
        "CARD_DECLINED",
        402,
        "Simulated sandbox card declined (insufficient_funds)."
      );
    }
    if (outcome === "CANCELLED") {
      const updated = await this.repo.upsertSimulatedIntent({
        ...row,
        status: "canceled",
        amountCapturableMinor: 0,
        updatedAt: nowIso,
      });
      return this.mapSim(updated);
    }

    const expiresAt =
      outcome === "EXPIRED"
        ? new Date(Date.now() - 60_000).toISOString()
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const updated = await this.repo.upsertSimulatedIntent({
      ...row,
      status: "requires_capture",
      amountCapturableMinor: row.amountMinor,
      expiresAt,
      updatedAt: nowIso,
    });
    return this.mapSim(updated);
  }

  async retrieveIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    const row = await this.repo.getSimulatedIntent(paymentIntentId);
    if (!row) {
      throw new DomainError(
        "SIMULATED_INTENT_NOT_FOUND",
        404,
        `Simulated PaymentIntent ${paymentIntentId} not found.`
      );
    }
    if (row.status === "requires_capture" && Date.parse(row.expiresAt) < Date.now()) {
      const expired = await this.repo.upsertSimulatedIntent({
        ...row,
        status: "canceled",
        amountCapturableMinor: 0,
        updatedAt: new Date().toISOString(),
      });
      return this.mapSim(expired);
    }
    return this.mapSim(row);
  }

  async captureIntent(params: {
    paymentIntentId: string;
    amountToCaptureMinor: number;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent> {
    const row = await this.repo.getSimulatedIntent(params.paymentIntentId);
    if (!row) {
      throw new DomainError(
        "SIMULATED_INTENT_NOT_FOUND",
        404,
        `Simulated PaymentIntent ${params.paymentIntentId} not found.`
      );
    }
    if (Date.parse(row.expiresAt) < Date.now()) {
      await this.repo.upsertSimulatedIntent({
        ...row,
        status: "canceled",
        amountCapturableMinor: 0,
        updatedAt: new Date().toISOString(),
      });
      throw new DomainError(
        "AUTHORISATION_EXPIRED",
        409,
        "Simulated PaymentIntent authorisation has expired and requires reauthorisation."
      );
    }
    if (row.status !== "requires_capture") {
      throw new DomainError(
        "INTENT_NOT_CAPTURABLE",
        409,
        `Simulated PaymentIntent is in status ${row.status}, not requires_capture.`
      );
    }
    if (params.amountToCaptureMinor > row.amountCapturableMinor) {
      throw new DomainError(
        "OVERCAPTURE_REJECTED",
        400,
        `Requested capture (${params.amountToCaptureMinor}) exceeds capturable (${row.amountCapturableMinor}).`
      );
    }
    if (params.amountToCaptureMinor < 50) {
      throw new DomainError(
        "AMOUNT_TOO_SMALL",
        400,
        `Capture amount ${params.amountToCaptureMinor} cents is below USD 50 cent minimum.`
      );
    }

    const updated = await this.repo.upsertSimulatedIntent({
      ...row,
      status: "succeeded",
      amountCapturableMinor: 0,
      amountReceivedMinor: params.amountToCaptureMinor,
      updatedAt: new Date().toISOString(),
    });
    return this.mapSim(updated);
  }

  async cancelIntent(params: {
    paymentIntentId: string;
    idempotencyKey: string;
  }): Promise<GatewayPaymentIntent> {
    const row = await this.repo.getSimulatedIntent(params.paymentIntentId);
    if (!row) {
      throw new DomainError(
        "SIMULATED_INTENT_NOT_FOUND",
        404,
        `Simulated PaymentIntent ${params.paymentIntentId} not found.`
      );
    }
    const updated = await this.repo.upsertSimulatedIntent({
      ...row,
      status: "canceled",
      amountCapturableMinor: 0,
      updatedAt: new Date().toISOString(),
    });
    return this.mapSim(updated);
  }

  verifyAndConstructWebhookEvent(
    rawBody: string,
    signatureHeader: string
  ): VerifiedWebhookEvent {
    let event: Stripe.Event;
    try {
      event = this.cryptoStripe.webhooks.constructEvent(
        rawBody,
        signatureHeader,
        this.webhookSecret
      );
    } catch (err) {
      throw new DomainError(
        "INVALID_WEBHOOK_SIGNATURE",
        400,
        `Webhook signature verification failed: ${
          err instanceof Error ? err.message : "unknown error"
        }`
      );
    }

    if (event.livemode) {
      throw new DomainError(
        "LIVEMODE_WEBHOOK_REJECTED",
        400,
        "Live-mode webhook events are rejected."
      );
    }

    return mapWebhookObject(event);
  }
}

export function resolvePaymentGateway(
  repo: ProofLedgerRepository,
  runtimeConfig: PaymentRuntimeConfig = resolvePaymentRuntimeConfig()
): PaymentGateway {
  if (runtimeConfig.mode === "STRIPE_TEST_SANDBOX") {
    return new StripeSandboxGateway(
      runtimeConfig.stripeSecretKey!,
      runtimeConfig.stripeWebhookSecret!
    );
  }
  if (runtimeConfig.mode === "LOCAL_SANDBOX_SIMULATOR") {
    return new LocalSandboxSimulatorGateway(repo, runtimeConfig.simulatorWebhookSecret!);
  }
  throw new DomainError(
    "PAYMENT_CONFIGURATION_ERROR",
    500,
    runtimeConfig.configurationError || "Payment gateway is not configured."
  );
}
