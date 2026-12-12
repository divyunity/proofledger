import type { ActorType, Role } from "@/lib/types/domain";
import type {
  AuthUserProfile,
  BackgroundJobRecord,
  BillingUsageReportRecord,
  ConnectStatus,
  ConnectTransferPayoutRecord,
  ContractMilestone,
  ContractNegotiationEvent,
  ContractV2Metadata,
  DisputeMessageRecord,
  DisputeRecord,
  DisputeStatus,
  EmailOutboxRecord,
  NotificationPreferenceRecord,
  OrganisationInvitation,
  OrganisationMembership,
  OrganisationProfile,
  RefundOrAdjustmentRecord,
  SecurityEventRecord,
  StripeInvoiceRecord,
} from "@/lib/types/v2";

export interface V2EcosystemStore {
  seedV2Defaults(): Promise<void>;

  // Organisations & Profiles
  listOrganisations(kind?: string): Promise<OrganisationProfile[]>;
  getOrganisationProfile(orgId: string): Promise<OrganisationProfile | null>;
  updateOrganisationProfile(input: {
    organisationId: string;
    name?: string;
    description?: string;
    serviceCapabilities?: string[];
    stripeCustomerId?: string | null;
    stripeConnectAccountId?: string | null;
    connectStatus?: ConnectStatus;
    isSuspended?: boolean;
  }): Promise<OrganisationProfile>;

