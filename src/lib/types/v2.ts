import type { ActorType, Role } from "@/lib/types/domain";

export type PricingModel = "PER_UNIT" | "FIXED_PRICE" | "MILESTONE";
export type BillingCadence = "BATCH" | "RECURRING_USAGE" | "MILESTONE";
export type NegotiationStatus =
  | "DRAFT"
  | "PENDING_VENDOR"
  | "PENDING_BUYER"
  | "MUTUALLY_ACCEPTED"
  | "REJECTED";

export type AdapterType =
  | "DATA_ANNOTATION"
  | "TRANSCRIPTION"
  | "TRANSLATION"
  | "SOFTWARE_QA"
  | "DOCUMENT_EXTRACTION";

export type UserStatus = "ACTIVE" | "SUSPENDED" | "DELETED";

export type ConnectStatus =
  | "NOT_STARTED"
  | "PENDING"
  | "ENABLED"
  | "RESTRICTED"
  | "UNSUPPORTED";

export interface OrganisationProfile {
  id: string;
  name: string;
  slug: string;
  kind: "BUYER" | "VENDOR" | "QA" | "PLATFORM";
  description: string;
  serviceCapabilities: string[];
  stripeCustomerId: string | null;
  stripeConnectAccountId: string | null;
  connectStatus: ConnectStatus;
  isDemoWorkspace: boolean;
  isSuspended: boolean;
  createdAt: string;
}

export interface AuthUserProfile {
  id: string;
  organisationId: string;
  role: Role;
  email: string;
  displayName: string;
  status: UserStatus;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export interface OrganisationMembership {
  id: string;
  organisationId: string;
  organisationName: string;
  organisationKind: string;
  userId: string;
  role: Role;
  isActive: boolean;
  createdAt: string;
}

export interface OrganisationInvitation {
  id: string;
  organisationId: string;
  organisationName?: string;
  email: string;
  role: Role;
  invitedBy: string;
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: string;
  createdAt: string;
}

export interface ContractV2Metadata {
  contractId: string;
  pricingModel: PricingModel;
  billingCadence: BillingCadence;
  negotiationStatus: NegotiationStatus;
  adapterType: AdapterType;
  platformFeeBps: number;
  buyerAcceptedAt: string | null;
  vendorAcceptedAt: string | null;
  stripeCustomerId: string | null;
  stripeProductId: string | null;
  stripePriceId: string | null;
  stripeMeterId: string | null;
  stripeMeterEventName: string | null;
  stripeSubscriptionId: string | null;
}

export interface ContractNegotiationEvent {
  id: string;
  contractId: string;
  actorId: string;
  actorRole: ActorType;
  action: "PROPOSE" | "COUNTER" | "ACCEPT" | "REJECT" | "AMEND";
  proposedTerms: Record<string, unknown>;
  message: string;
  createdAt: string;
}

export interface ContractMilestone {
  id: string;
  contractId: string;
  sequenceNo: number;
  title: string;
  targetQuantity: number;
  amountMinor: number;
  status: "PENDING" | "SUBMITTED" | "VERIFIED" | "SETTLED";
  dueDate: string | null;
  createdAt: string;
}

export type DisputeStatus =
  | "OPEN"
  | "BUYER_RESPONDED"
  | "UNDER_REVIEW"
  | "RESOLVED_ACCEPTED"
  | "RESOLVED_REJECTED"
  | "CLOSED";

export interface DisputeRecord {
  id: string;
  contractId: string;
  verificationReceiptId: string;
  deliverableId: string;
  openedBy: string;
  openedRole: Role;
  reasonCode: string;
  description: string;
  evidence: Record<string, unknown>;
  status: DisputeStatus;
  assignedReviewerId: string | null;
  buyerResponse: string | null;
  resolutionSummary: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DisputeMessageRecord {
  id: string;
  disputeId: string;
  authorId: string;
  authorRole: ActorType;
  body: string;
  attachments: string[];
  createdAt: string;
}

export interface BillingUsageReportRecord {
  id: string;
  contractId: string;
  settlementId: string | null;
  verificationReceiptId: string;
  billableIdentity: string;
  stripeMeterEventId: string;
  quantity: number;
  unitPriceMinor: number;
  status: "REPORTED" | "INVOICED" | "FAILED";
  createdAt: string;
}

export interface StripeInvoiceRecord {
  id: string;
  contractId: string;
  settlementId: string | null;
  stripeInvoiceId: string;
  stripeCustomerId: string;
  amountDueMinor: number;
  amountPaidMinor: number;
  currency: string;
  status: "DRAFT" | "OPEN" | "PAID" | "VOID" | "UNCOLLECTIBLE";
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RefundOrAdjustmentRecord {
  id: string;
  contractId: string;
  settlementId: string;
  kind: "REFUND" | "CREDIT_ADJUSTMENT" | "DEBIT_ADJUSTMENT";
  amountMinor: number;
  currency: string;
  reason: string;
  stripeRefundId: string | null;
  stripePaymentIntentId: string | null;
  status: "PENDING" | "SUCCEEDED" | "FAILED";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectTransferPayoutRecord {
  id: string;
  contractId: string;
  settlementId: string;
  vendorOrgId: string;
  stripeConnectAccountId: string | null;
  stripeTransferId: string | null;
  stripePayoutId: string | null;
  grossAmountMinor: number;
  platformFeeMinor: number;
  netAmountMinor: number;
  currency: string;
  status: "PENDING" | "PAID" | "FAILED" | "BLOCKED_NOT_ELIGIBLE";
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailOutboxRecord {
  id: string;
  userId: string | null;
  recipientEmail: string;
  templateKey: string;
  subject: string;
  bodyText: string;
  dedupeKey: string;
  status: "PENDING" | "SENT" | "FAILED" | "BLOCKED_NO_PROVIDER";
  provider: string | null;
  providerMessageId: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface SecurityEventRecord {
  id: string;
  userId: string | null;
  organisationId: string | null;
  eventType: string;
  severity: "INFO" | "WARN" | "HIGH";
  details: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

export interface BackgroundJobRecord {
  id: string;
  jobType: string;
  contractId: string | null;
  payload: Record<string, unknown>;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
  progressPct: number;
  attempts: number;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationPreferenceRecord {
  userId: string;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  marketingEnabled: boolean;
  updatedAt: string;
}
