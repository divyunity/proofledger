import type {
  AcceptancePolicyVersionRecord,
  ActorType,
  AuditEventRecord,
  BillableIdentityAllocationRecord,
  ContractMemberRecord,
  ContractRecord,
  ContractStatus,
  DeliverableRecord,
  DeliverableStatus,
  NotificationRecord,
  OrganisationRecord,
  PaymentAttemptOperation,
  PaymentAttemptStatus,
  PaymentGatewayKind,
  ReferenceItemRecord,
  SettlementItemRecord,
  SettlementRecord,
  SettlementStatus,
  StripeEventRecord,
  StripePaymentAttemptRecord,
  SubmissionRecord,
  SubmissionStatus,
  UserRecord,
  VerificationReceiptRecord,
} from "@/lib/types/domain";

export interface CreateContractInput {
  contract: ContractRecord;
  policy: AcceptancePolicyVersionRecord;
  referenceItems: ReferenceItemRecord[];
  members: ContractMemberRecord[];
  actor: { id: string; role: ActorType };
}

export interface CreateSubmissionWithDeliverablesInput {
  submission: SubmissionRecord;
  deliverables: DeliverableRecord[];
  supersededDeliverableIds: string[];
  nextContractStatus: ContractStatus;
  actor: { id: string; role: ActorType };
}

export interface SaveVerificationRunInput {
  contractId: string;
  submissionId: string;
  submissionStatus: SubmissionStatus;
  deliverableUpdates: Array<{ id: string; status: DeliverableStatus }>;
  receiptsToInsert: VerificationReceiptRecord[];
  supersededReceiptUpdates: Array<{ id: string; supersededByReceiptId: string }>;
  nextContractStatus: ContractStatus;
  actor: { id: string; role: ActorType };
  summary: Record<string, unknown>;
}

export interface ApplyHumanReviewInput {
  contractId: string;
  originalReceiptId: string;
  allowedOriginalVerdicts?: VerificationReceiptRecord["verdict"][];
  newReceipt: VerificationReceiptRecord;
  deliverableId: string;
  deliverableStatus: DeliverableStatus;
  nextContractStatus: ContractStatus;
  actor: { id: string; role: ActorType };
}

export interface CreateSettlementSnapshotInput {
  settlement: SettlementRecord;
  items: SettlementItemRecord[];
  allocations: BillableIdentityAllocationRecord[];
  actor: { id: string; role: ActorType };
}

export interface RecordStripeEventInput {
  event: StripeEventRecord;
  settlementUpdate?: {
    settlementId: string;
    status: SettlementStatus;
    capturedAmountMinor?: number;
    reconciledAt?: string | null;
    releaseAllocations?: boolean;
    markAllocationsSettled?: boolean;
  };
  contractUpdate?: {
    contractId: string;
    status: ContractStatus;
    authorisedAmountMinor?: number;
    authorisationExpiresAt?: string | null;
    stripePaymentIntentId?: string | null;
  };
  auditEvent?: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    eventType: string;
    payload: Record<string, unknown>;
  };
  notifications?: Omit<NotificationRecord, "id" | "isRead" | "createdAt">[];
}

