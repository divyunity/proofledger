import Stripe from "stripe";
import { canonicalHash, newId } from "@/lib/crypto/hash";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { ensureContractV2Metadata } from "@/lib/domain/negotiation";
import { withEntityLock } from "@/lib/payments/locks";
import { DomainError, type SessionActor } from "@/lib/types/domain";

function requireRealStripeClient(): Stripe {
  const cfg = resolvePaymentRuntimeConfig();
  if (cfg.mode !== "STRIPE_TEST_SANDBOX" || !cfg.stripeSecretKey) {
    throw new DomainError(
      "STRIPE_SANDBOX_REQUIRED",
      400,
      "Stripe Billing Meters, Subscriptions, and Invoices require active STRIPE_TEST_SANDBOX keys."
    );
  }
  return new Stripe(cfg.stripeSecretKey);
}

export async function provisionMeteredBillingForContractService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  contractId: string
) {
  return withEntityLock(`billing:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot provision Stripe billing on non-demo contracts."
      );
    }
    if (
      actor.role !== "BUYER" ||
      (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId)
    ) {
      throw new DomainError(
        "FORBIDDEN_BILLING_SETUP",
        403,
        "Only contract Buyer may provision Stripe Billing."
      );
    }
    if (contract.settlementMode !== "METERED_BILLING") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        `Contract settlement mode is locked to ${contract.settlementMode}; Stripe Billing Meters require METERED_BILLING mode.`
      );
    }

    const meta = await ensureContractV2Metadata(v2, contract.id);
    if (meta.stripeSubscriptionId && meta.stripeMeterId) {
      return { metadata: meta, alreadyProvisioned: true };
    }

    const stripe = requireRealStripeClient();
    const buyerOrg = await v2.getOrganisationProfile(contract.buyerOrgId);

    let customerId = buyerOrg?.stripeCustomerId || meta.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create(
        {
          name: buyerOrg?.name || actor.displayName,
          email: actor.email,
          metadata: {
            organisationId: contract.buyerOrgId,
            proofledger: "v2",
          },
        },
        { idempotencyKey: `cust:${contract.buyerOrgId}` }
      );
      customerId = customer.id;
      await v2.updateOrganisationProfile({
        organisationId: contract.buyerOrgId,
        stripeCustomerId: customerId,
      });
    }

    const eventName = `proofledger_units_${contract.id.slice(-10)}`;
    const meter = await stripe.billing.meters.create(
      {
        display_name: `ProofLedger Accepted Units (${contract.id.slice(-8)})`,
        event_name: eventName,
        default_aggregation: { formula: "sum" },
        value_settings: { event_payload_key: "value" },
      },
      { idempotencyKey: `meter:${contract.id}` }
    );

    const product = await stripe.products.create(
      {
        name: `ProofLedger Verified Deliverables — ${contract.title}`,
        metadata: { contractId: contract.id },
      },
      { idempotencyKey: `prod:${contract.id}` }
    );

    const price = await stripe.prices.create(
      {
        product: product.id,
        currency: contract.currency,
        unit_amount: contract.unitPriceMinor,
        recurring: {
          interval: "month",
          meter: meter.id,
          usage_type: "metered",
        },
      },
      { idempotencyKey: `price:${contract.id}` }
    );

    const subscription = await stripe.subscriptions.create(
      {
        customer: customerId,
        items: [{ price: price.id }],
        collection_method: "send_invoice",
        days_until_due: 30,
        metadata: { contractId: contract.id },
      },
      { idempotencyKey: `sub:${contract.id}` }
    );

    const updatedMeta = await v2.upsertContractV2Metadata({
      ...meta,
      billingCadence: "RECURRING_USAGE",
      stripeCustomerId: customerId,
      stripeProductId: product.id,
      stripePriceId: price.id,
      stripeMeterId: meter.id,
      stripeMeterEventName: eventName,
      stripeSubscriptionId: subscription.id,
    });

    // Keep contracts.stripe_payment_intent_id null on metered subscriptions so PI-only APIs never misread sub_ as pi_
    if (contract.status === "AWAITING_AUTHORISATION" || contract.status === "DRAFT") {
      await repo.updateContractAuthState({
        contractId: contract.id,
        status: "AUTHORISED",
        stripePaymentIntentId: null,
        authorisedAmountMinor: contract.maximumAmountMinor,
        paymentGateway: "STRIPE_SANDBOX",
        actor: { id: actor.userId, role: actor.role },
        eventType: "STRIPE_BILLING_PROVISIONED",
        auditPayload: {
          customerId,
          meterId: meter.id,
          priceId: price.id,
          subscriptionId: subscription.id,
        },
      });
    } else {
      await repo.appendAuditEvent({
        contractId: contract.id,
        actorId: actor.userId,
        actorRole: actor.role,
        eventType: "STRIPE_BILLING_PROVISIONED",
        payload: {
          customerId,
          meterId: meter.id,
          priceId: price.id,
          subscriptionId: subscription.id,
        },
      });
    }

    return { metadata: updatedMeta, alreadyProvisioned: false };
  });
}

export async function reportAcceptedUnitsToBillingMeterService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  contractId: string
) {
  return withEntityLock(`billing:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot report usage on non-demo contracts."
      );
    }
    if (
      actor.role !== "BUYER" ||
      (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId)
    ) {
      throw new DomainError(
        "FORBIDDEN_METER_REPORT",
        403,
        "Only Buyer may report metered billing usage."
      );
    }

    if (contract.settlementMode !== "METERED_BILLING") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "Cannot report metered billing events on a contract locked to MANUAL_CAPTURE."
      );
    }

    const manualSettlements = (await repo.listSettlements(contract.id)).filter(
      (s) => s.settlementMode === "MANUAL_CAPTURE" && s.status !== "CANCELLED"
    );
    if (manualSettlements.length > 0) {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "Cannot report metered billing events when active MANUAL_CAPTURE settlements exist."
      );
    }

    const meta = await v2.getContractV2Metadata(contract.id);
    if (!meta?.stripeMeterEventName || !meta.stripeCustomerId) {
      throw new DomainError(
        "BILLING_NOT_PROVISIONED",
        409,
        "Provision Stripe Billing Meter & Subscription before reporting metered units."
      );
    }

    const activeAllocations = new Set(
      (await repo.listActiveAllocations(contract.id)).map((a) => a.billableIdentity)
    );
    const alreadyMetered = new Set(
      (await v2.listBillingUsageReports(contract.id)).map((u) => u.billableIdentity)
    );

    const eligibleReceipts = (await repo.listVerificationReceipts(contract.id, false)).filter(
      (r) =>
        r.isCurrent &&
        r.verdict === "ACCEPTED" &&
        !activeAllocations.has(r.billableIdentity) &&
        !alreadyMetered.has(r.billableIdentity)
    );

    if (eligibleReceipts.length === 0) {
      return { reportedCount: 0, totalAmountMinor: 0, meterEvents: [] };
    }

    const stripe = requireRealStripeClient();
    const snapshotId = newId("stl");
    const now = new Date().toISOString();
    const approvedAmountMinor = eligibleReceipts.reduce(
      (s, r) => s + r.billableAmountMinor,
      0
    );
    const batchIdentifier = `pbw_meter_${contract.id}_${eligibleReceipts
      .map((r) => r.id)
      .sort()[0]}`;

    // Lock billable identities atomically BEFORE sending external Stripe meter event
    await repo.createSettlementSnapshot({
      settlement: {
        id: snapshotId,
        contractId: contract.id,
        stripePaymentIntentId:
          meta.stripeSubscriptionId || meta.stripeMeterId || "metered_sub",
        paymentGateway: "STRIPE_SANDBOX",
        settlementMode: "METERED_BILLING",
        authorisedAmountMinor: contract.maximumAmountMinor,
        approvedAmountMinor,
        capturedAmountMinor: 0,
        currency: contract.currency,
        receiptSnapshotHash: canonicalHash(eligibleReceipts.map((r) => r.evidenceHash)),
        excludedUnresolvedCount: 0,
        unresolvedAcknowledged: true,
        status: "CAPTURE_PENDING",
        approvedBy: actor.userId,
        approvedAt: now,
        reconciledAt: null,
        createdAt: now,
      },
      items: eligibleReceipts.map((r) => ({
        id: newId("sit"),
        settlementId: snapshotId,
        verificationReceiptId: r.id,
        billableIdentity: r.billableIdentity,
        billableAmountMinor: r.billableAmountMinor,
      })),
      allocations: eligibleReceipts.map((r) => ({
        id: newId("alc"),
        contractId: contract.id,
        billableIdentity: r.billableIdentity,
        settlementId: snapshotId,
        verificationReceiptId: r.id,
        settlementMode: "METERED_BILLING",
        allocatedAmountMinor: r.billableAmountMinor,
        status: "LOCKED",
        createdAt: now,
      })),
      actor: { id: actor.userId, role: actor.role },
    });

    let meterEvent;
    try {
      meterEvent = await stripe.billing.meterEvents.create(
        {
          event_name: meta.stripeMeterEventName,
          identifier: batchIdentifier,
          payload: {
            stripe_customer_id: meta.stripeCustomerId,
            value: String(eligibleReceipts.length),
          },
        },
        { idempotencyKey: batchIdentifier }
      );
    } catch (err) {
      await repo.updateSettlementState({
        settlementId: snapshotId,
        status: "CANCELLED",
        releaseAllocations: true,
        actor: { id: actor.userId, role: actor.role },
        eventType: "METER_EVENT_FAILED_RELEASED",
        auditPayload: {
          settlementId: snapshotId,
          error: err instanceof Error ? err.message : "Stripe meter event creation failed",
        },
      });
      throw err;
    }

    for (const r of eligibleReceipts) {
      await v2.recordBillingUsageReport({
        contractId: contract.id,
        settlementId: snapshotId,
        verificationReceiptId: r.id,
        billableIdentity: r.billableIdentity,
        stripeMeterEventId: `${meterEvent.identifier}:${r.id}`,
        quantity: 1,
        unitPriceMinor: r.billableAmountMinor,
        status: "REPORTED",
      });
    }

    return {
      reportedCount: eligibleReceipts.length,
      totalAmountMinor: approvedAmountMinor,
      meterEventIdentifier: meterEvent.identifier,
      settlementId: snapshotId,
    };
  });
}

