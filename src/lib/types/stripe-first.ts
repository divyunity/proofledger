import type { Role } from "@/lib/types/domain";

export type StripeCapabilityStatus =
  | "VERIFIED"
  | "AVAILABLE"
  | "CONFIGURED"
  | "RESTRICTED"
  | "UNSUPPORTED"
  | "MISSING_CREDENTIALS";

export interface StripeCapabilityEntry {
  key: string;
  label: string;
  category:
    | "PLATFORM"
    | "BUYER_ONBOARDING"
    | "CONNECT_PAYOUTS"
    | "PAYMENTS_RISK"
    | "BILLING_RECONCILIATION"
    | "DISPUTES_GLOBAL";
  status: StripeCapabilityStatus;
  detail: string;
  blockerReason: string | null;
  verifiedAt: string;
}

export interface StripeCapabilitySnapshot {
  id: string;
  paymentMode: "STRIPE_TEST_SANDBOX" | "LOCAL_SANDBOX_SIMULATOR" | "CONFIGURATION_ERROR";
  accountId: string | null;
  country: string | null;
  defaultCurrency: string | null;
  apiVersion: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  connectEnabled: boolean;
  connectBlocker: string | null;
  fxQuotesSupported: boolean;
  capabilities: StripeCapabilityEntry[];
  checkedAt: string;
}

export interface BuyerPaymentMethodRecord {
  id: string;
  organisationId: string;
  stripeCustomerId: string;
  stripeSetupIntentId: string | null;
  stripePaymentMethodId: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  funding: string | null;
  isDefault: boolean;
  status: "ACTIVE" | "DETACHED";
  consentRecordedAt: string;
  createdAt: string;
}

export interface ConnectOnboardingSessionRecord {
  id: string;
  vendorOrgId: string;
  stripeConnectAccountId: string;
  country: string;
  accountType: "express" | "custom";
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  transfersCapability: string;
  requirementsCurrentlyDue: string[];
  requirementsDisabledReason: string | null;
  lastAccountLinkUrl: string | null;
  accountLinkExpiresAt: string | null;
  lastSyncedAt: string;
  createdAt: string;
}

export type SettlementPlanStatus =
  | "DRAFT"
  | "RISK_HOLD"
  | "APPROVED"
  | "CAPTURE_PENDING"
  | "CAPTURED_DISTRIBUTING"
  | "PARTIALLY_DISTRIBUTED"
  | "SETTLED"
  | "FAILED"
  | "CANCELLED";

export type FeeFundingPolicy =
  | "BUYER_ABSORBS_FEES"
  | "DEDUCT_PLATFORM_FEE_FROM_GROSS";

export type AllocationTransferStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "SUCCEEDED"
  | "FAILED"
  | "BLOCKED_NOT_ELIGIBLE"
  | "PARTIALLY_REVERSED"
  | "REVERSED";