export interface SimulatedIntentRow {
  id: string;
  contractId: string;
  amountMinor: number;
  amountCapturableMinor: number;
  amountReceivedMinor: number;
  currency: string;
  captureMethod: string;
  status: "requires_payment_method" | "requires_capture" | "succeeded" | "canceled";
  clientSecret: string;
  expiresAt: string;
  metadata: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ProofLedgerRepository {
  seedDemoWorkspace(): Promise<void>;
  resetDemoFixturesOnly(): Promise<{ deletedContracts: number; preservedSandboxContracts: number }>;

  // Organisations & Users
  listDemoUsers(): Promise<Array<UserRecord & { organisationName: string; organisationKind: string }>>;
  getUserById(userId: string): Promise<UserRecord | null>;
  getOrganisationById(orgId: string): Promise<OrganisationRecord | null>;

  // Contracts & Policies & Private References
  createContractWithPolicyAndReferences(input: CreateContractInput): Promise<ContractRecord>;
  listContractsForUser(user: UserRecord): Promise<ContractRecord[]>;
  listAllContractsForAdmin(): Promise<ContractRecord[]>;
  getContractById(contractId: string): Promise<ContractRecord | null>;
  getContractMembers(contractId: string): Promise<ContractMemberRecord[]>;
  getAcceptancePolicyById(policyId: string): Promise<AcceptancePolicyVersionRecord | null>;
  listAcceptancePolicies(contractId: string): Promise<AcceptancePolicyVersionRecord[]>;
  getReferenceItems(contractId: string, policyVersion: number): Promise<ReferenceItemRecord[]>;
  updateContractAuthState(input: {
    contractId: string;
    status: ContractStatus;
    stripePaymentIntentId?: string | null;
    authorisedAmountMinor?: number;
    authorisationExpiresAt?: string | null;
    paymentGateway?: PaymentGatewayKind | null;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord>;
  updateContractTerms(input: {
    contractId: string;
    orderedQuantity?: number;
    unitPriceMinor?: number;
    maximumAmountMinor?: number;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord>;
  updateContractStatus(input: {
    contractId: string;
    status: ContractStatus;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord>;

  // Submissions & Deliverables
  listSubmissions(contractId: string): Promise<SubmissionRecord[]>;
  getSubmissionById(submissionId: string): Promise<SubmissionRecord | null>;
  getNextSubmissionNumber(contractId: string): Promise<number>;
  createSubmissionWithDeliverables(input: CreateSubmissionWithDeliverablesInput): Promise<SubmissionRecord>;
  listDeliverables(contractId: string): Promise<DeliverableRecord[]>;
  getDeliverableById(deliverableId: string): Promise<DeliverableRecord | null>;

  // Verification Receipts & Human Review
  saveVerificationRun(input: SaveVerificationRunInput): Promise<void>;
  listVerificationReceipts(contractId: string, includeHistory?: boolean): Promise<VerificationReceiptRecord[]>;
  getVerificationReceiptById(receiptId: string): Promise<VerificationReceiptRecord | null>;
  applyHumanReview(input: ApplyHumanReviewInput): Promise<VerificationReceiptRecord>;

  // Settlements & Allocations
  createSettlementSnapshot(input: CreateSettlementSnapshotInput): Promise<SettlementRecord>;
  listSettlements(contractId: string): Promise<SettlementRecord[]>;
  listAllSettlementsForAdmin(): Promise<SettlementRecord[]>;
  getSettlementById(settlementId: string): Promise<SettlementRecord | null>;
  getSettlementByPaymentIntentId(paymentIntentId: string): Promise<SettlementRecord | null>;
  listSettlementItems(settlementId: string): Promise<SettlementItemRecord[]>;
  listActiveAllocations(contractId: string): Promise<BillableIdentityAllocationRecord[]>;
  approveSettlement(input: {
    settlementId: string;
    approvedBy: string;
    approvedAt: string;
    unresolvedAcknowledged: boolean;
    actor: { id: string; role: ActorType };
  }): Promise<SettlementRecord>;
  updateSettlementState(input: {
    settlementId: string;
    status: SettlementStatus;
    capturedAmountMinor?: number;
    reconciledAt?: string | null;
    releaseAllocations?: boolean;
    markAllocationsSettled?: boolean;
    contractStatus?: ContractStatus;
    contractAuthorisedAmountMinor?: number;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<SettlementRecord>;

  // Payment Attempts & Webhooks
  createPaymentAttempt(input: {
    contractId: string;
    settlementId: string | null;
    operation: PaymentAttemptOperation;
    paymentGateway: PaymentGatewayKind;
    stripePaymentIntentId: string | null;
    idempotencyKey: string;
    amountMinor: number;
    currency: string;
    status: PaymentAttemptStatus;
  }): Promise<StripePaymentAttemptRecord>;
  getPaymentAttemptByIdempotencyKey(idempotencyKey: string): Promise<StripePaymentAttemptRecord | null>;
  updatePaymentAttempt(input: {
    id: string;
    status: PaymentAttemptStatus;
    stripePaymentIntentId?: string | null;
    stripeStatus?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<StripePaymentAttemptRecord>;
  listPaymentAttempts(contractId: string): Promise<StripePaymentAttemptRecord[]>;
  getStripeEventById(stripeEventId: string): Promise<StripeEventRecord | null>;
  listStripeEvents(limit?: number): Promise<StripeEventRecord[]>;
  recordStripeEventTransactionally(input: RecordStripeEventInput): Promise<StripeEventRecord>;

  // Audit Events & Notifications
  appendAuditEvent(input: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<AuditEventRecord>;
  listAuditEvents(contractId: string): Promise<AuditEventRecord[]>;
  listRecentAuditEventsForAdmin(limit?: number): Promise<AuditEventRecord[]>;
  createNotification(
    input: Omit<NotificationRecord, "id" | "isRead" | "createdAt">
  ): Promise<NotificationRecord | null>;
  listNotificationsForUser(userId: string): Promise<NotificationRecord[]>;
  markNotificationsRead(userId: string, notificationIds?: string[]): Promise<number>;

  // Isolated Local Simulator Persistence
  upsertSimulatedIntent(intent: SimulatedIntentRow): Promise<SimulatedIntentRow>;
  getSimulatedIntent(id: string): Promise<SimulatedIntentRow | null>;
}
