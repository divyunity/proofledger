export type Role = "BUYER" | "VENDOR" | "REVIEWER" | "ADMIN";
export type ActorType = Role | "SYSTEM";

export type OrgKind = "BUYER" | "VENDOR" | "QA" | "PLATFORM";
export type WorkspaceScope = "DEMO" | "SANDBOX";

export type ContractStatus =
  | "DRAFT"
  | "AWAITING_AUTHORISATION"
  | "AUTHORISED"
  | "SUBMITTED"
  | "VERIFIED"
  | "REVIEW_REQUIRED"
  | "APPROVED"
  | "CAPTURE_PENDING"
  | "SETTLED"
  | "RELEASED"
  | "PAYMENT_FAILED"
  | "AUTHORISATION_EXPIRED"
  | "CANCELLED"
  | "RECONCILIATION_REQUIRED";

export type SubmissionStatus = "UPLOADED" | "VERIFIED" | "FAILED";

export type DeliverableStatus =
  | "PENDING"
  | "ACCEPTED"
  | "REJECTED"
  | "DUPLICATE"
  | "REVIEW_REQUIRED"
  | "SUPERSEDED";

export type ReceiptVerdict =
  | "ACCEPTED"
  | "REJECTED"
  | "DUPLICATE"
  | "REVIEW_REQUIRED"
  | "SUPERSEDED";

export type VerificationMethod = "DETERMINISTIC" | "HUMAN_REVIEW" | "AI_ADVISORY";

export type SettlementMode = "MANUAL_CAPTURE" | "METERED_BILLING";

export type PaymentGatewayKind = "STRIPE_SANDBOX" | "LOCAL_SIMULATOR";

export type SettlementStatus =
  | "SNAPSHOT_CREATED"
  | "APPROVED"
  | "CAPTURE_PENDING"
  | "SETTLED"
  | "CANCELLED"
  | "PAYMENT_FAILED"
  | "RECONCILIATION_REQUIRED";

export type AllocationStatus = "LOCKED" | "SETTLED" | "RELEASED_ON_CANCEL";

export type PaymentAttemptOperation =
  | "AUTHORIZE"
  | "REAUTHORIZE"
  | "CAPTURE"
  | "CANCEL"
  | "RECONCILE";

export type PaymentAttemptStatus =
  | "PENDING"
  | "SUCCEEDED"
  | "FAILED"
  | "UNCERTAIN_TIMEOUT";

export type StripeEventProcessingStatus =
  | "PROCESSED"
  | "IGNORED_DUPLICATE"
  | "RECONCILIATION_MISMATCH"
  | "REJECTED_LIVEMODE"
  | "UNMATCHED";

export type ReasonCode =
  | "VALID_REFERENCE_MATCH"
  | "HUMAN_APPROVED"
  | "HUMAN_REJECTED"
  | "INVALID_SCHEMA"
  | "UNKNOWN_SOURCE_IDENTITY"
  | "DUPLICATE_BILLABLE_IDENTITY"
  | "INVALID_PERMITTED_LABEL"
  | "REFERENCE_MISMATCH"
  | "MISSING_REFERENCE_EVIDENCE"
  | "LOW_ADVISORY_CONFIDENCE"
  | "SUPERSEDED_BY_CORRECTION"
  | "AI_ADVISORY_FLAG"
  | "CAPACITY_EXCEEDED";

export const USD_MINIMUM_SETTLEMENT_MINOR = 50;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_DEMO_RECORDS = 1000;

export const ALLOWED_CONTRACT_TRANSITIONS: Record<ContractStatus, ContractStatus[]> = {
  DRAFT: ["AWAITING_AUTHORISATION", "CANCELLED"],
  AWAITING_AUTHORISATION: ["AUTHORISED", "PAYMENT_FAILED", "CANCELLED"],
  AUTHORISED: ["SUBMITTED", "AUTHORISATION_EXPIRED", "CANCELLED"],
  SUBMITTED: ["VERIFIED", "REVIEW_REQUIRED", "AUTHORISATION_EXPIRED", "CANCELLED"],
  VERIFIED: [
    "SUBMITTED", // versioned correction before approval
    "VERIFIED",
    "REVIEW_REQUIRED",
    "APPROVED",
    "CANCELLED",
    "AUTHORISATION_EXPIRED",
  ],
  REVIEW_REQUIRED: [
    "SUBMITTED", // versioned correction
    "VERIFIED",
    "REVIEW_REQUIRED",
    "APPROVED",
    "CANCELLED",
    "AUTHORISATION_EXPIRED",
  ],
  APPROVED: ["CAPTURE_PENDING", "CANCELLED", "AUTHORISATION_EXPIRED", "PAYMENT_FAILED"],
  CAPTURE_PENDING: [
    "SETTLED",
    "RELEASED",
    "PAYMENT_FAILED",
    "RECONCILIATION_REQUIRED",
    "CANCELLED",
  ],
  SETTLED: ["RELEASED", "RECONCILIATION_REQUIRED"],
  RELEASED: ["RELEASED"],
  PAYMENT_FAILED: ["AWAITING_AUTHORISATION", "AUTHORISED", "APPROVED", "CAPTURE_PENDING", "CANCELLED"],
  AUTHORISATION_EXPIRED: ["AWAITING_AUTHORISATION", "AUTHORISED", "CANCELLED"],
  CANCELLED: [],
  RECONCILIATION_REQUIRED: ["SETTLED", "RELEASED", "PAYMENT_FAILED", "CANCELLED"],
};

export function assertValidContractTransition(
  from: ContractStatus,
  to: ContractStatus
): void {
  const allowed = ALLOWED_CONTRACT_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      409,
      `Invalid contract state transition from ${from} to ${to}`
    );
  }
}