export interface SettlementPlanRecord {
  id: string;
  buyerOrgId: string;
  workspaceScope: "DEMO" | "SANDBOX";
  title: string;
  currency: string;
  status: SettlementPlanStatus;
  paymentGateway: "STRIPE_SANDBOX" | "LOCAL_SIMULATOR";
  feeFundingPolicy: FeeFundingPolicy;
  authorisedAmountMinor: number;
  verifiedCaptureMinor: number;
  uncapturedAuthorisationMinor: number;
  totalGrossVendorMinor: number;
  platformFeeMinor: number;
  providerFeeMinor: number;
  taxMinor: number;
  netDistributableMinor: number;
  stripeCustomerId: string | null;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  transferGroup: string;
  snapshotHash: string | null;
  version: number;
  approvedBy: string | null;
  approvedAt: string | null;
  executedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SettlementPlanAllocationRecord {
  id: string;
  planId: string;
  vendorOrgId: string;
  vendorName: string;
  vendorCountry: string;
  contractId: string;
  settlementId: string | null;
  auditCaseId: string | null;
  sourceCurrency: string;
  targetCurrency: string;
  fxRateNumerator: string | null;
  fxRateDenominator: string | null;
  fxRateProvenance: string | null;
  invoicedMinor: number;
  verifiedGrossMinor: number;
  eligibilityPctBps: number; // e.g. 7500 = 75.00%
  platformFeeMinor: number;
  netTransferMinor: number;
  destinationConnectAccountId: string | null;
  transferStatus: AllocationTransferStatus;
  stripeTransferId: string | null;
  reversedMinor: number;
  errorMessage: string | null;
  evidenceReceiptIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type CombinedRiskDecision =
  | "ALLOW"
  | "HOLD_FOR_REVIEW"
  | "ADJUST_AMOUNT"
  | "REJECT";

export interface StripeRadarOutcome {
  available: boolean;
  riskLevel: string | null; // "normal" | "elevated" | "highest" | "not_assessed" | "unknown"
  riskScore: number | null;
  outcomeType: string | null;
  networkStatus: string | null;
  reason: string | null;
  sellerMessage: string | null;
  reviewState: "NONE" | "OPEN" | "CLOSED" | "UNAVAILABLE";
}

export interface ProofLedgerRiskSignals {
  rejectedReceiptsCount: number;
  duplicateReceiptsCount: number;
  unresolvedReviewCount: number;
  openAuditExposureMinor: number;
  crossVendorOverlapCount: number;
  previouslyPaidFlagsCount: number;
  unverifiedWorkFlagsCount: number;
}

export interface RiskAssessmentRecord {
  id: string;
  entityType: "CONTRACT" | "SETTLEMENT_PLAN";
  entityId: string;
  contractId: string | null;
  planId: string | null;
  paymentIntentId: string | null;
  stripeChargeId: string | null;
  stripeRadar: StripeRadarOutcome;
  proofLedgerSignals: ProofLedgerRiskSignals;
  combinedDecision: CombinedRiskDecision;
  decisionReasons: string[];
  overriddenBy: string | null;
  overrideRole: Role | null;
  overrideReason: string | null;
  evaluatedAt: string;
}

export interface StripeBalanceTransactionRecord {
  id: string; // e.g., txn_...
  sourceStripeId: string; // ch_..., tr_..., re_..., po_...
  contractId: string | null;
  planId: string | null;
  type: string;
  currency: string;
  amountMinor: number;
  feeMinor: number;
  netMinor: number;
  exchangeRate: string | null;
  reportingCategory: string;
  status: string;
  availableOn: string | null;
  syncedAt: string;
}

export interface TransferReversalRecord {
  id: string;
  allocationId: string;
  planId: string;
  vendorOrgId: string;
  stripeTransferId: string;
  stripeReversalId: string | null;
  amountMinor: number;
  currency: string;
  reason: string;
  status: "SUCCEEDED" | "FAILED" | "BLOCKED_INSUFFICIENT_FUNDS" | "BLOCKED_NOT_ELIGIBLE";
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
}

export interface StripePaymentDisputeRecord {
  id: string;
  stripeDisputeId: string;
  stripeChargeId: string | null;
  stripePaymentIntentId: string | null;
  contractId: string | null;
  planId: string | null;
  amountMinor: number;
  currency: string;
  reason: string;
  status: string;
  evidenceDueBy: string | null;
  hasEvidence: boolean;
  pastDue: boolean;
  evidencePacketJson: Record<string, unknown>;
  evidencePacketHash: string | null;
  submittedBy: string | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformSaasSubscriptionRecord {
  id: string;
  organisationId: string;
  planTier: "STARTER" | "GROWTH" | "ENTERPRISE";
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeMeterId: string | null;
  stripeMeterEventName: string | null;
  stripePriceId: string | null;
  unitPriceMinor: number;
  status: "INACTIVE" | "ACTIVE" | "PAST_DUE" | "CANCELED";
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformUsageMeterRecord {
  id: string;
  organisationId: string;
  subscriptionId: string;
  metricType: "VERIFIED_TASK" | "AUDITED_INVOICE" | "SETTLEMENT_PLAN_RUN";
  referenceEntityId: string;
  quantity: number;
  stripeMeterEventId: string | null;
  idempotencyKey: string;
  status: "REPORTED" | "FAILED" | "BLOCKED_NO_SUBSCRIPTION";
  errorMessage: string | null;
  createdAt: string;
}

export interface FinancialOperationJobRecord {
  id: string;
  operationType:
    | "PLAN_CAPTURE"
    | "VENDOR_TRANSFER"
    | "TRANSFER_REVERSAL"
    | "BALANCE_RECONCILIATION"
    | "DISPUTE_EVIDENCE_SUBMIT";
  entityId: string;
  idempotencyKey: string;
  state: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "RETRY_SCHEDULED";
  attemptCount: number;
  lastError: string | null;
  resultJson: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
