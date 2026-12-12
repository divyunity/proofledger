import type { Pool, PoolClient } from "pg";
import { newId } from "@/lib/crypto/hash";
import {
  ensurePostgresSchemaReady,
  getPostgresPool,
  isPostgresConfigured,
  withPostgresTx,
} from "@/lib/db/postgres-client";
import {
  getDefaultSqliteDb,
  runImmediateTransaction,
  type SqliteDb,
} from "@/lib/db/sqlite-client";
import { DomainError } from "@/lib/types/domain";
import type {
  AllocationTransferStatus,
  BuyerPaymentMethodRecord,
  ConnectOnboardingSessionRecord,
  FinancialOperationJobRecord,
  PlatformSaasSubscriptionRecord,
  PlatformUsageMeterRecord,
  RiskAssessmentRecord,
  SettlementPlanAllocationRecord,
  SettlementPlanRecord,
  SettlementPlanStatus,
  StripeBalanceTransactionRecord,
  StripeCapabilitySnapshot,
  StripePaymentDisputeRecord,
  TransferReversalRecord,
} from "@/lib/types/stripe-first";

export interface StripeFirstStore {
  // Capability Discovery
  saveCapabilitySnapshot(snapshot: StripeCapabilitySnapshot): Promise<StripeCapabilitySnapshot>;
  getLatestCapabilitySnapshot(): Promise<StripeCapabilitySnapshot | null>;

  // Buyer Payment Methods (SetupIntent / Customer)
  upsertBuyerPaymentMethod(
    input: Omit<BuyerPaymentMethodRecord, "id" | "createdAt">
  ): Promise<BuyerPaymentMethodRecord>;
  listBuyerPaymentMethods(organisationId: string): Promise<BuyerPaymentMethodRecord[]>;
  setDefaultPaymentMethod(organisationId: string, paymentMethodId: string): Promise<void>;

  // Vendor Connect Onboarding State
  upsertConnectOnboarding(
    input: Omit<ConnectOnboardingSessionRecord, "id" | "createdAt">
  ): Promise<ConnectOnboardingSessionRecord>;
  getConnectOnboardingByOrg(vendorOrgId: string): Promise<ConnectOnboardingSessionRecord | null>;
  getConnectOnboardingByAccount(
    stripeConnectAccountId: string
  ): Promise<ConnectOnboardingSessionRecord | null>;

  // Programmable Multi-Vendor Settlement Plans & Allocations
  createSettlementPlan(input: {
    plan: SettlementPlanRecord;
    allocations: SettlementPlanAllocationRecord[];
  }): Promise<{
    plan: SettlementPlanRecord;
    allocations: SettlementPlanAllocationRecord[];
  }>;
  getSettlementPlanById(planId: string): Promise<SettlementPlanRecord | null>;
  getSettlementPlanByPaymentIntent(piId: string): Promise<SettlementPlanRecord | null>;
  listSettlementPlans(filter?: {
    buyerOrgId?: string;
    workspaceScope?: "DEMO" | "SANDBOX";
  }): Promise<SettlementPlanRecord[]>;
  listPlanAllocations(planId: string): Promise<SettlementPlanAllocationRecord[]>;
  getPlanAllocationById(allocationId: string): Promise<SettlementPlanAllocationRecord | null>;
  updateSettlementPlanState(input: {
    planId: string;
    status?: SettlementPlanStatus;
    verifiedCaptureMinor?: number;
    uncapturedAuthorisationMinor?: number;
    platformFeeMinor?: number;
    providerFeeMinor?: number;
    netDistributableMinor?: number;
    stripeCustomerId?: string | null;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    snapshotHash?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    executedAt?: string | null;
  }): Promise<SettlementPlanRecord>;
  updatePlanAllocationTransferState(input: {
    allocationId: string;
    transferStatus: AllocationTransferStatus;
    stripeTransferId?: string | null;
    reversedMinor?: number;
    errorMessage?: string | null;
  }): Promise<SettlementPlanAllocationRecord>;