export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface OrganisationRecord {
  id: string;
  name: string;
  kind: OrgKind;
  isDemoWorkspace: boolean;
  createdAt: string;
}

export interface UserRecord {
  id: string;
  organisationId: string;
  role: Role;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface ContractMemberRecord {
  id: string;
  contractId: string;
  userId: string;
  organisationId: string;
  role: Role;
  createdAt: string;
}

export interface AcceptancePolicyRules {
  permittedLabels: string[];
  minConfidence: number;
  requireReferenceMatch: boolean;
  caseSensitiveIdentity: boolean;
  maxUploadRecords: number;
  allowCorrectionsBeforeApproval: boolean;
}

export interface AcceptancePolicyVersionRecord {
  id: string;
  contractId: string;
  version: number;
  rules: AcceptancePolicyRules;
  policyHash: string;
  referenceDatasetHash: string;
  lockedAt: string;
  createdAt: string;
}

export interface ReferenceItemRecord {
  id: string;
  contractId: string;
  policyVersion: number;
  sourceId: string;
  billableIdentity: string;
  expectedLabel: string | null;
  referenceHash: string;
  createdAt: string;
}

export interface ContractRecord {
  id: string;
  buyerOrgId: string;
  vendorOrgId: string;
  buyerId: string;
  vendorId: string;
  reviewerId: string | null;
  workspaceScope: WorkspaceScope;
  title: string;
  description: string;
  orderedQuantity: number;
  unitPriceMinor: number;
  maximumAmountMinor: number;
  currency: string;
  settlementMode: SettlementMode;
  status: ContractStatus;
  policyVersion: number;
  activePolicyId: string | null;
  stripePaymentIntentId: string | null;
  authorisedAmountMinor: number;
  authorisationExpiresAt: string | null;
  paymentGateway: PaymentGatewayKind | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionRecord {
  id: string;
  contractId: string;
  vendorId: string;
  submissionNumber: number;
  fileName: string;
  fileFormat: "json" | "csv";
  storageKey: string;
  fileHash: string;
  rawRecordCount: number;
  status: SubmissionStatus;
  isCorrection: boolean;
  submittedAt: string;
}

export interface DeliverablePayload {
  record_id: string;
  source_id: string;
  label: string;
  confidence?: number;
  metadata?: Record<string, unknown>;
}

export interface DeliverableRecord {
  id: string;
  contractId: string;
  submissionId: string;
  sourceId: string;
  billableIdentity: string;
  version: number;
  isCurrent: boolean;
  supersedesDeliverableId: string | null;
  payload: Record<string, unknown>;
  contentHash: string;
  status: DeliverableStatus;
  createdAt: string;
}

export interface VerificationReceiptRecord {
  id: string;
  contractId: string;
  submissionId: string;
  deliverableId: string;
  billableIdentity: string;
  policyId: string;
  policyVersion: number;
  verdict: ReceiptVerdict;
  reasonCodes: ReasonCode[];
  reasonSummary: string;
  evidenceHash: string;
  verificationMethod: VerificationMethod;
  reviewerId: string | null;
  reviewJustification: string | null;
  billableAmountMinor: number;
  isCurrent: boolean;
  supersededByReceiptId: string | null;
  createdAt: string;
}

export interface SettlementRecord {
  id: string;
  contractId: string;
  stripePaymentIntentId: string;
  paymentGateway: PaymentGatewayKind;
  settlementMode: SettlementMode;
  authorisedAmountMinor: number;
  approvedAmountMinor: number;
  capturedAmountMinor: number;
  currency: string;
  receiptSnapshotHash: string;
  excludedUnresolvedCount: number;
  unresolvedAcknowledged: boolean;
  status: SettlementStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  reconciledAt: string | null;
  createdAt: string;
}

export interface SettlementItemRecord {
  id: string;
  settlementId: string;
  verificationReceiptId: string;
  billableIdentity: string;
  billableAmountMinor: number;
}

export interface BillableIdentityAllocationRecord {
  id: string;
  contractId: string;
  billableIdentity: string;
  settlementId: string;
  verificationReceiptId: string;
  settlementMode: SettlementMode;
  allocatedAmountMinor: number;
  status: AllocationStatus;
  createdAt: string;
}

export interface StripePaymentAttemptRecord {
  id: string;
  contractId: string;
  settlementId: string | null;
  operation: PaymentAttemptOperation;
  paymentGateway: PaymentGatewayKind;
  stripePaymentIntentId: string | null;
  idempotencyKey: string;
  amountMinor: number;
  currency: string;
  status: PaymentAttemptStatus;
  stripeStatus: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StripeEventRecord {
  stripeEventId: string;
  eventType: string;
  livemode: boolean;
  paymentIntentId: string | null;
  settlementId: string | null;
  processingStatus: StripeEventProcessingStatus;
  payloadHash: string;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string;
}

export interface AuditEventRecord {
  id: string;
  contractId: string;
  sequenceNo: number;
  actorId: string;
  actorRole: ActorType;
  eventType: string;
  payload: Record<string, unknown>;
  previousHash: string;
  eventHash: string;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  contractId: string;
  recipientUserId: string;
  recipientRole: Role;
  eventType: string;
  title: string;
  message: string;
  destinationPath: string;
  dedupeKey: string;
  isRead: boolean;
  createdAt: string;
}

export interface SessionActor {
  userId: string;
  organisationId: string;
  role: Role;
  email: string;
  displayName: string;
  isDemoWorkspace: boolean;
  authMode?: "REAL_SESSION" | "DEMO_SESSION";
  emailVerified?: boolean;
  sessionId?: string;
}