  // Auth, Users, Sessions & Invitations
  getUserAuthRowByEmail(email: string): Promise<{
    user: AuthUserProfile;
    passwordHash: string | null;
  } | null>;
  getUserAuthProfile(userId: string): Promise<AuthUserProfile | null>;
  listAllUsersForAdmin(): Promise<AuthUserProfile[]>;
  createUserAndOrganisation(input: {
    userId: string;
    email: string;
    displayName: string;
    passwordHash: string;
    role: Role;
    organisationId: string;
    organisationName: string;
    organisationKind: OrganisationProfile["kind"];
    serviceCapabilities: string[];
    createNewOrg: boolean;
  }): Promise<AuthUserProfile>;
  createUserSession(input: {
    userId: string;
    activeOrganisationId: string;
    tokenHash: string;
    expiresAt: string;
    userAgent: string | null;
    ipAddress: string | null;
  }): Promise<string>;
  resolveActiveSessionByTokenHash(tokenHash: string): Promise<{
    sessionId: string;
    user: AuthUserProfile;
    activeOrganisation: OrganisationProfile;
    memberRole: Role;
  } | null>;
  revokeSessionByTokenHash(tokenHash: string): Promise<void>;
  revokeAllUserSessions(userId: string): Promise<void>;
  switchSessionOrganisation(sessionId: string, organisationId: string): Promise<void>;
  createAuthToken(input: {
    userId: string;
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET";
    tokenHash: string;
    expiresAt: string;
  }): Promise<void>;
  consumeAuthToken(
    tokenHash: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<string | null>;
  invalidateUnusedAuthTokens(
    userId: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<void>;
  markEmailVerified(userId: string): Promise<void>;
  updateUserPassword(userId: string, passwordHash: string): Promise<void>;
  updateUserProfile(userId: string, displayName: string): Promise<AuthUserProfile>;
  setUserStatus(userId: string, status: AuthUserProfile["status"]): Promise<void>;
  listUserMemberships(userId: string): Promise<OrganisationMembership[]>;
  listOrgMembers(
    organisationId: string
  ): Promise<
    Array<OrganisationMembership & { email: string; displayName: string; userStatus: string }>
  >;
  upsertOrgMembership(input: {
    organisationId: string;
    userId: string;
    role: Role;
  }): Promise<void>;
  updateOrgMemberRoleAndStatus(input: {
    organisationId: string;
    userId: string;
    role: Role;
    isActive: boolean;
  }): Promise<void>;
  createOrgInvitation(input: {
    organisationId: string;
    email: string;
    role: Role;
    invitedBy: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<OrganisationInvitation>;
  listOrgInvitations(organisationId: string): Promise<OrganisationInvitation[]>;
  acceptOrgInvitation(
    tokenHash: string,
    userId: string,
    userEmail: string
  ): Promise<OrganisationInvitation | null>;
  recordSecurityEvent(input: {
    userId: string | null;
    organisationId: string | null;
    eventType: string;
    severity?: "INFO" | "WARN" | "HIGH";
    details?: Record<string, unknown>;
    ipAddress?: string | null;
  }): Promise<SecurityEventRecord>;
  listSecurityEvents(limit?: number): Promise<SecurityEventRecord[]>;

  // Contract v2 Metadata, Negotiation & Milestones
  upsertContractV2Metadata(meta: ContractV2Metadata): Promise<ContractV2Metadata>;
  getContractV2Metadata(contractId: string): Promise<ContractV2Metadata | null>;
  addNegotiationEvent(input: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    action: ContractNegotiationEvent["action"];
    proposedTerms: Record<string, unknown>;
    message: string;
  }): Promise<ContractNegotiationEvent>;
  listNegotiationEvents(contractId: string): Promise<ContractNegotiationEvent[]>;
  createMilestone(input: {
    contractId: string;
    sequenceNo?: number;
    title: string;
    targetQuantity: number;
    amountMinor: number;
    dueDate: string | null;
  }): Promise<ContractMilestone>;
  listMilestones(contractId: string): Promise<ContractMilestone[]>;

  // Disputes
  createDispute(
    input: Omit<DisputeRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<DisputeRecord>;
  listDisputes(filter?: { contractId?: string; reviewerId?: string }): Promise<DisputeRecord[]>;
  getDisputeById(disputeId: string): Promise<DisputeRecord | null>;
  updateDispute(input: {
    disputeId: string;
    status: DisputeStatus;
    buyerResponse?: string | null;
    assignedReviewerId?: string | null;
    resolutionSummary?: string | null;
    resolvedBy?: string | null;
    resolvedAt?: string | null;
  }): Promise<DisputeRecord>;
  addDisputeMessage(input: {
    disputeId: string;
    authorId: string;
    authorRole: ActorType;
    body: string;
    attachments?: string[];
  }): Promise<DisputeMessageRecord>;
  listDisputeMessages(disputeId: string): Promise<DisputeMessageRecord[]>;

  // Billing, Invoices, Refunds, Adjustments & Connect
  recordBillingUsageReport(
    input: Omit<BillingUsageReportRecord, "id" | "createdAt">
  ): Promise<BillingUsageReportRecord>;
  listBillingUsageReports(contractId?: string): Promise<BillingUsageReportRecord[]>;
  markBillingUsageReportsInvoiced(reportIds: string[]): Promise<void>;
  upsertStripeInvoice(
    input: Omit<StripeInvoiceRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripeInvoiceRecord>;
  listStripeInvoices(contractId?: string): Promise<StripeInvoiceRecord[]>;
  createRefundOrAdjustment(
    input: Omit<RefundOrAdjustmentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<RefundOrAdjustmentRecord>;
  listRefundsAndAdjustments(contractId?: string): Promise<RefundOrAdjustmentRecord[]>;
  recordConnectTransferOrPayout(
    input: Omit<ConnectTransferPayoutRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<ConnectTransferPayoutRecord>;
  listConnectTransfersAndPayouts(vendorOrgId?: string): Promise<ConnectTransferPayoutRecord[]>;

  // Outbox, Notification Prefs, Background Jobs & System Config
  getNotificationPreferences(userId: string): Promise<NotificationPreferenceRecord>;
  updateNotificationPreferences(
    input: NotificationPreferenceRecord
  ): Promise<NotificationPreferenceRecord>;
  enqueueEmailOutbox(input: {
    userId: string | null;
    recipientEmail: string;
    templateKey: string;
    subject: string;
    bodyText: string;
    dedupeKey: string;
  }): Promise<EmailOutboxRecord | null>;
  updateEmailOutboxStatus(input: {
    id: string;
    status: EmailOutboxRecord["status"];
    provider: string | null;
    providerMessageId: string | null;
    error: string | null;
  }): Promise<void>;
  listEmailOutbox(userId?: string, limit?: number): Promise<EmailOutboxRecord[]>;
  createBackgroundJob(input: {
    jobType: string;
    contractId: string | null;
    payload: Record<string, unknown>;
  }): Promise<BackgroundJobRecord>;
  updateBackgroundJob(input: {
    id: string;
    status: BackgroundJobRecord["status"];
    progressPct: number;
    result?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }): Promise<BackgroundJobRecord>;
  listBackgroundJobs(contractId?: string): Promise<BackgroundJobRecord[]>;
  listSystemConfig(): Promise<
    Array<{ key: string; value: unknown; updatedBy: string | null; updatedAt: string }>
  >;
  getSystemConfigValue<T>(key: string): Promise<T | null>;
  upsertSystemConfig(key: string, value: unknown, updatedBy: string): Promise<void>;
  createPlatformAlert(input: {
    recipientUserId: string;
    recipientRole: Role;
    eventType: string;
    title: string;
    message: string;
    destinationPath: string;
    dedupeKey: string;
  }): Promise<void>;
  listPlatformAlertsForUser(userId: string): Promise<
    Array<{
      id: string;
      contractId: string | null;
      recipientUserId: string;
      recipientRole: Role;
      eventType: string;
      title: string;
      message: string;
      destinationPath: string;
      isRead: boolean;
      createdAt: string;
    }>
  >;
  markPlatformAlertsRead(userId: string, alertIds?: string[]): Promise<number>;
}