  // Dual-Layer Risk Engine
  recordRiskAssessment(
    input: Omit<RiskAssessmentRecord, "id">
  ): Promise<RiskAssessmentRecord>;
  listRiskAssessments(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<RiskAssessmentRecord[]>;

  // Provider Balance Transactions & Reconciliation
  upsertBalanceTransactions(
    records: StripeBalanceTransactionRecord[]
  ): Promise<StripeBalanceTransactionRecord[]>;
  listBalanceTransactions(filter?: {
    contractId?: string;
    planId?: string;
    limit?: number;
  }): Promise<StripeBalanceTransactionRecord[]>;

  // Transfer Reversals
  recordTransferReversal(
    input: Omit<TransferReversalRecord, "id" | "createdAt">
  ): Promise<TransferReversalRecord>;
  listTransferReversals(planId?: string): Promise<TransferReversalRecord[]>;

  // Stripe Payment Disputes
  upsertPaymentDispute(
    input: Omit<StripePaymentDisputeRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripePaymentDisputeRecord>;
  getPaymentDisputeByStripeId(
    stripeDisputeId: string
  ): Promise<StripePaymentDisputeRecord | null>;
  listPaymentDisputes(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<StripePaymentDisputeRecord[]>;

  // Platform SaaS Metering & Subscriptions
  upsertPlatformSubscription(
    input: Omit<PlatformSaasSubscriptionRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<PlatformSaasSubscriptionRecord>;
  getPlatformSubscriptionByOrg(
    organisationId: string
  ): Promise<PlatformSaasSubscriptionRecord | null>;
  recordPlatformUsageMeter(
    input: Omit<PlatformUsageMeterRecord, "id" | "createdAt">
  ): Promise<PlatformUsageMeterRecord | null>;
  listPlatformUsageMeters(organisationId?: string): Promise<PlatformUsageMeterRecord[]>;

  // Durable Financial Operation Jobs
  recordFinancialOperationJob(
    input: Omit<FinancialOperationJobRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<FinancialOperationJobRecord>;
  updateFinancialOperationJob(input: {
    id: string;
    state: FinancialOperationJobRecord["state"];
    attemptCount?: number;
    lastError?: string | null;
    resultJson?: Record<string, unknown> | null;
  }): Promise<FinancialOperationJobRecord>;
  listFinancialOperationJobs(entityId?: string): Promise<FinancialOperationJobRecord[]>;
}

function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val !== "string") return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val ?? "");
}

function toNullableIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function toBool(val: unknown): boolean {
  return val === true || val === 1 || val === "1" || val === "true";
}

function mapCapabilityRow(r: Record<string, unknown>): StripeCapabilitySnapshot {
  return {
    id: String(r.id),
    paymentMode: r.payment_mode as StripeCapabilitySnapshot["paymentMode"],
    accountId: (r.account_id as string) ?? null,
    country: (r.country as string) ?? null,
    defaultCurrency: (r.default_currency as string) ?? null,
    apiVersion: String(r.api_version),
    chargesEnabled: toBool(r.charges_enabled),
    payoutsEnabled: toBool(r.payouts_enabled),
    connectEnabled: toBool(r.connect_enabled),
    connectBlocker: (r.connect_blocker as string) ?? null,
    fxQuotesSupported: toBool(r.fx_quotes_supported),
    capabilities: parseJsonSafe(r.capabilities_json, []),
    checkedAt: toIso(r.checked_at),
  };
}

function mapPaymentMethodRow(r: Record<string, unknown>): BuyerPaymentMethodRecord {
  return {
    id: String(r.id),
    organisationId: String(r.organisation_id),
    stripeCustomerId: String(r.stripe_customer_id),
    stripeSetupIntentId: (r.stripe_setup_intent_id as string) ?? null,
    stripePaymentMethodId: String(r.stripe_payment_method_id),
    brand: (r.brand as string) ?? null,
    last4: (r.last4 as string) ?? null,
    expMonth: r.exp_month != null ? Number(r.exp_month) : null,
    expYear: r.exp_year != null ? Number(r.exp_year) : null,
    funding: (r.funding as string) ?? null,
    isDefault: toBool(r.is_default),
    status: r.status as BuyerPaymentMethodRecord["status"],
    consentRecordedAt: toIso(r.consent_recorded_at),
    createdAt: toIso(r.created_at),
  };
}

function mapConnectSessionRow(r: Record<string, unknown>): ConnectOnboardingSessionRecord {
  return {
    id: String(r.id),
    vendorOrgId: String(r.vendor_org_id),
    stripeConnectAccountId: String(r.stripe_connect_account_id),
    country: String(r.country),
    accountType: r.account_type as "express" | "custom",
    chargesEnabled: toBool(r.charges_enabled),
    payoutsEnabled: toBool(r.payouts_enabled),
    transfersCapability: String(r.transfers_capability),
    requirementsCurrentlyDue: parseJsonSafe(r.requirements_json, []),
    requirementsDisabledReason: (r.requirements_disabled_reason as string) ?? null,
    lastAccountLinkUrl: (r.last_account_link_url as string) ?? null,
    accountLinkExpiresAt: toNullableIso(r.account_link_expires_at),
    lastSyncedAt: toIso(r.last_synced_at),
    createdAt: toIso(r.created_at),
  };
}

function mapPlanRow(r: Record<string, unknown>): SettlementPlanRecord {
  return {
    id: String(r.id),
    buyerOrgId: String(r.buyer_org_id),
    workspaceScope: r.workspace_scope as "DEMO" | "SANDBOX",
    title: String(r.title),
    currency: String(r.currency),
    status: r.status as SettlementPlanStatus,
    paymentGateway: r.payment_gateway as "STRIPE_SANDBOX" | "LOCAL_SIMULATOR",
    feeFundingPolicy: r.fee_funding_policy as SettlementPlanRecord["feeFundingPolicy"],
    authorisedAmountMinor: Number(r.authorised_amount_minor),
    verifiedCaptureMinor: Number(r.verified_capture_minor),
    uncapturedAuthorisationMinor: Number(r.uncaptured_authorisation_minor),
    totalGrossVendorMinor: Number(r.total_gross_vendor_minor),
    platformFeeMinor: Number(r.platform_fee_minor),
    providerFeeMinor: Number(r.provider_fee_minor),
    taxMinor: Number(r.tax_minor),
    netDistributableMinor: Number(r.net_distributable_minor),
    stripeCustomerId: (r.stripe_customer_id as string) ?? null,
    stripePaymentIntentId: (r.stripe_payment_intent_id as string) ?? null,
    stripeChargeId: (r.stripe_charge_id as string) ?? null,
    transferGroup: String(r.transfer_group),
    snapshotHash: (r.snapshot_hash as string) ?? null,
    version: Number(r.version),
    approvedBy: (r.approved_by as string) ?? null,
    approvedAt: toNullableIso(r.approved_at),
    executedAt: toNullableIso(r.executed_at),
    createdBy: String(r.created_by),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapAllocRow(r: Record<string, unknown>): SettlementPlanAllocationRecord {
  return {
    id: String(r.id),
    planId: String(r.plan_id),
    vendorOrgId: String(r.vendor_org_id),
    vendorName: String(r.vendor_name),
    vendorCountry: String(r.vendor_country),
    contractId: String(r.contract_id),
    settlementId: (r.settlement_id as string) ?? null,
    auditCaseId: (r.audit_case_id as string) ?? null,
    sourceCurrency: String(r.source_currency),
    targetCurrency: String(r.target_currency),
    fxRateNumerator: (r.fx_rate_numerator as string) ?? null,
    fxRateDenominator: (r.fx_rate_denominator as string) ?? null,
    fxRateProvenance: (r.fx_rate_provenance as string) ?? null,
    invoicedMinor: Number(r.invoiced_minor),
    verifiedGrossMinor: Number(r.verified_gross_minor),
    eligibilityPctBps: Number(r.eligibility_pct_bps),
    platformFeeMinor: Number(r.platform_fee_minor),
    netTransferMinor: Number(r.net_transfer_minor),
    destinationConnectAccountId: (r.destination_connect_account_id as string) ?? null,
    transferStatus: r.transfer_status as AllocationTransferStatus,
    stripeTransferId: (r.stripe_transfer_id as string) ?? null,
    reversedMinor: Number(r.reversed_minor),
    errorMessage: (r.error_message as string) ?? null,
    evidenceReceiptIds: parseJsonSafe(r.evidence_receipt_ids_json, []),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapRiskRow(r: Record<string, unknown>): RiskAssessmentRecord {
  return {
    id: String(r.id),
    entityType: r.entity_type as "CONTRACT" | "SETTLEMENT_PLAN",
    entityId: String(r.entity_id),
    contractId: (r.contract_id as string) ?? null,
    planId: (r.plan_id as string) ?? null,
    paymentIntentId: (r.payment_intent_id as string) ?? null,
    stripeChargeId: (r.stripe_charge_id as string) ?? null,
    stripeRadar: parseJsonSafe(r.stripe_radar_json, {
      available: false,
      riskLevel: null,
      riskScore: null,
      outcomeType: null,
      networkStatus: null,
      reason: null,
      sellerMessage: null,
      reviewState: "UNAVAILABLE",
    }),
    proofLedgerSignals: parseJsonSafe(r.pl_risk_signals_json, {
      rejectedReceiptsCount: 0,
      duplicateReceiptsCount: 0,
      unresolvedReviewCount: 0,
      openAuditExposureMinor: 0,
      crossVendorOverlapCount: 0,
      previouslyPaidFlagsCount: 0,
      unverifiedWorkFlagsCount: 0,
    }),
    combinedDecision: r.combined_decision as RiskAssessmentRecord["combinedDecision"],
    decisionReasons: parseJsonSafe(r.decision_reasons_json, []),
    overriddenBy: (r.overridden_by as string) ?? null,
    overrideRole: (r.override_role as RiskAssessmentRecord["overrideRole"]) ?? null,
    overrideReason: (r.override_reason as string) ?? null,
    evaluatedAt: toIso(r.evaluated_at),
  };
}

function mapBalanceTxnRow(r: Record<string, unknown>): StripeBalanceTransactionRecord {
  return {
    id: String(r.id),
    sourceStripeId: String(r.source_stripe_id),
    contractId: (r.contract_id as string) ?? null,
    planId: (r.plan_id as string) ?? null,
    type: String(r.type),
    currency: String(r.currency),
    amountMinor: Number(r.amount_minor),
    feeMinor: Number(r.fee_minor),
    netMinor: Number(r.net_minor),
    exchangeRate: (r.exchange_rate as string) ?? null,
    reportingCategory: String(r.reporting_category),
    status: String(r.status),
    availableOn: toNullableIso(r.available_on),
    syncedAt: toIso(r.synced_at),
  };
}

function mapReversalRow(r: Record<string, unknown>): TransferReversalRecord {
  return {
    id: String(r.id),
    allocationId: String(r.allocation_id),
    planId: String(r.plan_id),
    vendorOrgId: String(r.vendor_org_id),
    stripeTransferId: String(r.stripe_transfer_id),
    stripeReversalId: (r.stripe_reversal_id as string) ?? null,
    amountMinor: Number(r.amount_minor),
    currency: String(r.currency),
    reason: String(r.reason),
    status: r.status as TransferReversalRecord["status"],
    errorMessage: (r.error_message as string) ?? null,
    createdBy: String(r.created_by),
    createdAt: toIso(r.created_at),
  };
}

function mapPaymentDisputeRow(r: Record<string, unknown>): StripePaymentDisputeRecord {
  return {
    id: String(r.id),
    stripeDisputeId: String(r.stripe_dispute_id),
    stripeChargeId: (r.stripe_charge_id as string) ?? null,
    stripePaymentIntentId: (r.stripe_payment_intent_id as string) ?? null,
    contractId: (r.contract_id as string) ?? null,
    planId: (r.plan_id as string) ?? null,
    amountMinor: Number(r.amount_minor),
    currency: String(r.currency),
    reason: String(r.reason),
    status: String(r.status),
    evidenceDueBy: toNullableIso(r.evidence_due_by),
    hasEvidence: toBool(r.has_evidence),
    pastDue: toBool(r.past_due),
    evidencePacketJson: parseJsonSafe(r.evidence_packet_json, {}),
    evidencePacketHash: (r.evidence_packet_hash as string) ?? null,
    submittedBy: (r.submitted_by as string) ?? null,
    submittedAt: toNullableIso(r.submitted_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapPlatformSubRow(r: Record<string, unknown>): PlatformSaasSubscriptionRecord {
  return {
    id: String(r.id),
    organisationId: String(r.organisation_id),
    planTier: r.plan_tier as PlatformSaasSubscriptionRecord["planTier"],
    stripeCustomerId: (r.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (r.stripe_subscription_id as string) ?? null,
    stripeMeterId: (r.stripe_meter_id as string) ?? null,
    stripeMeterEventName: (r.stripe_meter_event_name as string) ?? null,
    stripePriceId: (r.stripe_price_id as string) ?? null,
    unitPriceMinor: Number(r.unit_price_minor),
    status: r.status as PlatformSaasSubscriptionRecord["status"],
    currentPeriodStart: toNullableIso(r.current_period_start),
    currentPeriodEnd: toNullableIso(r.current_period_end),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapPlatformMeterRow(r: Record<string, unknown>): PlatformUsageMeterRecord {
  return {
    id: String(r.id),
    organisationId: String(r.organisation_id),
    subscriptionId: String(r.subscription_id),
    metricType: r.metric_type as PlatformUsageMeterRecord["metricType"],
    referenceEntityId: String(r.reference_entity_id),
    quantity: Number(r.quantity),
    stripeMeterEventId: (r.stripe_meter_event_id as string) ?? null,
    idempotencyKey: String(r.idempotency_key),
    status: r.status as PlatformUsageMeterRecord["status"],
    errorMessage: (r.error_message as string) ?? null,
    createdAt: toIso(r.created_at),
  };
}

function mapOpJobRow(r: Record<string, unknown>): FinancialOperationJobRecord {
  return {
    id: String(r.id),
    operationType: r.operation_type as FinancialOperationJobRecord["operationType"],
    entityId: String(r.entity_id),
    idempotencyKey: String(r.idempotency_key),
    state: r.state as FinancialOperationJobRecord["state"],
    attemptCount: Number(r.attempt_count),
    lastError: (r.last_error as string) ?? null,
    resultJson: r.result_json ? parseJsonSafe(r.result_json, null) : null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export class SqliteStripeFirstStore implements StripeFirstStore {
  constructor(private readonly db: SqliteDb) {}

  async saveCapabilitySnapshot(
    s: StripeCapabilitySnapshot
  ): Promise<StripeCapabilitySnapshot> {
    this.db
      .prepare(
        `INSERT INTO stripe_capability_snapshots (
          id, payment_mode, account_id, country, default_currency, api_version,
          charges_enabled, payouts_enabled, connect_enabled, connect_blocker,
          fx_quotes_supported, capabilities_json, checked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          payment_mode = excluded.payment_mode,
          account_id = excluded.account_id,
          country = excluded.country,
          default_currency = excluded.default_currency,
          api_version = excluded.api_version,
          charges_enabled = excluded.charges_enabled,
          payouts_enabled = excluded.payouts_enabled,
          connect_enabled = excluded.connect_enabled,
          connect_blocker = excluded.connect_blocker,
          fx_quotes_supported = excluded.fx_quotes_supported,
          capabilities_json = excluded.capabilities_json,
          checked_at = excluded.checked_at`
      )
      .run(
        s.id,
        s.paymentMode,
        s.accountId,
        s.country,
        s.defaultCurrency,
        s.apiVersion,
        s.chargesEnabled ? 1 : 0,
        s.payoutsEnabled ? 1 : 0,
        s.connectEnabled ? 1 : 0,
        s.connectBlocker,
        s.fxQuotesSupported ? 1 : 0,
        JSON.stringify(s.capabilities),
        s.checkedAt
      );
    return s;
  }

  async getLatestCapabilitySnapshot(): Promise<StripeCapabilitySnapshot | null> {
    const row = this.db
      .prepare(`SELECT * FROM stripe_capability_snapshots ORDER BY checked_at DESC LIMIT 1`)
      .get() as Record<string, unknown> | undefined;
    return row ? mapCapabilityRow(row) : null;
  }

  async upsertBuyerPaymentMethod(
    input: Omit<BuyerPaymentMethodRecord, "id" | "createdAt">
  ): Promise<BuyerPaymentMethodRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const now = new Date().toISOString();
      if (input.isDefault) {
        conn
          .prepare(`UPDATE buyer_payment_methods SET is_default = 0 WHERE organisation_id = ?`)
          .run(input.organisationId);
      }
      const existing = conn
        .prepare(`SELECT * FROM buyer_payment_methods WHERE stripe_payment_method_id = ?`)
        .get(input.stripePaymentMethodId) as Record<string, unknown> | undefined;
      if (existing) {
        conn
          .prepare(
            `UPDATE buyer_payment_methods SET is_default = ?, status = ?, stripe_setup_intent_id = COALESCE(?, stripe_setup_intent_id) WHERE id = ?`
          )
          .run(
            input.isDefault ? 1 : 0,
            input.status,
            input.stripeSetupIntentId,
            String(existing.id)
          );
        const updated = conn
          .prepare(`SELECT * FROM buyer_payment_methods WHERE id = ?`)
          .get(String(existing.id)) as Record<string, unknown>;
        return mapPaymentMethodRow(updated);
      }
      const id = newId("pmr");
      conn
        .prepare(
          `INSERT INTO buyer_payment_methods (
            id, organisation_id, stripe_customer_id, stripe_setup_intent_id, stripe_payment_method_id,
            brand, last4, exp_month, exp_year, funding, is_default, status, consent_recorded_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.organisationId,
          input.stripeCustomerId,
          input.stripeSetupIntentId,
          input.stripePaymentMethodId,
          input.brand,
          input.last4,
          input.expMonth,
          input.expYear,
          input.funding,
          input.isDefault ? 1 : 0,
          input.status,
          input.consentRecordedAt,
          now
        );
      return { id, createdAt: now, ...input };
    });
  }

  async listBuyerPaymentMethods(orgId: string): Promise<BuyerPaymentMethodRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM buyer_payment_methods WHERE organisation_id = ? AND status = 'ACTIVE' ORDER BY is_default DESC, created_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];
    return rows.map(mapPaymentMethodRow);
  }

  async setDefaultPaymentMethod(orgId: string, pmId: string): Promise<void> {
    runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(`UPDATE buyer_payment_methods SET is_default = 0 WHERE organisation_id = ?`)
        .run(orgId);
      const info = conn
        .prepare(
          `UPDATE buyer_payment_methods SET is_default = 1 WHERE organisation_id = ? AND stripe_payment_method_id = ? AND status = 'ACTIVE'`
        )
        .run(orgId, pmId);
      if (info.changes === 0) {
        throw new DomainError("PAYMENT_METHOD_NOT_FOUND", 404, "Payment method not found.");
      }
    });
  }

  async upsertConnectOnboarding(
    input: Omit<ConnectOnboardingSessionRecord, "id" | "createdAt">
  ): Promise<ConnectOnboardingSessionRecord> {
    const now = new Date().toISOString();
    const id = newId("cob");
    this.db
      .prepare(
        `INSERT INTO connect_onboarding_sessions (
          id, vendor_org_id, stripe_connect_account_id, country, account_type,
          charges_enabled, payouts_enabled, transfers_capability, requirements_json,
          requirements_disabled_reason, last_account_link_url, account_link_expires_at,
          last_synced_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (vendor_org_id) DO UPDATE SET
          stripe_connect_account_id = excluded.stripe_connect_account_id,
          charges_enabled = excluded.charges_enabled,
          payouts_enabled = excluded.payouts_enabled,
          transfers_capability = excluded.transfers_capability,
          requirements_json = excluded.requirements_json,
          requirements_disabled_reason = excluded.requirements_disabled_reason,
          last_account_link_url = COALESCE(excluded.last_account_link_url, connect_onboarding_sessions.last_account_link_url),
          account_link_expires_at = COALESCE(excluded.account_link_expires_at, connect_onboarding_sessions.account_link_expires_at),
          last_synced_at = excluded.last_synced_at`
      )
      .run(
        id,
        input.vendorOrgId,
        input.stripeConnectAccountId,
        input.country,
        input.accountType,
        input.chargesEnabled ? 1 : 0,
        input.payoutsEnabled ? 1 : 0,
        input.transfersCapability,
        JSON.stringify(input.requirementsCurrentlyDue),
        input.requirementsDisabledReason,
        input.lastAccountLinkUrl,
        input.accountLinkExpiresAt,
        input.lastSyncedAt,
        now
      );
    const row = this.db
      .prepare(`SELECT * FROM connect_onboarding_sessions WHERE vendor_org_id = ?`)
      .get(input.vendorOrgId) as Record<string, unknown>;
    return mapConnectSessionRow(row);
  }

  async getConnectOnboardingByOrg(
    vendorOrgId: string
  ): Promise<ConnectOnboardingSessionRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM connect_onboarding_sessions WHERE vendor_org_id = ?`)
      .get(vendorOrgId) as Record<string, unknown> | undefined;
    return row ? mapConnectSessionRow(row) : null;
  }

  async getConnectOnboardingByAccount(
    acctId: string
  ): Promise<ConnectOnboardingSessionRecord | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM connect_onboarding_sessions WHERE stripe_connect_account_id = ?`
      )
      .get(acctId) as Record<string, unknown> | undefined;
    return row ? mapConnectSessionRow(row) : null;
  }

  async createSettlementPlan(input: {
    plan: SettlementPlanRecord;
    allocations: SettlementPlanAllocationRecord[];
  }) {
    return runImmediateTransaction(this.db, (conn) => {
      const p = input.plan;
      conn
        .prepare(
          `INSERT INTO settlement_plans (
            id, buyer_org_id, workspace_scope, title, currency, status, payment_gateway,
            fee_funding_policy, authorised_amount_minor, verified_capture_minor,
            uncaptured_authorisation_minor, total_gross_vendor_minor, platform_fee_minor,
            provider_fee_minor, tax_minor, net_distributable_minor, stripe_customer_id,
            stripe_payment_intent_id, stripe_charge_id, transfer_group, snapshot_hash,
            version, approved_by, approved_at, executed_at, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.id,
          p.buyerOrgId,
          p.workspaceScope,
          p.title,
          p.currency,
          p.status,
          p.paymentGateway,
          p.feeFundingPolicy,
          p.authorisedAmountMinor,
          p.verifiedCaptureMinor,
          p.uncapturedAuthorisationMinor,
          p.totalGrossVendorMinor,
          p.platformFeeMinor,
          p.providerFeeMinor,
          p.taxMinor,
          p.netDistributableMinor,
          p.stripeCustomerId,
          p.stripePaymentIntentId,
          p.stripeChargeId,
          p.transferGroup,
          p.snapshotHash,
          p.version,
          p.approvedBy,
          p.approvedAt,
          p.executedAt,
          p.createdBy,
          p.createdAt,
          p.updatedAt
        );

      const insAlloc = conn.prepare(
        `INSERT INTO settlement_plan_allocations (
          id, plan_id, vendor_org_id, vendor_name, vendor_country, contract_id,
          settlement_id, audit_case_id, source_currency, target_currency,
          fx_rate_numerator, fx_rate_denominator, fx_rate_provenance,
          invoiced_minor, verified_gross_minor, eligibility_pct_bps, platform_fee_minor,
          net_transfer_minor, destination_connect_account_id, transfer_status,
          stripe_transfer_id, reversed_minor, error_message, evidence_receipt_ids_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const a of input.allocations) {
        insAlloc.run(
          a.id,
          a.planId,
          a.vendorOrgId,
          a.vendorName,
          a.vendorCountry,
          a.contractId,
          a.settlementId,
          a.auditCaseId,
          a.sourceCurrency,
          a.targetCurrency,
          a.fxRateNumerator,
          a.fxRateDenominator,
          a.fxRateProvenance,
          a.invoicedMinor,
          a.verifiedGrossMinor,
          a.eligibilityPctBps,
          a.platformFeeMinor,
          a.netTransferMinor,
          a.destinationConnectAccountId,
          a.transferStatus,
          a.stripeTransferId,
          a.reversedMinor,
          a.errorMessage,
          JSON.stringify(a.evidenceReceiptIds),
          a.createdAt,
          a.updatedAt
        );
      }

      return input;
    });
  }

  async getSettlementPlanById(planId: string): Promise<SettlementPlanRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM settlement_plans WHERE id = ?`)
      .get(planId) as Record<string, unknown> | undefined;
    return row ? mapPlanRow(row) : null;
  }

  async getSettlementPlanByPaymentIntent(piId: string): Promise<SettlementPlanRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM settlement_plans WHERE stripe_payment_intent_id = ?`)
      .get(piId) as Record<string, unknown> | undefined;
    return row ? mapPlanRow(row) : null;
  }

  async listSettlementPlans(filter?: {
    buyerOrgId?: string;
    workspaceScope?: "DEMO" | "SANDBOX";
  }): Promise<SettlementPlanRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.buyerOrgId) {
      clauses.push("buyer_org_id = ?");
      params.push(filter.buyerOrgId);
    }
    if (filter?.workspaceScope) {
      clauses.push("workspace_scope = ?");
      params.push(filter.workspaceScope);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM settlement_plans ${where} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapPlanRow);
  }

  async listPlanAllocations(planId: string): Promise<SettlementPlanAllocationRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM settlement_plan_allocations WHERE plan_id = ? ORDER BY created_at ASC`)
      .all(planId) as Record<string, unknown>[];
    return rows.map(mapAllocRow);
  }

  async getPlanAllocationById(
    allocationId: string
  ): Promise<SettlementPlanAllocationRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM settlement_plan_allocations WHERE id = ?`)
      .get(allocationId) as Record<string, unknown> | undefined;
    return row ? mapAllocRow(row) : null;
  }

  async updateSettlementPlanState(input: {
    planId: string;
    status?: SettlementPlanStatus;
    verifiedCaptureMinor?: number;
    uncapturedAuthorisationMinor?: number;
    platformFeeMinor?: number;
    providerFeeMinor?: number;
    netDistributableMinor?: number;
    stripeCustomerId?: string | null;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    snapshotHash?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    executedAt?: string | null;
  }): Promise<SettlementPlanRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const cur = conn
        .prepare(`SELECT * FROM settlement_plans WHERE id = ?`)
        .get(input.planId) as Record<string, unknown> | undefined;
      if (!cur) throw new DomainError("PLAN_NOT_FOUND", 404, "Settlement plan not found.");
      const now = new Date().toISOString();
      conn
        .prepare(
          `UPDATE settlement_plans SET
            status = ?, verified_capture_minor = ?, uncaptured_authorisation_minor = ?,
            platform_fee_minor = ?, provider_fee_minor = ?, net_distributable_minor = ?,
            stripe_customer_id = ?, stripe_payment_intent_id = ?, stripe_charge_id = ?,
            snapshot_hash = ?, approved_by = ?, approved_at = ?, executed_at = ?, updated_at = ?
          WHERE id = ?`
        )
        .run(
          input.status ?? cur.status,
          input.verifiedCaptureMinor ?? cur.verified_capture_minor,
          input.uncapturedAuthorisationMinor ?? cur.uncaptured_authorisation_minor,
          input.platformFeeMinor ?? cur.platform_fee_minor,
          input.providerFeeMinor ?? cur.provider_fee_minor,
          input.netDistributableMinor ?? cur.net_distributable_minor,
          input.stripeCustomerId !== undefined ? input.stripeCustomerId : cur.stripe_customer_id,
          input.stripePaymentIntentId !== undefined
            ? input.stripePaymentIntentId
            : cur.stripe_payment_intent_id,
          input.stripeChargeId !== undefined ? input.stripeChargeId : cur.stripe_charge_id,
          input.snapshotHash !== undefined ? input.snapshotHash : cur.snapshot_hash,
          input.approvedBy !== undefined ? input.approvedBy : cur.approved_by,
          input.approvedAt !== undefined ? input.approvedAt : cur.approved_at,
          input.executedAt !== undefined ? input.executedAt : cur.executed_at,
          now,
          input.planId
        );
      return mapPlanRow(
        conn
          .prepare(`SELECT * FROM settlement_plans WHERE id = ?`)
          .get(input.planId) as Record<string, unknown>
      );
    });
  }

  async updatePlanAllocationTransferState(input: {
    allocationId: string;
    transferStatus: AllocationTransferStatus;
    stripeTransferId?: string | null;
    reversedMinor?: number;
    errorMessage?: string | null;
  }): Promise<SettlementPlanAllocationRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const cur = conn
        .prepare(`SELECT * FROM settlement_plan_allocations WHERE id = ?`)
        .get(input.allocationId) as Record<string, unknown> | undefined;
      if (!cur) throw new DomainError("ALLOCATION_NOT_FOUND", 404, "Plan allocation not found.");
      const now = new Date().toISOString();
      conn
        .prepare(
          `UPDATE settlement_plan_allocations SET
            transfer_status = ?, stripe_transfer_id = COALESCE(?, stripe_transfer_id),
            reversed_minor = ?, error_message = ?, updated_at = ?
          WHERE id = ?`
        )
        .run(
          input.transferStatus,
          input.stripeTransferId ?? null,
          input.reversedMinor ?? cur.reversed_minor,
          input.errorMessage !== undefined ? input.errorMessage : cur.error_message,
          now,
          input.allocationId
        );
      return mapAllocRow(
        conn
          .prepare(`SELECT * FROM settlement_plan_allocations WHERE id = ?`)
          .get(input.allocationId) as Record<string, unknown>
      );
    });
  }

  async recordRiskAssessment(
    input: Omit<RiskAssessmentRecord, "id">
  ): Promise<RiskAssessmentRecord> {
    const id = newId("rsk");
    this.db
      .prepare(
        `INSERT INTO risk_assessments (
          id, entity_type, entity_id, contract_id, plan_id, payment_intent_id,
          stripe_charge_id, stripe_radar_json, pl_risk_signals_json,
          combined_decision, decision_reasons_json, overridden_by,
          override_role, override_reason, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.entityType,
        input.entityId,
        input.contractId,
        input.planId,
        input.paymentIntentId,
        input.stripeChargeId,
        JSON.stringify(input.stripeRadar),
        JSON.stringify(input.proofLedgerSignals),
        input.combinedDecision,
        JSON.stringify(input.decisionReasons),
        input.overriddenBy,
        input.overrideRole,
        input.overrideReason,
        input.evaluatedAt
      );
    return { id, ...input };
  }

  async listRiskAssessments(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<RiskAssessmentRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      clauses.push("contract_id = ?");
      params.push(filter.contractId);
    }
    if (filter?.planId) {
      clauses.push("plan_id = ?");
      params.push(filter.planId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM risk_assessments ${where} ORDER BY evaluated_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapRiskRow);
  }

  async upsertBalanceTransactions(
    records: StripeBalanceTransactionRecord[]
  ): Promise<StripeBalanceTransactionRecord[]> {
    return runImmediateTransaction(this.db, (conn) => {
      const stmt = conn.prepare(
        `INSERT INTO stripe_balance_transactions (
          id, source_stripe_id, contract_id, plan_id, type, currency,
          amount_minor, fee_minor, net_minor, exchange_rate, reporting_category,
          status, available_on, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          contract_id = COALESCE(excluded.contract_id, stripe_balance_transactions.contract_id),
          plan_id = COALESCE(excluded.plan_id, stripe_balance_transactions.plan_id),
          fee_minor = excluded.fee_minor,
          net_minor = excluded.net_minor,
          exchange_rate = excluded.exchange_rate,
          status = excluded.status,
          synced_at = excluded.synced_at`
      );
      for (const r of records) {
        stmt.run(
          r.id,
          r.sourceStripeId,
          r.contractId,
          r.planId,
          r.type,
          r.currency,
          r.amountMinor,
          r.feeMinor,
          r.netMinor,
          r.exchangeRate,
          r.reportingCategory,
          r.status,
          r.availableOn,
          r.syncedAt
        );
      }
      return records;
    });
  }

  async listBalanceTransactions(filter?: {
    contractId?: string;
    planId?: string;
    limit?: number;
  }): Promise<StripeBalanceTransactionRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      clauses.push("contract_id = ?");
      params.push(filter.contractId);
    }
    if (filter?.planId) {
      clauses.push("plan_id = ?");
      params.push(filter.planId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = filter?.limit ?? 100;
    const rows = this.db
      .prepare(`SELECT * FROM stripe_balance_transactions ${where} ORDER BY synced_at DESC LIMIT ?`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map(mapBalanceTxnRow);
  }

  async recordTransferReversal(
    input: Omit<TransferReversalRecord, "id" | "createdAt">
  ): Promise<TransferReversalRecord> {
    const id = newId("trev");
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO transfer_reversals (
          id, allocation_id, plan_id, vendor_org_id, stripe_transfer_id,
          stripe_reversal_id, amount_minor, currency, reason, status,
          error_message, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.allocationId,
        input.planId,
        input.vendorOrgId,
        input.stripeTransferId,
        input.stripeReversalId,
        input.amountMinor,
        input.currency,
        input.reason,
        input.status,
        input.errorMessage,
        input.createdBy,
        createdAt
      );
    return { id, createdAt, ...input };
  }

  async listTransferReversals(planId?: string): Promise<TransferReversalRecord[]> {
    const rows = planId
      ? (this.db
          .prepare(`SELECT * FROM transfer_reversals WHERE plan_id = ? ORDER BY created_at DESC`)
          .all(planId) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM transfer_reversals ORDER BY created_at DESC LIMIT 100`)
          .all() as Record<string, unknown>[]);
    return rows.map(mapReversalRow);
  }

  async upsertPaymentDispute(
    input: Omit<StripePaymentDisputeRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripePaymentDisputeRecord> {
    const now = new Date().toISOString();
    const id = newId("spd");
    this.db
      .prepare(
        `INSERT INTO stripe_payment_disputes (
          id, stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id,
          contract_id, plan_id, amount_minor, currency, reason, status,
          evidence_due_by, has_evidence, past_due, evidence_packet_json,
          evidence_packet_hash, submitted_by, submitted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (stripe_dispute_id) DO UPDATE SET
          contract_id = COALESCE(excluded.contract_id, stripe_payment_disputes.contract_id),
          plan_id = COALESCE(excluded.plan_id, stripe_payment_disputes.plan_id),
          status = excluded.status,
          has_evidence = excluded.has_evidence,
          past_due = excluded.past_due,
          evidence_packet_json = excluded.evidence_packet_json,
          evidence_packet_hash = COALESCE(excluded.evidence_packet_hash, stripe_payment_disputes.evidence_packet_hash),
          submitted_by = COALESCE(excluded.submitted_by, stripe_payment_disputes.submitted_by),
          submitted_at = COALESCE(excluded.submitted_at, stripe_payment_disputes.submitted_at),
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        input.stripeDisputeId,
        input.stripeChargeId,
        input.stripePaymentIntentId,
        input.contractId,
        input.planId,
        input.amountMinor,
        input.currency,
        input.reason,
        input.status,
        input.evidenceDueBy,
        input.hasEvidence ? 1 : 0,
        input.pastDue ? 1 : 0,
        JSON.stringify(input.evidencePacketJson),
        input.evidencePacketHash,
        input.submittedBy,
        input.submittedAt,
        now,
        now
      );
    return (await this.getPaymentDisputeByStripeId(input.stripeDisputeId))!;
  }

  async getPaymentDisputeByStripeId(
    stripeDisputeId: string
  ): Promise<StripePaymentDisputeRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM stripe_payment_disputes WHERE stripe_dispute_id = ?`)
      .get(stripeDisputeId) as Record<string, unknown> | undefined;
    return row ? mapPaymentDisputeRow(row) : null;
  }

  async listPaymentDisputes(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<StripePaymentDisputeRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      clauses.push("contract_id = ?");
      params.push(filter.contractId);
    }
    if (filter?.planId) {
      clauses.push("plan_id = ?");
      params.push(filter.planId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM stripe_payment_disputes ${where} ORDER BY updated_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapPaymentDisputeRow);
  }

  async upsertPlatformSubscription(
    input: Omit<PlatformSaasSubscriptionRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<PlatformSaasSubscriptionRecord> {
    const now = new Date().toISOString();
    const id = newId("psub");
    this.db
      .prepare(
        `INSERT INTO platform_saas_subscriptions (
          id, organisation_id, plan_tier, stripe_customer_id, stripe_subscription_id,
          stripe_meter_id, stripe_meter_event_name, stripe_price_id, unit_price_minor,
          status, current_period_start, current_period_end, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (organisation_id) DO UPDATE SET
          plan_tier = excluded.plan_tier,
          stripe_customer_id = COALESCE(excluded.stripe_customer_id, platform_saas_subscriptions.stripe_customer_id),
          stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, platform_saas_subscriptions.stripe_subscription_id),
          stripe_meter_id = COALESCE(excluded.stripe_meter_id, platform_saas_subscriptions.stripe_meter_id),
          stripe_meter_event_name = COALESCE(excluded.stripe_meter_event_name, platform_saas_subscriptions.stripe_meter_event_name),
          stripe_price_id = COALESCE(excluded.stripe_price_id, platform_saas_subscriptions.stripe_price_id),
          unit_price_minor = excluded.unit_price_minor,
          status = excluded.status,
          current_period_start = excluded.current_period_start,
          current_period_end = excluded.current_period_end,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        input.organisationId,
        input.planTier,
        input.stripeCustomerId,
        input.stripeSubscriptionId,
        input.stripeMeterId,
        input.stripeMeterEventName,
        input.stripePriceId,
        input.unitPriceMinor,
        input.status,
        input.currentPeriodStart,
        input.currentPeriodEnd,
        now,
        now
      );
    return (await this.getPlatformSubscriptionByOrg(input.organisationId))!;
  }

  async getPlatformSubscriptionByOrg(
    orgId: string
  ): Promise<PlatformSaasSubscriptionRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM platform_saas_subscriptions WHERE organisation_id = ?`)
      .get(orgId) as Record<string, unknown> | undefined;
    return row ? mapPlatformSubRow(row) : null;
  }

  async recordPlatformUsageMeter(
    input: Omit<PlatformUsageMeterRecord, "id" | "createdAt">
  ): Promise<PlatformUsageMeterRecord | null> {
    const id = newId("pmtr");
    const createdAt = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_usage_meters (
          id, organisation_id, subscription_id, metric_type, reference_entity_id,
          quantity, stripe_meter_event_id, idempotency_key, status, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.organisationId,
        input.subscriptionId,
        input.metricType,
        input.referenceEntityId,
        input.quantity,
        input.stripeMeterEventId,
        input.idempotencyKey,
        input.status,
        input.errorMessage,
        createdAt
      );
    if (res.changes === 0) return null;
    return { id, createdAt, ...input };
  }

  async listPlatformUsageMeters(orgId?: string): Promise<PlatformUsageMeterRecord[]> {
    const rows = orgId
      ? (this.db
          .prepare(`SELECT * FROM platform_usage_meters WHERE organisation_id = ? ORDER BY created_at DESC`)
          .all(orgId) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM platform_usage_meters ORDER BY created_at DESC LIMIT 100`)
          .all() as Record<string, unknown>[]);
    return rows.map(mapPlatformMeterRow);
  }

  async recordFinancialOperationJob(
    input: Omit<FinancialOperationJobRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<FinancialOperationJobRecord> {
    const now = new Date().toISOString();
    const id = newId("fjob");
    const existing = this.db
      .prepare(`SELECT * FROM financial_operation_jobs WHERE idempotency_key = ?`)
      .get(input.idempotencyKey) as Record<string, unknown> | undefined;
    if (existing) return mapOpJobRow(existing);
    this.db
      .prepare(
        `INSERT INTO financial_operation_jobs (
          id, operation_type, entity_id, idempotency_key, state,
          attempt_count, last_error, result_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.operationType,
        input.entityId,
        input.idempotencyKey,
        input.state,
        input.attemptCount,
        input.lastError,
        input.resultJson ? JSON.stringify(input.resultJson) : null,
        now,
        now
      );
    return { id, createdAt: now, updatedAt: now, ...input };
  }

  async updateFinancialOperationJob(input: {
    id: string;
    state: FinancialOperationJobRecord["state"];
    attemptCount?: number;
    lastError?: string | null;
    resultJson?: Record<string, unknown> | null;
  }): Promise<FinancialOperationJobRecord> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE financial_operation_jobs SET
          state = ?, attempt_count = COALESCE(?, attempt_count),
          last_error = ?, result_json = COALESCE(?, result_json), updated_at = ?
        WHERE id = ?`
      )
      .run(
        input.state,
        input.attemptCount ?? null,
        input.lastError ?? null,
        input.resultJson ? JSON.stringify(input.resultJson) : null,
        now,
        input.id
      );
    const row = this.db
      .prepare(`SELECT * FROM financial_operation_jobs WHERE id = ?`)
      .get(input.id) as Record<string, unknown>;
    return mapOpJobRow(row);
  }

  async listFinancialOperationJobs(
    entityId?: string
  ): Promise<FinancialOperationJobRecord[]> {
    const rows = entityId
      ? (this.db
          .prepare(`SELECT * FROM financial_operation_jobs WHERE entity_id = ? ORDER BY created_at DESC`)
          .all(entityId) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM financial_operation_jobs ORDER BY created_at DESC LIMIT 100`)
          .all() as Record<string, unknown>[]);
    return rows.map(mapOpJobRow);
  }
}

export class PostgresStripeFirstStore implements StripeFirstStore {
  constructor(private readonly pool: Pool) {}

  async saveCapabilitySnapshot(
    s: StripeCapabilitySnapshot
  ): Promise<StripeCapabilitySnapshot> {
    await this.pool.query(
      `INSERT INTO stripe_capability_snapshots (
        id, payment_mode, account_id, country, default_currency, api_version,
        charges_enabled, payouts_enabled, connect_enabled, connect_blocker,
        fx_quotes_supported, capabilities_json, checked_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (id) DO UPDATE SET
        payment_mode = EXCLUDED.payment_mode,
        account_id = EXCLUDED.account_id,
        country = EXCLUDED.country,
        default_currency = EXCLUDED.default_currency,
        api_version = EXCLUDED.api_version,
        charges_enabled = EXCLUDED.charges_enabled,
        payouts_enabled = EXCLUDED.payouts_enabled,
        connect_enabled = EXCLUDED.connect_enabled,
        connect_blocker = EXCLUDED.connect_blocker,
        fx_quotes_supported = EXCLUDED.fx_quotes_supported,
        capabilities_json = EXCLUDED.capabilities_json,
        checked_at = EXCLUDED.checked_at`,
      [
        s.id,
        s.paymentMode,
        s.accountId,
        s.country,
        s.defaultCurrency,
        s.apiVersion,
        s.chargesEnabled,
        s.payoutsEnabled,
        s.connectEnabled,
        s.connectBlocker,
        s.fxQuotesSupported,
        JSON.stringify(s.capabilities),
        s.checkedAt,
      ]
    );
    return s;
  }

  async getLatestCapabilitySnapshot(): Promise<StripeCapabilitySnapshot | null> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_capability_snapshots ORDER BY checked_at DESC LIMIT 1`
    );
    return res.rows[0] ? mapCapabilityRow(res.rows[0]) : null;
  }

  async upsertBuyerPaymentMethod(
    input: Omit<BuyerPaymentMethodRecord, "id" | "createdAt">
  ): Promise<BuyerPaymentMethodRecord> {
    return withPostgresTx(this.pool, async (client: PoolClient) => {
      const now = new Date().toISOString();
      if (input.isDefault) {
        await client.query(
          `UPDATE buyer_payment_methods SET is_default = FALSE WHERE organisation_id = $1`,
          [input.organisationId]
        );
      }
      const existing = await client.query(
        `SELECT * FROM buyer_payment_methods WHERE stripe_payment_method_id = $1 FOR UPDATE`,
        [input.stripePaymentMethodId]
      );
      if (existing.rows[0]) {
        await client.query(
          `UPDATE buyer_payment_methods SET is_default = $1, status = $2, stripe_setup_intent_id = COALESCE($3, stripe_setup_intent_id) WHERE id = $4`,
          [input.isDefault, input.status, input.stripeSetupIntentId, existing.rows[0].id]
        );
        const up = await client.query(`SELECT * FROM buyer_payment_methods WHERE id = $1`, [
          existing.rows[0].id,
        ]);
        return mapPaymentMethodRow(up.rows[0]);
      }
      const id = newId("pmr");
      await client.query(
        `INSERT INTO buyer_payment_methods (
          id, organisation_id, stripe_customer_id, stripe_setup_intent_id, stripe_payment_method_id,
          brand, last4, exp_month, exp_year, funding, is_default, status, consent_recorded_at, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          id,
          input.organisationId,
          input.stripeCustomerId,
          input.stripeSetupIntentId,
          input.stripePaymentMethodId,
          input.brand,
          input.last4,
          input.expMonth,
          input.expYear,
          input.funding,
          input.isDefault,
          input.status,
          input.consentRecordedAt,
          now,
        ]
      );
      return { id, createdAt: now, ...input };
    });
  }

  async listBuyerPaymentMethods(orgId: string): Promise<BuyerPaymentMethodRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM buyer_payment_methods WHERE organisation_id = $1 AND status = 'ACTIVE' ORDER BY is_default DESC, created_at DESC`,
      [orgId]
    );
    return res.rows.map(mapPaymentMethodRow);
  }

  async setDefaultPaymentMethod(orgId: string, pmId: string): Promise<void> {
    await withPostgresTx(this.pool, async (client) => {
      await client.query(
        `UPDATE buyer_payment_methods SET is_default = FALSE WHERE organisation_id = $1`,
        [orgId]
      );
      const res = await client.query(
        `UPDATE buyer_payment_methods SET is_default = TRUE WHERE organisation_id = $1 AND stripe_payment_method_id = $2 AND status = 'ACTIVE'`,
        [orgId, pmId]
      );
      if ((res.rowCount ?? 0) === 0) {
        throw new DomainError("PAYMENT_METHOD_NOT_FOUND", 404, "Payment method not found.");
      }
    });
  }

  async upsertConnectOnboarding(
    input: Omit<ConnectOnboardingSessionRecord, "id" | "createdAt">
  ): Promise<ConnectOnboardingSessionRecord> {
    const now = new Date().toISOString();
    const id = newId("cob");
    const res = await this.pool.query(
      `INSERT INTO connect_onboarding_sessions (
        id, vendor_org_id, stripe_connect_account_id, country, account_type,
        charges_enabled, payouts_enabled, transfers_capability, requirements_json,
        requirements_disabled_reason, last_account_link_url, account_link_expires_at,
        last_synced_at, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (vendor_org_id) DO UPDATE SET
        stripe_connect_account_id = EXCLUDED.stripe_connect_account_id,
        charges_enabled = EXCLUDED.charges_enabled,
        payouts_enabled = EXCLUDED.payouts_enabled,
        transfers_capability = EXCLUDED.transfers_capability,
        requirements_json = EXCLUDED.requirements_json,
        requirements_disabled_reason = EXCLUDED.requirements_disabled_reason,
        last_account_link_url = COALESCE(EXCLUDED.last_account_link_url, connect_onboarding_sessions.last_account_link_url),
        account_link_expires_at = COALESCE(EXCLUDED.account_link_expires_at, connect_onboarding_sessions.account_link_expires_at),
        last_synced_at = EXCLUDED.last_synced_at
      RETURNING *`,
      [
        id,
        input.vendorOrgId,
        input.stripeConnectAccountId,
        input.country,
        input.accountType,
        input.chargesEnabled,
        input.payoutsEnabled,
        input.transfersCapability,
        JSON.stringify(input.requirementsCurrentlyDue),
        input.requirementsDisabledReason,
        input.lastAccountLinkUrl,
        input.accountLinkExpiresAt,
        input.lastSyncedAt,
        now,
      ]
    );
    return mapConnectSessionRow(res.rows[0]);
  }

  async getConnectOnboardingByOrg(
    vendorOrgId: string
  ): Promise<ConnectOnboardingSessionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM connect_onboarding_sessions WHERE vendor_org_id = $1`,
      [vendorOrgId]
    );
    return res.rows[0] ? mapConnectSessionRow(res.rows[0]) : null;
  }

  async getConnectOnboardingByAccount(
    acctId: string
  ): Promise<ConnectOnboardingSessionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM connect_onboarding_sessions WHERE stripe_connect_account_id = $1`,
      [acctId]
    );
    return res.rows[0] ? mapConnectSessionRow(res.rows[0]) : null;
  }

  async createSettlementPlan(input: {
    plan: SettlementPlanRecord;
    allocations: SettlementPlanAllocationRecord[];
  }) {
    return withPostgresTx(this.pool, async (client) => {
      const p = input.plan;
      await client.query(
        `INSERT INTO settlement_plans (
          id, buyer_org_id, workspace_scope, title, currency, status, payment_gateway,
          fee_funding_policy, authorised_amount_minor, verified_capture_minor,
          uncaptured_authorisation_minor, total_gross_vendor_minor, platform_fee_minor,
          provider_fee_minor, tax_minor, net_distributable_minor, stripe_customer_id,
          stripe_payment_intent_id, stripe_charge_id, transfer_group, snapshot_hash,
          version, approved_by, approved_at, executed_at, created_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
        [
          p.id,
          p.buyerOrgId,
          p.workspaceScope,
          p.title,
          p.currency,
          p.status,
          p.paymentGateway,
          p.feeFundingPolicy,
          p.authorisedAmountMinor,
          p.verifiedCaptureMinor,
          p.uncapturedAuthorisationMinor,
          p.totalGrossVendorMinor,
          p.platformFeeMinor,
          p.providerFeeMinor,
          p.taxMinor,
          p.netDistributableMinor,
          p.stripeCustomerId,
          p.stripePaymentIntentId,
          p.stripeChargeId,
          p.transferGroup,
          p.snapshotHash,
          p.version,
          p.approvedBy,
          p.approvedAt,
          p.executedAt,
          p.createdBy,
          p.createdAt,
          p.updatedAt,
        ]
      );
      for (const a of input.allocations) {
        await client.query(
          `INSERT INTO settlement_plan_allocations (
            id, plan_id, vendor_org_id, vendor_name, vendor_country, contract_id,
            settlement_id, audit_case_id, source_currency, target_currency,
            fx_rate_numerator, fx_rate_denominator, fx_rate_provenance,
            invoiced_minor, verified_gross_minor, eligibility_pct_bps, platform_fee_minor,
            net_transfer_minor, destination_connect_account_id, transfer_status,
            stripe_transfer_id, reversed_minor, error_message, evidence_receipt_ids_json,
            created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
          [
            a.id,
            a.planId,
            a.vendorOrgId,
            a.vendorName,
            a.vendorCountry,
            a.contractId,
            a.settlementId,
            a.auditCaseId,
            a.sourceCurrency,
            a.targetCurrency,
            a.fxRateNumerator,
            a.fxRateDenominator,
            a.fxRateProvenance,
            a.invoicedMinor,
            a.verifiedGrossMinor,
            a.eligibilityPctBps,
            a.platformFeeMinor,
            a.netTransferMinor,
            a.destinationConnectAccountId,
            a.transferStatus,
            a.stripeTransferId,
            a.reversedMinor,
            a.errorMessage,
            JSON.stringify(a.evidenceReceiptIds),
            a.createdAt,
            a.updatedAt,
          ]
        );
      }
      return input;
    });
  }

  async getSettlementPlanById(planId: string): Promise<SettlementPlanRecord | null> {
    const res = await this.pool.query(`SELECT * FROM settlement_plans WHERE id = $1`, [planId]);
    return res.rows[0] ? mapPlanRow(res.rows[0]) : null;
  }

  async getSettlementPlanByPaymentIntent(piId: string): Promise<SettlementPlanRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM settlement_plans WHERE stripe_payment_intent_id = $1`,
      [piId]
    );
    return res.rows[0] ? mapPlanRow(res.rows[0]) : null;
  }

  async listSettlementPlans(filter?: {
    buyerOrgId?: string;
    workspaceScope?: "DEMO" | "SANDBOX";
  }): Promise<SettlementPlanRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.buyerOrgId) {
      params.push(filter.buyerOrgId);
      clauses.push(`buyer_org_id = $${params.length}`);
    }
    if (filter?.workspaceScope) {
      params.push(filter.workspaceScope);
      clauses.push(`workspace_scope = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await this.pool.query(
      `SELECT * FROM settlement_plans ${where} ORDER BY created_at DESC`,
      params
    );
    return res.rows.map(mapPlanRow);
  }

  async listPlanAllocations(planId: string): Promise<SettlementPlanAllocationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM settlement_plan_allocations WHERE plan_id = $1 ORDER BY created_at ASC`,
      [planId]
    );
    return res.rows.map(mapAllocRow);
  }

  async getPlanAllocationById(
    allocationId: string
  ): Promise<SettlementPlanAllocationRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM settlement_plan_allocations WHERE id = $1`,
      [allocationId]
    );
    return res.rows[0] ? mapAllocRow(res.rows[0]) : null;
  }

  async updateSettlementPlanState(input: {
    planId: string;
    status?: SettlementPlanStatus;
    verifiedCaptureMinor?: number;
    uncapturedAuthorisationMinor?: number;
    platformFeeMinor?: number;
    providerFeeMinor?: number;
    netDistributableMinor?: number;
    stripeCustomerId?: string | null;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    snapshotHash?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    executedAt?: string | null;
  }): Promise<SettlementPlanRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const curRes = await client.query(
        `SELECT * FROM settlement_plans WHERE id = $1 FOR UPDATE`,
        [input.planId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new DomainError("PLAN_NOT_FOUND", 404, "Settlement plan not found.");
      const now = new Date().toISOString();
      const up = await client.query(
        `UPDATE settlement_plans SET
          status = $1, verified_capture_minor = $2, uncaptured_authorisation_minor = $3,
          platform_fee_minor = $4, provider_fee_minor = $5, net_distributable_minor = $6,
          stripe_customer_id = $7, stripe_payment_intent_id = $8, stripe_charge_id = $9,
          snapshot_hash = $10, approved_by = $11, approved_at = $12, executed_at = $13, updated_at = $14
        WHERE id = $15 RETURNING *`,
        [
          input.status ?? cur.status,
          input.verifiedCaptureMinor ?? cur.verified_capture_minor,
          input.uncapturedAuthorisationMinor ?? cur.uncaptured_authorisation_minor,
          input.platformFeeMinor ?? cur.platform_fee_minor,
          input.providerFeeMinor ?? cur.provider_fee_minor,
          input.netDistributableMinor ?? cur.net_distributable_minor,
          input.stripeCustomerId !== undefined ? input.stripeCustomerId : cur.stripe_customer_id,
          input.stripePaymentIntentId !== undefined
            ? input.stripePaymentIntentId
            : cur.stripe_payment_intent_id,
          input.stripeChargeId !== undefined ? input.stripeChargeId : cur.stripe_charge_id,
          input.snapshotHash !== undefined ? input.snapshotHash : cur.snapshot_hash,
          input.approvedBy !== undefined ? input.approvedBy : cur.approved_by,
          input.approvedAt !== undefined ? input.approvedAt : cur.approved_at,
          input.executedAt !== undefined ? input.executedAt : cur.executed_at,
          now,
          input.planId,
        ]
      );
      return mapPlanRow(up.rows[0]);
    });
  }

  async updatePlanAllocationTransferState(input: {
    allocationId: string;
    transferStatus: AllocationTransferStatus;
    stripeTransferId?: string | null;
    reversedMinor?: number;
    errorMessage?: string | null;
  }): Promise<SettlementPlanAllocationRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const curRes = await client.query(
        `SELECT * FROM settlement_plan_allocations WHERE id = $1 FOR UPDATE`,
        [input.allocationId]
      );
      const cur = curRes.rows[0];
      if (!cur) throw new DomainError("ALLOCATION_NOT_FOUND", 404, "Plan allocation not found.");
      const now = new Date().toISOString();
      const up = await client.query(
        `UPDATE settlement_plan_allocations SET
          transfer_status = $1, stripe_transfer_id = COALESCE($2, stripe_transfer_id),
          reversed_minor = $3, error_message = $4, updated_at = $5
        WHERE id = $6 RETURNING *`,
        [
          input.transferStatus,
          input.stripeTransferId ?? null,
          input.reversedMinor ?? cur.reversed_minor,
          input.errorMessage !== undefined ? input.errorMessage : cur.error_message,
          now,
          input.allocationId,
        ]
      );
      return mapAllocRow(up.rows[0]);
    });
  }

  async recordRiskAssessment(
    input: Omit<RiskAssessmentRecord, "id">
  ): Promise<RiskAssessmentRecord> {
    const id = newId("rsk");
    await this.pool.query(
      `INSERT INTO risk_assessments (
        id, entity_type, entity_id, contract_id, plan_id, payment_intent_id,
        stripe_charge_id, stripe_radar_json, pl_risk_signals_json,
        combined_decision, decision_reasons_json, overridden_by,
        override_role, override_reason, evaluated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        id,
        input.entityType,
        input.entityId,
        input.contractId,
        input.planId,
        input.paymentIntentId,
        input.stripeChargeId,
        JSON.stringify(input.stripeRadar),
        JSON.stringify(input.proofLedgerSignals),
        input.combinedDecision,
        JSON.stringify(input.decisionReasons),
        input.overriddenBy,
        input.overrideRole,
        input.overrideReason,
        input.evaluatedAt,
      ]
    );
    return { id, ...input };
  }

  async listRiskAssessments(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<RiskAssessmentRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      params.push(filter.contractId);
      clauses.push(`contract_id = $${params.length}`);
    }
    if (filter?.planId) {
      params.push(filter.planId);
      clauses.push(`plan_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await this.pool.query(
      `SELECT * FROM risk_assessments ${where} ORDER BY evaluated_at DESC`,
      params
    );
    return res.rows.map(mapRiskRow);
  }

  async upsertBalanceTransactions(
    records: StripeBalanceTransactionRecord[]
  ): Promise<StripeBalanceTransactionRecord[]> {
    return withPostgresTx(this.pool, async (client) => {
      for (const r of records) {
        await client.query(
          `INSERT INTO stripe_balance_transactions (
            id, source_stripe_id, contract_id, plan_id, type, currency,
            amount_minor, fee_minor, net_minor, exchange_rate, reporting_category,
            status, available_on, synced_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
          ON CONFLICT (id) DO UPDATE SET
            contract_id = COALESCE(EXCLUDED.contract_id, stripe_balance_transactions.contract_id),
            plan_id = COALESCE(EXCLUDED.plan_id, stripe_balance_transactions.plan_id),
            fee_minor = EXCLUDED.fee_minor,
            net_minor = EXCLUDED.net_minor,
            exchange_rate = EXCLUDED.exchange_rate,
            status = EXCLUDED.status,
            synced_at = EXCLUDED.synced_at`,
          [
            r.id,
            r.sourceStripeId,
            r.contractId,
            r.planId,
            r.type,
            r.currency,
            r.amountMinor,
            r.feeMinor,
            r.netMinor,
            r.exchangeRate,
            r.reportingCategory,
            r.status,
            r.availableOn,
            r.syncedAt,
          ]
        );
      }
      return records;
    });
  }

  async listBalanceTransactions(filter?: {
    contractId?: string;
    planId?: string;
    limit?: number;
  }): Promise<StripeBalanceTransactionRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      params.push(filter.contractId);
      clauses.push(`contract_id = $${params.length}`);
    }
    if (filter?.planId) {
      params.push(filter.planId);
      clauses.push(`plan_id = $${params.length}`);
    }
    params.push(filter?.limit ?? 100);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await this.pool.query(
      `SELECT * FROM stripe_balance_transactions ${where} ORDER BY synced_at DESC LIMIT $${params.length}`,
      params
    );
    return res.rows.map(mapBalanceTxnRow);
  }

  async recordTransferReversal(
    input: Omit<TransferReversalRecord, "id" | "createdAt">
  ): Promise<TransferReversalRecord> {
    const id = newId("trev");
    const createdAt = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO transfer_reversals (
        id, allocation_id, plan_id, vendor_org_id, stripe_transfer_id,
        stripe_reversal_id, amount_minor, currency, reason, status,
        error_message, created_by, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        id,
        input.allocationId,
        input.planId,
        input.vendorOrgId,
        input.stripeTransferId,
        input.stripeReversalId,
        input.amountMinor,
        input.currency,
        input.reason,
        input.status,
        input.errorMessage,
        input.createdBy,
        createdAt,
      ]
    );
    return { id, createdAt, ...input };
  }