export async function generateUsageInvoiceService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  contractId: string
) {
  return withEntityLock(`billing:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot invoice non-demo contracts."
      );
    }
    if (
      actor.role !== "BUYER" ||
      (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId)
    ) {
      throw new DomainError("FORBIDDEN_INVOICE", 403, "Only Buyer may generate invoices.");
    }
    if (contract.settlementMode !== "METERED_BILLING") {
      throw new DomainError(
        "BILLING_MODE_EXCLUSIVITY_VIOLATION",
        409,
        "Only METERED_BILLING contracts support metered subscription invoicing."
      );
    }

    const meta = await v2.getContractV2Metadata(contract.id);
    if (!meta?.stripeCustomerId || !meta.stripeSubscriptionId || !meta.stripeMeterId) {
      throw new DomainError(
        "BILLING_NOT_PROVISIONED",
        409,
        "Stripe customer/meter/subscription not provisioned."
      );
    }

    const reports = (await v2.listBillingUsageReports(contract.id)).filter(
      (r) => r.status === "REPORTED"
    );
    const totalUnits = reports.reduce((s, r) => s + r.quantity, 0);
    const totalMinor = reports.reduce((s, r) => s + r.quantity * r.unitPriceMinor, 0);
    if (totalMinor < 50) {
      throw new DomainError(
        "SUB_MINIMUM_INVOICE",
        422,
        "Uninvoiced metered usage is below $0.50 USD minimum."
      );
    }

    const stripe = requireRealStripeClient();
    const batchKey = `sub_cycle_inv:${contract.id}:${reports.map((r) => r.id).sort()[0]}`;
    const coveredSettlementIds = Array.from(
      new Set(reports.map((r) => r.settlementId).filter(Boolean) as string[])
    );

    // Check upcoming invoice / Stripe Billing Meter aggregation before advancing billing cycle
    const sub = await stripe.subscriptions.retrieve(meta.stripeSubscriptionId);
    const periodStart = Math.max(
      0,
      Math.floor(sub.start_date) - (sub.start_date % 60)
    );
    const nowUnix = Math.floor(Date.now() / 1000);
    const alignedEnd = nowUnix - (nowUnix % 60) + 60;
    let aggregatedValue = 0;
    try {
      const summaries = await stripe.billing.meters.listEventSummaries(meta.stripeMeterId, {
        customer: meta.stripeCustomerId,
        start_time: periodStart,
        end_time: Math.max(periodStart + 60, alignedEnd),
      });
      aggregatedValue = summaries.data.reduce(
        (sum, s) => sum + (s.aggregated_value ?? 0),
        0
      );
    } catch {
      aggregatedValue = 0;
    }

    // Also inspect createPreview on the metered subscription
    const preview = await stripe.invoices.createPreview({
      customer: meta.stripeCustomerId,
      subscription: meta.stripeSubscriptionId,
    });
    if (preview.amount_due < totalMinor && aggregatedValue < totalUnits) {
      throw new DomainError(
        "METER_AGGREGATION_PENDING",
        409,
        `Stripe Billing Meter has aggregated ${aggregatedValue} of ${totalUnits} reported units (preview due: ${preview.amount_due} cents). Wait a few seconds for meter aggregation to settle before generating the subscription invoice.`,
        { aggregatedValue, expectedUnits: totalUnits, previewAmountDueMinor: preview.amount_due }
      );
    }

    // Advance billing cycle anchor on the metered subscription so Stripe ITSELF generates the
    // meter-aggregated subscription invoice without double-charging on an unrelated manual invoice!
    const updatedSub = await stripe.subscriptions.update(
      meta.stripeSubscriptionId,
      {
        billing_cycle_anchor: { type: "now" },
        proration_behavior: "none",
        metadata: {
          contractId: contract.id,
          settlementIds: JSON.stringify(coveredSettlementIds),
        },
      },
      { idempotencyKey: batchKey }
    );

    const latestInvoiceId =
      typeof updatedSub.latest_invoice === "string"
        ? updatedSub.latest_invoice
        : updatedSub.latest_invoice?.id;
    if (!latestInvoiceId) {
      throw new DomainError(
        "STRIPE_INVOICE_MISSING",
        502,
        "Subscription billing cycle update did not yield a latest_invoice ID."
      );
    }

    const latestInv = await stripe.invoices.retrieve(latestInvoiceId);
    const finalized =
      latestInv.status === "draft"
        ? await stripe.invoices.finalizeInvoice(latestInv.id, {}, { idempotencyKey: `${batchKey}:fin` })
        : latestInv;

    if (finalized.amount_due !== totalMinor) {
      throw new DomainError(
        "METER_INVOICE_AMOUNT_MISMATCH",
        409,
        `Stripe metered invoice amount (${finalized.amount_due}) differs from expected uninvoiced usage (${totalMinor}).`,
        { stripeInvoiceId: finalized.id, stripeAmountDue: finalized.amount_due, expectedMinor: totalMinor }
      );
    }

    // Stamp covered settlementIds on invoice metadata so webhooks settle every batch atomically
    await stripe.invoices.update(finalized.id, {
      metadata: {
        contractId: contract.id,
        settlementIds: JSON.stringify(coveredSettlementIds),
      },
    });

    const stored = await v2.upsertStripeInvoice({
      contractId: contract.id,
      settlementId: coveredSettlementIds[0] ?? null,
      stripeInvoiceId: finalized.id,
      stripeCustomerId: meta.stripeCustomerId,
      amountDueMinor: finalized.amount_due,
      amountPaidMinor: finalized.amount_paid,
      currency: finalized.currency,
      status: (finalized.status || "open").toUpperCase() as "OPEN" | "PAID" | "DRAFT",
      hostedInvoiceUrl: finalized.hosted_invoice_url ?? null,
      invoicePdfUrl: finalized.invoice_pdf ?? null,
      periodStart: finalized.period_start
        ? new Date(finalized.period_start * 1000).toISOString()
        : null,
      periodEnd: finalized.period_end
        ? new Date(finalized.period_end * 1000).toISOString()
        : null,
    });

    await v2.markBillingUsageReportsInvoiced(reports.map((r) => r.id));

    await repo.appendAuditEvent({
      contractId: contract.id,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "STRIPE_INVOICE_FINALIZED",
      payload: {
        invoiceId: finalized.id,
        subscriptionId: meta.stripeSubscriptionId,
        amountDueMinor: finalized.amount_due,
        coveredSettlementIds,
        hostedInvoiceUrl: finalized.hosted_invoice_url,
      },
    });

    return stored;
  });
}