  async listTransferReversals(planId?: string): Promise<TransferReversalRecord[]> {
    const res = planId
      ? await this.pool.query(
          `SELECT * FROM transfer_reversals WHERE plan_id = $1 ORDER BY created_at DESC`,
          [planId]
        )
      : await this.pool.query(
          `SELECT * FROM transfer_reversals ORDER BY created_at DESC LIMIT 100`
        );
    return res.rows.map(mapReversalRow);
  }

  async upsertPaymentDispute(
    input: Omit<StripePaymentDisputeRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripePaymentDisputeRecord> {
    const now = new Date().toISOString();
    const id = newId("spd");
    const res = await this.pool.query(
      `INSERT INTO stripe_payment_disputes (
        id, stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id,
        contract_id, plan_id, amount_minor, currency, reason, status,
        evidence_due_by, has_evidence, past_due, evidence_packet_json,
        evidence_packet_hash, submitted_by, submitted_at, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
      ON CONFLICT (stripe_dispute_id) DO UPDATE SET
        contract_id = COALESCE(EXCLUDED.contract_id, stripe_payment_disputes.contract_id),
        plan_id = COALESCE(EXCLUDED.plan_id, stripe_payment_disputes.plan_id),
        status = EXCLUDED.status,
        has_evidence = EXCLUDED.has_evidence,
        past_due = EXCLUDED.past_due,
        evidence_packet_json = EXCLUDED.evidence_packet_json,
        evidence_packet_hash = COALESCE(EXCLUDED.evidence_packet_hash, stripe_payment_disputes.evidence_packet_hash),
        submitted_by = COALESCE(EXCLUDED.submitted_by, stripe_payment_disputes.submitted_by),
        submitted_at = COALESCE(EXCLUDED.submitted_at, stripe_payment_disputes.submitted_at),
        updated_at = EXCLUDED.updated_at
      RETURNING *`,
      [
        id,
        input.stripeDisputeId,
        input.stripeChargeId,
        input.stripePaymentIntentId,
        input.contractId,
        input.planId,
        input.amountMinor,
        input.currency,
        input.reason,
        input.status,
        input.evidenceDueBy,
        input.hasEvidence,
        input.pastDue,
        JSON.stringify(input.evidencePacketJson),
        input.evidencePacketHash,
        input.submittedBy,
        input.submittedAt,
        now,
        now,
      ]
    );
    return mapPaymentDisputeRow(res.rows[0]);
  }

  async getPaymentDisputeByStripeId(
    stripeDisputeId: string
  ): Promise<StripePaymentDisputeRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_payment_disputes WHERE stripe_dispute_id = $1`,
      [stripeDisputeId]
    );
    return res.rows[0] ? mapPaymentDisputeRow(res.rows[0]) : null;
  }

  async listPaymentDisputes(filter?: {
    contractId?: string;
    planId?: string;
  }): Promise<StripePaymentDisputeRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.contractId) {
      params.push(filter.contractId);
      clauses.push(`contract_id = $${params.length}`);
    }
    if (filter?.planId) {
      params.push(filter.planId);
      clauses.push(`plan_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const res = await this.pool.query(
      `SELECT * FROM stripe_payment_disputes ${where} ORDER BY updated_at DESC`,
      params
    );
    return res.rows.map(mapPaymentDisputeRow);
  }

  async upsertPlatformSubscription(
    input: Omit<PlatformSaasSubscriptionRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<PlatformSaasSubscriptionRecord> {
    const now = new Date().toISOString();
    const id = newId("psub");
    const res = await this.pool.query(
      `INSERT INTO platform_saas_subscriptions (
        id, organisation_id, plan_tier, stripe_customer_id, stripe_subscription_id,
        stripe_meter_id, stripe_meter_event_name, stripe_price_id, unit_price_minor,
        status, current_period_start, current_period_end, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (organisation_id) DO UPDATE SET
        plan_tier = EXCLUDED.plan_tier,
        stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, platform_saas_subscriptions.stripe_customer_id),
        stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, platform_saas_subscriptions.stripe_subscription_id),
        stripe_meter_id = COALESCE(EXCLUDED.stripe_meter_id, platform_saas_subscriptions.stripe_meter_id),
        stripe_meter_event_name = COALESCE(EXCLUDED.stripe_meter_event_name, platform_saas_subscriptions.stripe_meter_event_name),
        stripe_price_id = COALESCE(EXCLUDED.stripe_price_id, platform_saas_subscriptions.stripe_price_id),
        unit_price_minor = EXCLUDED.unit_price_minor,
        status = EXCLUDED.status,
        current_period_start = EXCLUDED.current_period_start,
        current_period_end = EXCLUDED.current_period_end,
        updated_at = EXCLUDED.updated_at
      RETURNING *`,
      [
        id,
        input.organisationId,
        input.planTier,
        input.stripeCustomerId,
        input.stripeSubscriptionId,
        input.stripeMeterId,
        input.stripeMeterEventName,
        input.stripePriceId,
        input.unitPriceMinor,
        input.status,
        input.currentPeriodStart,
        input.currentPeriodEnd,
        now,
        now,
      ]
    );
    return mapPlatformSubRow(res.rows[0]);
  }

  async getPlatformSubscriptionByOrg(
    orgId: string
  ): Promise<PlatformSaasSubscriptionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM platform_saas_subscriptions WHERE organisation_id = $1`,
      [orgId]
    );
    return res.rows[0] ? mapPlatformSubRow(res.rows[0]) : null;
  }

  async recordPlatformUsageMeter(
    input: Omit<PlatformUsageMeterRecord, "id" | "createdAt">
  ): Promise<PlatformUsageMeterRecord | null> {
    const id = newId("pmtr");
    const createdAt = new Date().toISOString();
    const res = await this.pool.query(
      `INSERT INTO platform_usage_meters (
        id, organisation_id, subscription_id, metric_type, reference_entity_id,
        quantity, stripe_meter_event_id, idempotency_key, status, error_message, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT DO NOTHING RETURNING *`,
      [
        id,
        input.organisationId,
        input.subscriptionId,
        input.metricType,
        input.referenceEntityId,
        input.quantity,
        input.stripeMeterEventId,
        input.idempotencyKey,
        input.status,
        input.errorMessage,
        createdAt,
      ]
    );
    return res.rows[0] ? mapPlatformMeterRow(res.rows[0]) : null;
  }

  async listPlatformUsageMeters(orgId?: string): Promise<PlatformUsageMeterRecord[]> {
    const res = orgId
      ? await this.pool.query(
          `SELECT * FROM platform_usage_meters WHERE organisation_id = $1 ORDER BY created_at DESC`,
          [orgId]
        )
      : await this.pool.query(
          `SELECT * FROM platform_usage_meters ORDER BY created_at DESC LIMIT 100`
        );
    return res.rows.map(mapPlatformMeterRow);
  }

  async recordFinancialOperationJob(
    input: Omit<FinancialOperationJobRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<FinancialOperationJobRecord> {
    const now = new Date().toISOString();
    const id = newId("fjob");
    const res = await this.pool.query(
      `INSERT INTO financial_operation_jobs (
        id, operation_type, entity_id, idempotency_key, state,
        attempt_count, last_error, result_json, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (idempotency_key) DO UPDATE SET id = financial_operation_jobs.id
      RETURNING *`,
      [
        id,
        input.operationType,
        input.entityId,
        input.idempotencyKey,
        input.state,
        input.attemptCount,
        input.lastError,
        input.resultJson ? JSON.stringify(input.resultJson) : null,
        now,
        now,
      ]
    );
    return mapOpJobRow(res.rows[0]);
  }

  async updateFinancialOperationJob(input: {
    id: string;
    state: FinancialOperationJobRecord["state"];
    attemptCount?: number;
    lastError?: string | null;
    resultJson?: Record<string, unknown> | null;
  }): Promise<FinancialOperationJobRecord> {
    const now = new Date().toISOString();
    const res = await this.pool.query(
      `UPDATE financial_operation_jobs SET
        state = $1, attempt_count = COALESCE($2, attempt_count),
        last_error = $3, result_json = COALESCE($4, result_json), updated_at = $5
      WHERE id = $6 RETURNING *`,
      [
        input.state,
        input.attemptCount ?? null,
        input.lastError ?? null,
        input.resultJson ? JSON.stringify(input.resultJson) : null,
        now,
        input.id,
      ]
    );
    return mapOpJobRow(res.rows[0]);
  }

  async listFinancialOperationJobs(
    entityId?: string
  ): Promise<FinancialOperationJobRecord[]> {
    const res = entityId
      ? await this.pool.query(
          `SELECT * FROM financial_operation_jobs WHERE entity_id = $1 ORDER BY created_at DESC`,
          [entityId]
        )
      : await this.pool.query(
          `SELECT * FROM financial_operation_jobs ORDER BY created_at DESC LIMIT 100`
        );
    return res.rows.map(mapOpJobRow);
  }
}

export async function getStripeFirstStore(): Promise<StripeFirstStore> {
  if (isPostgresConfigured()) {
    const pool = getPostgresPool(process.env.DATABASE_URL!.trim());
    await ensurePostgresSchemaReady(pool);
    return new PostgresStripeFirstStore(pool);
  }
  return new SqliteStripeFirstStore(getDefaultSqliteDb());
}
