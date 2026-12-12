import { canonicalHash, newId } from "@/lib/crypto/hash";
import type {
  ApplyHumanReviewInput,
  CreateContractInput,
  CreateSettlementSnapshotInput,
  CreateSubmissionWithDeliverablesInput,
  ProofLedgerRepository,
  RecordStripeEventInput,
  SaveVerificationRunInput,
  SimulatedIntentRow,
} from "@/lib/db/repository";
import { runImmediateTransaction, type SqliteDb } from "@/lib/db/sqlite-client";
import {
  DomainError,
  type AcceptancePolicyVersionRecord,
  type ActorType,
  type AuditEventRecord,
  type BillableIdentityAllocationRecord,
  type ContractMemberRecord,
  type ContractRecord,
  type ContractStatus,
  type DeliverableRecord,
  type NotificationRecord,
  type OrganisationRecord,
  type PaymentAttemptOperation,
  type PaymentAttemptStatus,
  type PaymentGatewayKind,
  type ReferenceItemRecord,
  type SettlementItemRecord,
  type SettlementRecord,
  type SettlementStatus,
  type StripeEventRecord,
  type StripePaymentAttemptRecord,
  type SubmissionRecord,
  type UserRecord,
  type VerificationReceiptRecord,
} from "@/lib/types/domain";

function nowIso(): string {
  return new Date().toISOString();
}

function mapContractRow(row: Record<string, unknown>): ContractRecord {
  return {
    id: String(row.id),
    buyerOrgId: String(row.buyer_org_id),
    vendorOrgId: String(row.vendor_org_id),
    buyerId: String(row.buyer_id),
    vendorId: String(row.vendor_id),
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    workspaceScope: row.workspace_scope as ContractRecord["workspaceScope"],
    title: String(row.title),
    description: String(row.description),
    orderedQuantity: Number(row.ordered_quantity),
    unitPriceMinor: Number(row.unit_price_minor),
    maximumAmountMinor: Number(row.maximum_amount_minor),
    currency: String(row.currency),
    settlementMode: row.settlement_mode as ContractRecord["settlementMode"],
    status: row.status as ContractStatus,
    policyVersion: Number(row.policy_version),
    activePolicyId: row.active_policy_id ? String(row.active_policy_id) : null,
    stripePaymentIntentId: row.stripe_payment_intent_id
      ? String(row.stripe_payment_intent_id)
      : null,
    authorisedAmountMinor: Number(row.authorised_amount_minor),
    authorisationExpiresAt: row.authorisation_expires_at
      ? String(row.authorisation_expires_at)
      : null,
    paymentGateway: row.payment_gateway
      ? (String(row.payment_gateway) as PaymentGatewayKind)
      : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPolicyRow(row: Record<string, unknown>): AcceptancePolicyVersionRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    version: Number(row.version),
    rules: JSON.parse(String(row.rules_json)),
    policyHash: String(row.policy_hash),
    referenceDatasetHash: String(row.reference_dataset_hash),
    lockedAt: String(row.locked_at),
    createdAt: String(row.created_at),
  };
}

function mapReferenceRow(row: Record<string, unknown>): ReferenceItemRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    policyVersion: Number(row.policy_version),
    sourceId: String(row.source_id),
    billableIdentity: String(row.billable_identity),
    expectedLabel: row.expected_label !== null ? String(row.expected_label) : null,
    referenceHash: String(row.reference_hash),
    createdAt: String(row.created_at),
  };
}

function mapSubmissionRow(row: Record<string, unknown>): SubmissionRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    vendorId: String(row.vendor_id),
    submissionNumber: Number(row.submission_number),
    fileName: String(row.file_name),
    fileFormat: row.file_format as "json" | "csv",
    storageKey: String(row.storage_key),
    fileHash: String(row.file_hash),
    rawRecordCount: Number(row.raw_record_count),
    status: row.status as SubmissionRecord["status"],
    isCorrection: Boolean(row.is_correction),
    submittedAt: String(row.submitted_at),
  };
}

function mapDeliverableRow(row: Record<string, unknown>): DeliverableRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    submissionId: String(row.submission_id),
    sourceId: String(row.source_id),
    billableIdentity: String(row.billable_identity),
    version: Number(row.version),
    isCurrent: Boolean(row.is_current),
    supersedesDeliverableId: row.supersedes_deliverable_id
      ? String(row.supersedes_deliverable_id)
      : null,
    payload: JSON.parse(String(row.payload_json)),
    contentHash: String(row.content_hash),
    status: row.status as DeliverableRecord["status"],
    createdAt: String(row.created_at),
  };
}

function mapReceiptRow(row: Record<string, unknown>): VerificationReceiptRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    submissionId: String(row.submission_id),
    deliverableId: String(row.deliverable_id),
    billableIdentity: String(row.billable_identity),
    policyId: String(row.policy_id),
    policyVersion: Number(row.policy_version),
    verdict: row.verdict as VerificationReceiptRecord["verdict"],
    reasonCodes: JSON.parse(String(row.reason_codes_json)),
    reasonSummary: String(row.reason_summary),
    evidenceHash: String(row.evidence_hash),
    verificationMethod: row.verification_method as VerificationReceiptRecord["verificationMethod"],
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    reviewJustification: row.review_justification
      ? String(row.review_justification)
      : null,
    billableAmountMinor: Number(row.billable_amount_minor),
    isCurrent: Boolean(row.is_current),
    supersededByReceiptId: row.superseded_by_receipt_id
      ? String(row.superseded_by_receipt_id)
      : null,
    createdAt: String(row.created_at),
  };
}

function mapSettlementRow(row: Record<string, unknown>): SettlementRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    stripePaymentIntentId: String(row.stripe_payment_intent_id),
    paymentGateway: row.payment_gateway as PaymentGatewayKind,
    settlementMode: row.settlement_mode as SettlementRecord["settlementMode"],
    authorisedAmountMinor: Number(row.authorised_amount_minor),
    approvedAmountMinor: Number(row.approved_amount_minor),
    capturedAmountMinor: Number(row.captured_amount_minor),
    currency: String(row.currency),
    receiptSnapshotHash: String(row.receipt_snapshot_hash),
    excludedUnresolvedCount: Number(row.excluded_unresolved_count),
    unresolvedAcknowledged: Boolean(row.unresolved_acknowledged),
    status: row.status as SettlementStatus,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    reconciledAt: row.reconciled_at ? String(row.reconciled_at) : null,
    createdAt: String(row.created_at),
  };
}

function mapAttemptRow(row: Record<string, unknown>): StripePaymentAttemptRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    settlementId: row.settlement_id ? String(row.settlement_id) : null,
    operation: row.operation as PaymentAttemptOperation,
    paymentGateway: row.payment_gateway as PaymentGatewayKind,
    stripePaymentIntentId: row.stripe_payment_intent_id
      ? String(row.stripe_payment_intent_id)
      : null,
    idempotencyKey: String(row.idempotency_key),
    amountMinor: Number(row.amount_minor),
    currency: String(row.currency),
    status: row.status as PaymentAttemptStatus,
    stripeStatus: row.stripe_status ? String(row.stripe_status) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapStripeEventRow(row: Record<string, unknown>): StripeEventRecord {
  return {
    stripeEventId: String(row.stripe_event_id),
    eventType: String(row.event_type),
    livemode: Boolean(row.livemode),
    paymentIntentId: row.payment_intent_id ? String(row.payment_intent_id) : null,
    settlementId: row.settlement_id ? String(row.settlement_id) : null,
    processingStatus: row.processing_status as StripeEventRecord["processingStatus"],
    payloadHash: String(row.payload_hash),
    errorMessage: row.error_message ? String(row.error_message) : null,
    receivedAt: String(row.received_at),
    processedAt: String(row.processed_at),
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditEventRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    sequenceNo: Number(row.sequence_no),
    actorId: String(row.actor_id),
    actorRole: row.actor_role as ActorType,
    eventType: String(row.event_type),
    payload: JSON.parse(String(row.payload_json)),
    previousHash: String(row.previous_hash),
    eventHash: String(row.event_hash),
    createdAt: String(row.created_at),
  };
}

function mapNotificationRow(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    recipientUserId: String(row.recipient_user_id),
    recipientRole: row.recipient_role as NotificationRecord["recipientRole"],
    eventType: String(row.event_type),
    title: String(row.title),
    message: String(row.message),
    destinationPath: String(row.destination_path),
    dedupeKey: String(row.dedupe_key),
    isRead: Boolean(row.is_read),
    createdAt: String(row.created_at),
  };
}

function mapSimulatedIntentRow(row: Record<string, unknown>): SimulatedIntentRow {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    amountMinor: Number(row.amount_minor),
    amountCapturableMinor: Number(row.amount_capturable_minor),
    amountReceivedMinor: Number(row.amount_received_minor),
    currency: String(row.currency),
    captureMethod: String(row.capture_method),
    status: row.status as SimulatedIntentRow["status"],
    clientSecret: String(row.client_secret),
    expiresAt: String(row.expires_at),
    metadata: JSON.parse(String(row.metadata_json)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SqliteProofLedgerRepository implements ProofLedgerRepository {
  constructor(private readonly db: SqliteDb) {}

  private appendAuditEventTx(
    conn: SqliteDb,
    input: {
      contractId: string;
      actorId: string;
      actorRole: ActorType;
      eventType: string;
      payload: Record<string, unknown>;
    }
  ): AuditEventRecord {
    const last = conn
      .prepare(
        `SELECT sequence_no, event_hash FROM audit_events WHERE contract_id = ? ORDER BY sequence_no DESC LIMIT 1`
      )
      .get(input.contractId) as { sequence_no: number; event_hash: string } | undefined;

    const sequenceNo = last ? last.sequence_no + 1 : 1;
    const previousHash = last ? last.event_hash : "GENESIS";
    const eventHash = canonicalHash({
      contractId: input.contractId,
      sequenceNo,
      actorId: input.actorId,
      actorRole: input.actorRole,
      eventType: input.eventType,
      payload: input.payload,
      previousHash,
    });
    const id = newId("evt");
    const createdAt = nowIso();

    conn
      .prepare(
        `INSERT INTO audit_events (id, contract_id, sequence_no, actor_id, actor_role, event_type, payload_json, previous_hash, event_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.contractId,
        sequenceNo,
        input.actorId,
        input.actorRole,
        input.eventType,
        JSON.stringify(input.payload),
        previousHash,
        eventHash,
        createdAt
      );

    return {
      id,
      contractId: input.contractId,
      sequenceNo,
      actorId: input.actorId,
      actorRole: input.actorRole,
      eventType: input.eventType,
      payload: input.payload,
      previousHash,
      eventHash,
      createdAt,
    };
  }

  private insertNotificationTx(
    conn: SqliteDb,
    input: Omit<NotificationRecord, "id" | "isRead" | "createdAt">
  ): NotificationRecord | null {
    const id = newId("ntf");
    const createdAt = nowIso();
    const res = conn
      .prepare(
        `INSERT OR IGNORE INTO notifications
         (id, contract_id, recipient_user_id, recipient_role, event_type, title, message, destination_path, dedupe_key, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        id,
        input.contractId,
        input.recipientUserId,
        input.recipientRole,
        input.eventType,
        input.title,
        input.message,
        input.destinationPath,
        input.dedupeKey,
        createdAt
      );

    if (res.changes === 0) {
      return null;
    }
    return {
      ...input,
      id,
      isRead: false,
      createdAt,
    };
  }

  async seedDemoWorkspace(): Promise<void> {
    const ts = nowIso();
    runImmediateTransaction(this.db, (conn) => {
      const insertOrg = conn.prepare(
        `INSERT OR IGNORE INTO organisations (id, name, kind, is_demo_workspace, created_at) VALUES (?, ?, ?, ?, ?)`
      );
      insertOrg.run("org-demo-buyer", "Apex AI Labs", "BUYER", 1, ts);
      insertOrg.run("org-demo-vendor", "LabelCraft Studio", "VENDOR", 1, ts);
      insertOrg.run("org-demo-qa", "Veritas QA", "QA", 1, ts);
      insertOrg.run("org-demo-admin", "ProofLedger Ops", "PLATFORM", 1, ts);
      insertOrg.run("org-other-buyer", "Rogue AI Corp", "BUYER", 0, ts);

      const insertUser = conn.prepare(
        `INSERT OR IGNORE INTO users (id, organisation_id, role, email, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      );
      insertUser.run(
        "usr-buyer-demo",
        "org-demo-buyer",
        "BUYER",
        "buyer@apex-ai.demo",
        "Maya Lin (Buyer · Apex AI Labs)",
        ts
      );
      insertUser.run(
        "usr-vendor-demo",
        "org-demo-vendor",
        "VENDOR",
        "vendor@labelcraft.demo",
        "Devon Patel (Vendor · LabelCraft Studio)",
        ts
      );
      insertUser.run(
        "usr-reviewer-demo",
        "org-demo-qa",
        "REVIEWER",
        "reviewer@veritas-qa.demo",
        "Elena Vance (Reviewer · Veritas QA)",
        ts
      );
      insertUser.run(
        "usr-admin-demo",
        "org-demo-admin",
        "ADMIN",
        "admin@proofledger.demo",
        "Marcus Reid (Admin · ProofLedger Ops)",
        ts
      );
      insertUser.run(
        "usr-other-buyer",
        "org-other-buyer",
        "BUYER",
        "outsider@rogue-ai.demo",
        "Outsider Buyer (Rogue AI Corp)",
        ts
      );
    });
  }

  async resetDemoFixturesOnly(): Promise<{
    deletedContracts: number;
    preservedSandboxContracts: number;
  }> {
    return runImmediateTransaction(this.db, (conn) => {
      const allContracts = conn
        .prepare(`SELECT id, workspace_scope, payment_gateway FROM contracts`)
        .all() as Array<{ id: string; workspace_scope: string; payment_gateway: string | null }>;

      let deletedContracts = 0;
      let preservedSandboxContracts = 0;

      for (const c of allContracts) {
        const hasRealStripeSettlement = conn
          .prepare(
            `SELECT 1 FROM settlements WHERE contract_id = ? AND payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`
          )
          .get(c.id);
        const hasRealStripeAttempts = conn
          .prepare(
            `SELECT 1 FROM stripe_payment_attempts WHERE contract_id = ? AND payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`
          )
          .get(c.id);
        const hasRealStripeBilling = conn
          .prepare(
            `SELECT 1 FROM contract_v2_metadata WHERE contract_id = ? AND (stripe_subscription_id IS NOT NULL OR stripe_meter_id IS NOT NULL) LIMIT 1`
          )
          .get(c.id);
        const hasRealStripePlan = conn
          .prepare(
            `SELECT 1 FROM settlement_plan_allocations spa JOIN settlement_plans sp ON sp.id = spa.plan_id WHERE spa.contract_id = ? AND sp.payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`
          )
          .get(c.id);

        if (
          c.workspace_scope !== "DEMO" ||
          c.payment_gateway === "STRIPE_SANDBOX" ||
          hasRealStripeSettlement ||
          hasRealStripeAttempts ||
          hasRealStripeBilling ||
          hasRealStripePlan
        ) {
          preservedSandboxContracts += 1;
          continue;
        }

        conn.prepare(`DELETE FROM refunds_and_adjustments WHERE contract_id = ?`).run(c.id);
        conn.prepare(`DELETE FROM connect_transfers_and_payouts WHERE contract_id = ?`).run(c.id);
        conn.prepare(`DELETE FROM billing_usage_reports WHERE contract_id = ?`).run(c.id);
        conn.prepare(`DELETE FROM billable_identity_allocations WHERE contract_id = ?`).run(c.id);
        conn
          .prepare(
            `DELETE FROM settlement_items WHERE settlement_id IN (SELECT id FROM settlements WHERE contract_id = ?)`
          )
          .run(c.id);
        conn.prepare(`DELETE FROM simulated_payment_intents WHERE contract_id = ?`).run(c.id);
        conn.prepare(`DELETE FROM contracts WHERE id = ?`).run(c.id);
        deletedContracts += 1;
      }

      conn
        .prepare(
          `DELETE FROM settlement_plans WHERE workspace_scope = 'DEMO' AND payment_gateway != 'STRIPE_SANDBOX' AND stripe_payment_intent_id IS NULL AND stripe_charge_id IS NULL`
        )
        .run();

      return { deletedContracts, preservedSandboxContracts };
    });
  }

  async listDemoUsers(): Promise<
    Array<UserRecord & { organisationName: string; organisationKind: string }>
  > {
    const rows = this.db
      .prepare(
        `SELECT u.*, o.name AS organisation_name, o.kind AS organisation_kind
         FROM users u
         JOIN organisations o ON o.id = u.organisation_id
         WHERE o.is_demo_workspace = 1
         ORDER BY CASE u.role WHEN 'BUYER' THEN 1 WHEN 'VENDOR' THEN 2 WHEN 'REVIEWER' THEN 3 ELSE 4 END`
      )
      .all() as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      organisationId: String(row.organisation_id),
      role: row.role as UserRecord["role"],
      email: String(row.email),
      displayName: String(row.display_name),
      createdAt: String(row.created_at),
      organisationName: String(row.organisation_name),
      organisationKind: String(row.organisation_kind),
    }));
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      organisationId: String(row.organisation_id),
      role: row.role as UserRecord["role"],
      email: String(row.email),
      displayName: String(row.display_name),
      createdAt: String(row.created_at),
    };
  }

  async getOrganisationById(orgId: string): Promise<OrganisationRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM organisations WHERE id = ?`)
      .get(orgId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as OrganisationRecord["kind"],
      isDemoWorkspace: Boolean(row.is_demo_workspace),
      createdAt: String(row.created_at),
    };
  }

  async createContractWithPolicyAndReferences(
    input: CreateContractInput
  ): Promise<ContractRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const c = input.contract;
      conn
        .prepare(
          `INSERT INTO contracts (
            id, buyer_org_id, vendor_org_id, buyer_id, vendor_id, reviewer_id, workspace_scope,
            title, description, ordered_quantity, unit_price_minor, maximum_amount_minor, currency,
            settlement_mode, status, policy_version, active_policy_id, stripe_payment_intent_id,
            authorised_amount_minor, authorisation_expires_at, payment_gateway, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          c.id,
          c.buyerOrgId,
          c.vendorOrgId,
          c.buyerId,
          c.vendorId,
          c.reviewerId,
          c.workspaceScope,
          c.title,
          c.description,
          c.orderedQuantity,
          c.unitPriceMinor,
          c.maximumAmountMinor,
          c.currency,
          c.settlementMode,
          c.status,
          c.policyVersion,
          c.activePolicyId,
          c.stripePaymentIntentId,
          c.authorisedAmountMinor,
          c.authorisationExpiresAt,
          c.paymentGateway,
          c.createdAt,
          c.updatedAt
        );

      const p = input.policy;
      conn
        .prepare(
          `INSERT INTO acceptance_policy_versions (
            id, contract_id, version, rules_json, policy_hash, reference_dataset_hash, locked_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.id,
          p.contractId,
          p.version,
          JSON.stringify(p.rules),
          p.policyHash,
          p.referenceDatasetHash,
          p.lockedAt,
          p.createdAt
        );

      const insertRef = conn.prepare(
        `INSERT INTO reference_items (
          id, contract_id, policy_version, source_id, billable_identity, expected_label, reference_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const ref of input.referenceItems) {
        insertRef.run(
          ref.id,
          ref.contractId,
          ref.policyVersion,
          ref.sourceId,
          ref.billableIdentity,
          ref.expectedLabel,
          ref.referenceHash,
          ref.createdAt
        );
      }

      const insertMember = conn.prepare(
        `INSERT INTO contract_members (id, contract_id, user_id, organisation_id, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const m of input.members) {
        insertMember.run(m.id, m.contractId, m.userId, m.organisationId, m.role, m.createdAt);
      }

      this.appendAuditEventTx(conn, {
        contractId: c.id,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "CONTRACT_CREATED",
        payload: {
          title: c.title,
          orderedQuantity: c.orderedQuantity,
          unitPriceMinor: c.unitPriceMinor,
          maximumAmountMinor: c.maximumAmountMinor,
          policyVersion: p.version,
          policyHash: p.policyHash,
          referenceDatasetHash: p.referenceDatasetHash,
          manifestCount: input.referenceItems.length,
        },
      });

      this.insertNotificationTx(conn, {
        contractId: c.id,
        recipientUserId: c.vendorId,
        recipientRole: "VENDOR",
        eventType: "CONTRACT_CREATED",
        title: "New deliverable contract assigned",
        message: `${c.title} (${c.orderedQuantity} units) is awaiting buyer authorisation.`,
        destinationPath: `/contracts/${c.id}`,
        dedupeKey: `contract_created:${c.id}:${c.vendorId}`,
      });

      const inserted = conn
        .prepare(`SELECT * FROM contracts WHERE id = ?`)
        .get(c.id) as Record<string, unknown>;
      return mapContractRow(inserted);
    });
  }

  async listContractsForUser(user: UserRecord): Promise<ContractRecord[]> {
    if (user.role === "ADMIN") {
      return this.listAllContractsForAdmin();
    }
    const rows = this.db
      .prepare(
        `SELECT DISTINCT c.*
         FROM contracts c
         LEFT JOIN contract_members cm ON cm.contract_id = c.id
         WHERE c.buyer_id = ? OR c.vendor_id = ? OR c.reviewer_id = ?
            OR c.buyer_org_id = ? OR c.vendor_org_id = ? OR cm.user_id = ?
         ORDER BY c.created_at DESC`
      )
      .all(
        user.id,
        user.id,
        user.id,
        user.organisationId,
        user.organisationId,
        user.id
      ) as Record<string, unknown>[];
    return rows.map(mapContractRow);
  }

  async listAllContractsForAdmin(): Promise<ContractRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM contracts ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map(mapContractRow);
  }

  async getContractById(contractId: string): Promise<ContractRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM contracts WHERE id = ?`)
      .get(contractId) as Record<string, unknown> | undefined;
    return row ? mapContractRow(row) : null;
  }

  async getContractMembers(contractId: string): Promise<ContractMemberRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM contract_members WHERE contract_id = ?`)
      .all(contractId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      contractId: String(row.contract_id),
      userId: String(row.user_id),
      organisationId: String(row.organisation_id),
      role: row.role as ContractMemberRecord["role"],
      createdAt: String(row.created_at),
    }));
  }

  async getAcceptancePolicyById(
    policyId: string
  ): Promise<AcceptancePolicyVersionRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM acceptance_policy_versions WHERE id = ?`)
      .get(policyId) as Record<string, unknown> | undefined;
    return row ? mapPolicyRow(row) : null;
  }

  async listAcceptancePolicies(
    contractId: string
  ): Promise<AcceptancePolicyVersionRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM acceptance_policy_versions WHERE contract_id = ? ORDER BY version DESC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapPolicyRow);
  }

  async getReferenceItems(
    contractId: string,
    policyVersion: number
  ): Promise<ReferenceItemRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM reference_items WHERE contract_id = ? AND policy_version = ? ORDER BY billable_identity ASC`
      )
      .all(contractId, policyVersion) as Record<string, unknown>[];
    return rows.map(mapReferenceRow);
  }

  async updateContractAuthState(input: {
    contractId: string;
    status: ContractStatus;
    stripePaymentIntentId?: string | null;
    authorisedAmountMinor?: number;
    authorisationExpiresAt?: string | null;
    paymentGateway?: PaymentGatewayKind | null;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM contracts WHERE id = ?`)
        .get(input.contractId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found");
      }
      const updatedAt = nowIso();
      conn
        .prepare(
          `UPDATE contracts SET
            status = ?,
            stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
            authorised_amount_minor = COALESCE(?, authorised_amount_minor),
            authorisation_expires_at = COALESCE(?, authorisation_expires_at),
            payment_gateway = COALESCE(?, payment_gateway),
            updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.status,
          input.stripePaymentIntentId ?? null,
          input.authorisedAmountMinor ?? null,
          input.authorisationExpiresAt ?? null,
          input.paymentGateway ?? null,
          updatedAt,
          input.contractId
        );

      this.appendAuditEventTx(conn, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });

      const updated = conn
        .prepare(`SELECT * FROM contracts WHERE id = ?`)
        .get(input.contractId) as Record<string, unknown>;
      return mapContractRow(updated);
    });
  }

  async updateContractTerms(input: {
    contractId: string;
    orderedQuantity?: number;
    unitPriceMinor?: number;
    maximumAmountMinor?: number;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM contracts WHERE id = ?`)
        .get(input.contractId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found");
      }
      conn
        .prepare(
          `UPDATE contracts SET
            ordered_quantity = COALESCE(?, ordered_quantity),
            unit_price_minor = COALESCE(?, unit_price_minor),
            maximum_amount_minor = COALESCE(?, maximum_amount_minor),
            updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.orderedQuantity ?? null,
          input.unitPriceMinor ?? null,
          input.maximumAmountMinor ?? null,
          nowIso(),
          input.contractId
        );
      this.appendAuditEventTx(conn, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });
      const updated = conn
        .prepare(`SELECT * FROM contracts WHERE id = ?`)
        .get(input.contractId) as Record<string, unknown>;
      return mapContractRow(updated);
    });
  }

  async updateContractStatus(input: {
    contractId: string;
    status: ContractStatus;
    actor: { id: string; role: ActorType };
    eventType: string;
    auditPayload: Record<string, unknown>;
  }): Promise<ContractRecord> {
    return this.updateContractAuthState({
      contractId: input.contractId,
      status: input.status,
      actor: input.actor,
      eventType: input.eventType,
      auditPayload: input.auditPayload,
    });
  }

  async listSubmissions(contractId: string): Promise<SubmissionRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM submissions WHERE contract_id = ? ORDER BY submission_number DESC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapSubmissionRow);
  }

  async getSubmissionById(submissionId: string): Promise<SubmissionRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM submissions WHERE id = ?`)
      .get(submissionId) as Record<string, unknown> | undefined;
    return row ? mapSubmissionRow(row) : null;
  }

  async getNextSubmissionNumber(contractId: string): Promise<number> {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(submission_number), 0) AS max_num FROM submissions WHERE contract_id = ?`
      )
      .get(contractId) as { max_num: number };
    return Number(row.max_num) + 1;
  }

  async createSubmissionWithDeliverables(
    input: CreateSubmissionWithDeliverablesInput
  ): Promise<SubmissionRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const s = input.submission;
      conn
        .prepare(
          `INSERT INTO submissions (
            id, contract_id, vendor_id, submission_number, file_name, file_format,
            storage_key, file_hash, raw_record_count, status, is_correction, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          s.id,
          s.contractId,
          s.vendorId,
          s.submissionNumber,
          s.fileName,
          s.fileFormat,
          s.storageKey,
          s.fileHash,
          s.rawRecordCount,
          s.status,
          s.isCorrection ? 1 : 0,
          s.submittedAt
        );

      // Supersede prior deliverables being replaced BEFORE inserting new is_current=1 rows
      const supersedeStmt = conn.prepare(
        `UPDATE deliverables SET is_current = 0, status = 'SUPERSEDED' WHERE id = ?`
      );
      for (const oldId of input.supersededDeliverableIds) {
        supersedeStmt.run(oldId);
      }

      const insertDeliv = conn.prepare(
        `INSERT INTO deliverables (
          id, contract_id, submission_id, source_id, billable_identity, version,
          is_current, supersedes_deliverable_id, payload_json, content_hash, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const d of input.deliverables) {
        insertDeliv.run(
          d.id,
          d.contractId,
          d.submissionId,
          d.sourceId,
          d.billableIdentity,
          d.version,
          d.isCurrent ? 1 : 0,
          d.supersedesDeliverableId,
          JSON.stringify(d.payload),
          d.contentHash,
          d.status,
          d.createdAt
        );
      }

      conn
        .prepare(`UPDATE contracts SET status = ?, updated_at = ? WHERE id = ?`)
        .run(input.nextContractStatus, nowIso(), s.contractId);

      this.appendAuditEventTx(conn, {
        contractId: s.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: s.isCorrection ? "CORRECTION_SUBMITTED" : "DELIVERABLE_SUBMITTED",
        payload: {
          submissionId: s.id,
          submissionNumber: s.submissionNumber,
          fileName: s.fileName,
          fileFormat: s.fileFormat,
          fileHash: s.fileHash,
          rawRecordCount: s.rawRecordCount,
          supersededDeliverables: input.supersededDeliverableIds.length,
        },
      });

      const contractRow = conn
        .prepare(`SELECT buyer_id, title FROM contracts WHERE id = ?`)
        .get(s.contractId) as { buyer_id: string; title: string };
      this.insertNotificationTx(conn, {
        contractId: s.contractId,
        recipientUserId: contractRow.buyer_id,
        recipientRole: "BUYER",
        eventType: "DATASET_SUBMITTED",
        title: s.isCorrection ? "Correction dataset submitted" : "Dataset submitted for verification",
        message: `${s.fileName} (${s.rawRecordCount} records) uploaded for ${contractRow.title}.`,
        destinationPath: `/contracts/${s.contractId}/deliverables`,
        dedupeKey: `dataset_submitted:${s.id}`,
      });

      const inserted = conn
        .prepare(`SELECT * FROM submissions WHERE id = ?`)
        .get(s.id) as Record<string, unknown>;
      return mapSubmissionRow(inserted);
    });
  }

  async listDeliverables(contractId: string): Promise<DeliverableRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM deliverables WHERE contract_id = ? ORDER BY created_at ASC, version ASC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapDeliverableRow);
  }

  async getDeliverableById(deliverableId: string): Promise<DeliverableRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM deliverables WHERE id = ?`)
      .get(deliverableId) as Record<string, unknown> | undefined;
    return row ? mapDeliverableRow(row) : null;
  }

  async saveVerificationRun(input: SaveVerificationRunInput): Promise<void> {
    runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(`UPDATE submissions SET status = ? WHERE id = ?`)
        .run(input.submissionStatus, input.submissionId);

      const updateDeliv = conn.prepare(
        `UPDATE deliverables SET status = ? WHERE id = ?`
      );
      for (const u of input.deliverableUpdates) {
        updateDeliv.run(u.status, u.id);
      }

      // Mark superseded receipts non-current BEFORE inserting replacement receipts
      const markOldReceipt = conn.prepare(
        `UPDATE verification_receipts SET is_current = 0, superseded_by_receipt_id = ? WHERE id = ?`
      );
      for (const sr of input.supersededReceiptUpdates) {
        markOldReceipt.run(sr.supersededByReceiptId, sr.id);
      }

      const insertReceipt = conn.prepare(
        `INSERT INTO verification_receipts (
          id, contract_id, submission_id, deliverable_id, billable_identity, policy_id, policy_version,
          verdict, reason_codes_json, reason_summary, evidence_hash, verification_method,
          reviewer_id, review_justification, billable_amount_minor, is_current, superseded_by_receipt_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const r of input.receiptsToInsert) {
        insertReceipt.run(
          r.id,
          r.contractId,
          r.submissionId,
          r.deliverableId,
          r.billableIdentity,
          r.policyId,
          r.policyVersion,
          r.verdict,
          JSON.stringify(r.reasonCodes),
          r.reasonSummary,
          r.evidenceHash,
          r.verificationMethod,
          r.reviewerId,
          r.reviewJustification,
          r.billableAmountMinor,
          r.isCurrent ? 1 : 0,
          r.supersededByReceiptId,
          r.createdAt
        );
      }

      conn
        .prepare(`UPDATE contracts SET status = ?, updated_at = ? WHERE id = ?`)
        .run(input.nextContractStatus, nowIso(), input.contractId);

      this.appendAuditEventTx(conn, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "VERIFICATION_COMPLETED",
        payload: {
          submissionId: input.submissionId,
          ...input.summary,
        },
      });

      const contractRow = conn
        .prepare(`SELECT buyer_id, vendor_id, reviewer_id, title FROM contracts WHERE id = ?`)
        .get(input.contractId) as {
        buyer_id: string;
        vendor_id: string;
        reviewer_id: string | null;
        title: string;
      };

      for (const target of [
        { userId: contractRow.buyer_id, role: "BUYER" as const },
        { userId: contractRow.vendor_id, role: "VENDOR" as const },
      ]) {
        this.insertNotificationTx(conn, {
          contractId: input.contractId,
          recipientUserId: target.userId,
          recipientRole: target.role,
          eventType: "VERIFICATION_COMPLETED",
          title: "Verification completed",
          message: `Verification finished for ${contractRow.title}.`,
          destinationPath: `/contracts/${input.contractId}/verification`,
          dedupeKey: `verification_completed:${input.submissionId}:${target.userId}`,
        });
      }

      const reviewCount = Number(input.summary.reviewRequired ?? 0);
      if (reviewCount > 0 && contractRow.reviewer_id) {
        this.insertNotificationTx(conn, {
          contractId: input.contractId,
          recipientUserId: contractRow.reviewer_id,
          recipientRole: "REVIEWER",
          eventType: "REVIEW_REQUIRED",
          title: "Manual QA review requested",
          message: `${reviewCount} record(s) require reviewer adjudication on ${contractRow.title}.`,
          destinationPath: `/contracts/${input.contractId}/verification`,
          dedupeKey: `review_required:${input.submissionId}:${contractRow.reviewer_id}`,
        });
      }
    });
  }

  async listVerificationReceipts(
    contractId: string,
    includeHistory = false
  ): Promise<VerificationReceiptRecord[]> {
    const sql = includeHistory
      ? `SELECT * FROM verification_receipts WHERE contract_id = ? ORDER BY created_at ASC`
      : `SELECT * FROM verification_receipts WHERE contract_id = ? AND (is_current = 1 OR verdict = 'DUPLICATE') ORDER BY created_at ASC`;
    const rows = this.db.prepare(sql).all(contractId) as Record<string, unknown>[];
    return rows.map(mapReceiptRow);
  }

  async getVerificationReceiptById(
    receiptId: string
  ): Promise<VerificationReceiptRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM verification_receipts WHERE id = ?`)
      .get(receiptId) as Record<string, unknown> | undefined;
    return row ? mapReceiptRow(row) : null;
  }

  async applyHumanReview(
    input: ApplyHumanReviewInput
  ): Promise<VerificationReceiptRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const currentOriginal = conn
        .prepare(`SELECT is_current, verdict FROM verification_receipts WHERE id = ?`)
        .get(input.originalReceiptId) as
        | { is_current: number; verdict: string }
        | undefined;
      if (!currentOriginal || !currentOriginal.is_current) {
        throw new DomainError(
          "RECEIPT_SUPERSEDED",
          409,
          "Verification receipt is no longer the current version."
        );
      }
      const allowedVerdicts = input.allowedOriginalVerdicts ?? ["REVIEW_REQUIRED"];
      if (!allowedVerdicts.includes(currentOriginal.verdict as VerificationReceiptRecord["verdict"])) {
        throw new DomainError(
          "INVALID_RECEIPT_FOR_REVIEW",
          409,
          `Receipt cannot be reviewed from verdict ${currentOriginal.verdict}.`
        );
      }
      conn
        .prepare(
          `UPDATE verification_receipts SET is_current = 0, superseded_by_receipt_id = ? WHERE id = ?`
        )
        .run(input.newReceipt.id, input.originalReceiptId);

      const r = input.newReceipt;
      conn
        .prepare(
          `INSERT INTO verification_receipts (
            id, contract_id, submission_id, deliverable_id, billable_identity, policy_id, policy_version,
            verdict, reason_codes_json, reason_summary, evidence_hash, verification_method,
            reviewer_id, review_justification, billable_amount_minor, is_current, superseded_by_receipt_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          r.id,
          r.contractId,
          r.submissionId,
          r.deliverableId,
          r.billableIdentity,
          r.policyId,
          r.policyVersion,
          r.verdict,
          JSON.stringify(r.reasonCodes),
          r.reasonSummary,
          r.evidenceHash,
          r.verificationMethod,
          r.reviewerId,
          r.reviewJustification,
          r.billableAmountMinor,
          r.isCurrent ? 1 : 0,
          r.supersededByReceiptId,
          r.createdAt
        );

      conn
        .prepare(`UPDATE deliverables SET status = ? WHERE id = ?`)
        .run(input.deliverableStatus, input.deliverableId);

      conn
        .prepare(`UPDATE contracts SET status = ?, updated_at = ? WHERE id = ?`)
        .run(input.nextContractStatus, nowIso(), input.contractId);

      this.appendAuditEventTx(conn, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "HUMAN_REVIEW_RECORDED",
        payload: {
          originalReceiptId: input.originalReceiptId,
          newReceiptId: r.id,
          billableIdentity: r.billableIdentity,
          verdict: r.verdict,
          reviewerId: r.reviewerId,
          justification: r.reviewJustification,
        },
      });

      return r;
    });
  }

  async createSettlementSnapshot(
    input: CreateSettlementSnapshotInput
  ): Promise<SettlementRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const s = input.settlement;
      conn
        .prepare(
          `INSERT INTO settlements (
            id, contract_id, stripe_payment_intent_id, payment_gateway, settlement_mode,
            authorised_amount_minor, approved_amount_minor, captured_amount_minor, currency,
            receipt_snapshot_hash, excluded_unresolved_count, unresolved_acknowledged,
            status, approved_by, approved_at, reconciled_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          s.id,
          s.contractId,
          s.stripePaymentIntentId,
          s.paymentGateway,
          s.settlementMode,
          s.authorisedAmountMinor,
          s.approvedAmountMinor,
          s.capturedAmountMinor,
          s.currency,
          s.receiptSnapshotHash,
          s.excludedUnresolvedCount,
          s.unresolvedAcknowledged ? 1 : 0,
          s.status,
          s.approvedBy,
          s.approvedAt,
          s.reconciledAt,
          s.createdAt
        );

      const insertItem = conn.prepare(
        `INSERT INTO settlement_items (id, settlement_id, verification_receipt_id, billable_identity, billable_amount_minor)
         VALUES (?, ?, ?, ?, ?)`
      );
      const insertAllocation = conn.prepare(
        `INSERT INTO billable_identity_allocations (
          id, contract_id, billable_identity, settlement_id, verification_receipt_id,
          settlement_mode, allocated_amount_minor, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      try {
        for (const item of input.items) {
          insertItem.run(
            item.id,
            item.settlementId,
            item.verificationReceiptId,
            item.billableIdentity,
            item.billableAmountMinor
          );
        }
        for (const alloc of input.allocations) {
          insertAllocation.run(
            alloc.id,
            alloc.contractId,
            alloc.billableIdentity,
            alloc.settlementId,
            alloc.verificationReceiptId,
            alloc.settlementMode,
            alloc.allocatedAmountMinor,
            alloc.status,
            alloc.createdAt
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("UNIQUE constraint failed")) {
          throw new DomainError(
            "DUPLICATE_BILLABLE_ALLOCATION",
            409,
            "One or more billable identities or receipts are already allocated to a settlement or another billing mode."
          );
        }
        throw err;
      }

      this.appendAuditEventTx(conn, {
        contractId: s.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "SETTLEMENT_SNAPSHOT_CREATED",
        payload: {
          settlementId: s.id,
          approvedAmountMinor: s.approvedAmountMinor,
          itemCount: input.items.length,
          excludedUnresolvedCount: s.excludedUnresolvedCount,
          receiptSnapshotHash: s.receiptSnapshotHash,
          settlementMode: s.settlementMode,
        },
      });

      const inserted = conn
        .prepare(`SELECT * FROM settlements WHERE id = ?`)
        .get(s.id) as Record<string, unknown>;
      return mapSettlementRow(inserted);
    });
  }

  async listSettlements(contractId: string): Promise<SettlementRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM settlements WHERE contract_id = ? ORDER BY created_at DESC`)
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapSettlementRow);
  }

  async listAllSettlementsForAdmin(): Promise<SettlementRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM settlements ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map(mapSettlementRow);
  }

  async getSettlementById(settlementId: string): Promise<SettlementRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM settlements WHERE id = ?`)
      .get(settlementId) as Record<string, unknown> | undefined;
    return row ? mapSettlementRow(row) : null;
  }

  async getSettlementByPaymentIntentId(
    paymentIntentId: string
  ): Promise<SettlementRecord | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM settlements WHERE stripe_payment_intent_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(paymentIntentId) as Record<string, unknown> | undefined;
    return row ? mapSettlementRow(row) : null;
  }

  async listSettlementItems(settlementId: string): Promise<SettlementItemRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM settlement_items WHERE settlement_id = ? ORDER BY billable_identity ASC`
      )
      .all(settlementId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      settlementId: String(row.settlement_id),
      verificationReceiptId: String(row.verification_receipt_id),
      billableIdentity: String(row.billable_identity),
      billableAmountMinor: Number(row.billable_amount_minor),
    }));
  }

  async listActiveAllocations(
    contractId: string
  ): Promise<BillableIdentityAllocationRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM billable_identity_allocations WHERE contract_id = ? AND status IN ('LOCKED', 'SETTLED')`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      contractId: String(row.contract_id),
      billableIdentity: String(row.billable_identity),
      settlementId: String(row.settlement_id),
      verificationReceiptId: String(row.verification_receipt_id),
      settlementMode: row.settlement_mode as BillableIdentityAllocationRecord["settlementMode"],
      allocatedAmountMinor: Number(row.allocated_amount_minor),
      status: row.status as BillableIdentityAllocationRecord["status"],
      createdAt: String(row.created_at),
    }));
  }

  async approveSettlement(input: {
    settlementId: string;
    approvedBy: string;
    approvedAt: string;
    unresolvedAcknowledged: boolean;
    actor: { id: string; role: ActorType };
  }): Promise<SettlementRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM settlements WHERE id = ?`)
        .get(input.settlementId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found");
      }
      if (String(existing.status) !== "SNAPSHOT_CREATED") {
        throw new DomainError(
          "INVALID_SETTLEMENT_STATE",
          409,
          `Settlement cannot be approved from state ${String(existing.status)}`
        );
      }

      conn
        .prepare(
          `UPDATE settlements SET status = 'APPROVED', approved_by = ?, approved_at = ?, unresolved_acknowledged = ? WHERE id = ?`
        )
        .run(
          input.approvedBy,
          input.approvedAt,
          input.unresolvedAcknowledged ? 1 : 0,
          input.settlementId
        );

      const contractId = String(existing.contract_id);
      conn
        .prepare(`UPDATE contracts SET status = 'APPROVED', updated_at = ? WHERE id = ?`)
        .run(nowIso(), contractId);

      this.appendAuditEventTx(conn, {
        contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "SETTLEMENT_APPROVED",
        payload: {
          settlementId: input.settlementId,
          approvedAmountMinor: Number(existing.approved_amount_minor),
          receiptSnapshotHash: String(existing.receipt_snapshot_hash),
          unresolvedAcknowledged: input.unresolvedAcknowledged,
        },
      });

      const contractRow = conn
        .prepare(`SELECT vendor_id, title FROM contracts WHERE id = ?`)
        .get(contractId) as { vendor_id: string; title: string };
      this.insertNotificationTx(conn, {
        contractId,
        recipientUserId: contractRow.vendor_id,
        recipientRole: "VENDOR",
        eventType: "SETTLEMENT_APPROVED",
        title: "Settlement approved",
        message: `Buyer approved ${Number(existing.approved_amount_minor)} cents on ${contractRow.title}.`,
        destinationPath: `/contracts/${contractId}/settlement`,
        dedupeKey: `settlement_approved:${input.settlementId}`,
      });

      const updated = conn
        .prepare(`SELECT * FROM settlements WHERE id = ?`)
        .get(input.settlementId) as Record<string, unknown>;
      return mapSettlementRow(updated);
    });
  }

  async updateSettlementState(input: {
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
  }): Promise<SettlementRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM settlements WHERE id = ?`)
        .get(input.settlementId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found");
      }

      conn
        .prepare(
          `UPDATE settlements SET
            status = ?,
            captured_amount_minor = COALESCE(?, captured_amount_minor),
            reconciled_at = COALESCE(?, reconciled_at)
           WHERE id = ?`
        )
        .run(
          input.status,
          input.capturedAmountMinor ?? null,
          input.reconciledAt ?? null,
          input.settlementId
        );

      if (input.releaseAllocations) {
        conn
          .prepare(
            `UPDATE billable_identity_allocations SET status = 'RELEASED_ON_CANCEL' WHERE settlement_id = ?`
          )
          .run(input.settlementId);
        conn
          .prepare(
            `UPDATE settlement_items SET status = 'CANCELLED' WHERE settlement_id = ?`
          )
          .run(input.settlementId);
      } else if (input.markAllocationsSettled) {
        conn
          .prepare(
            `UPDATE billable_identity_allocations SET status = 'SETTLED' WHERE settlement_id = ?`
          )
          .run(input.settlementId);
      }

      const contractId = String(existing.contract_id);
      if (input.contractStatus) {
        conn
          .prepare(
            `UPDATE contracts SET
              status = ?,
              authorised_amount_minor = COALESCE(?, authorised_amount_minor),
              updated_at = ?
             WHERE id = ?`
          )
          .run(
            input.contractStatus,
            input.contractAuthorisedAmountMinor ?? null,
            nowIso(),
            contractId
          );
      }

      this.appendAuditEventTx(conn, {
        contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });

      const updated = conn
        .prepare(`SELECT * FROM settlements WHERE id = ?`)
        .get(input.settlementId) as Record<string, unknown>;
      return mapSettlementRow(updated);
    });
  }

  async createPaymentAttempt(input: {
    contractId: string;
    settlementId: string | null;
    operation: PaymentAttemptOperation;
    paymentGateway: PaymentGatewayKind;
    stripePaymentIntentId: string | null;
    idempotencyKey: string;
    amountMinor: number;
    currency: string;
    status: PaymentAttemptStatus;
  }): Promise<StripePaymentAttemptRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM stripe_payment_attempts WHERE idempotency_key = ?`)
        .get(input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        return mapAttemptRow(existing);
      }

      const id = newId("pay");
      const ts = nowIso();
      conn
        .prepare(
          `INSERT INTO stripe_payment_attempts (
            id, contract_id, settlement_id, operation, payment_gateway,
            stripe_payment_intent_id, idempotency_key, amount_minor, currency,
            status, stripe_status, error_code, error_message, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          id,
          input.contractId,
          input.settlementId,
          input.operation,
          input.paymentGateway,
          input.stripePaymentIntentId,
          input.idempotencyKey,
          input.amountMinor,
          input.currency,
          input.status,
          ts,
          ts
        );

      const inserted = conn
        .prepare(`SELECT * FROM stripe_payment_attempts WHERE id = ?`)
        .get(id) as Record<string, unknown>;
      return mapAttemptRow(inserted);
    });
  }

  async getPaymentAttemptByIdempotencyKey(
    idempotencyKey: string
  ): Promise<StripePaymentAttemptRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM stripe_payment_attempts WHERE idempotency_key = ?`)
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    return row ? mapAttemptRow(row) : null;
  }

  async updatePaymentAttempt(input: {
    id: string;
    status: PaymentAttemptStatus;
    stripePaymentIntentId?: string | null;
    stripeStatus?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<StripePaymentAttemptRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(
          `UPDATE stripe_payment_attempts SET
            status = ?,
            stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
            stripe_status = COALESCE(?, stripe_status),
            error_code = ?,
            error_message = ?,
            updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.status,
          input.stripePaymentIntentId ?? null,
          input.stripeStatus ?? null,
          input.errorCode ?? null,
          input.errorMessage ?? null,
          nowIso(),
          input.id
        );
      const updated = conn
        .prepare(`SELECT * FROM stripe_payment_attempts WHERE id = ?`)
        .get(input.id) as Record<string, unknown>;
      return mapAttemptRow(updated);
    });
  }

  async listPaymentAttempts(contractId: string): Promise<StripePaymentAttemptRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM stripe_payment_attempts WHERE contract_id = ? ORDER BY created_at DESC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapAttemptRow);
  }

  async getStripeEventById(stripeEventId: string): Promise<StripeEventRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM stripe_events WHERE stripe_event_id = ?`)
      .get(stripeEventId) as Record<string, unknown> | undefined;
    return row ? mapStripeEventRow(row) : null;
  }

  async listStripeEvents(limit = 50): Promise<StripeEventRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM stripe_events ORDER BY received_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapStripeEventRow);
  }

  async recordStripeEventTransactionally(
    input: RecordStripeEventInput
  ): Promise<StripeEventRecord> {
    return runImmediateTransaction(this.db, (conn) => {
      const existing = conn
        .prepare(`SELECT * FROM stripe_events WHERE stripe_event_id = ?`)
        .get(input.event.stripeEventId) as Record<string, unknown> | undefined;
      if (existing) {
        return {
          ...mapStripeEventRow(existing),
          processingStatus: "IGNORED_DUPLICATE",
        };
      }

      const ev = input.event;
      conn
        .prepare(
          `INSERT INTO stripe_events (
            stripe_event_id, event_type, livemode, payment_intent_id, settlement_id,
            processing_status, payload_hash, error_message, received_at, processed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ev.stripeEventId,
          ev.eventType,
          ev.livemode ? 1 : 0,
          ev.paymentIntentId,
          ev.settlementId,
          ev.processingStatus,
          ev.payloadHash,
          ev.errorMessage,
          ev.receivedAt,
          ev.processedAt
        );

      if (input.settlementUpdate) {
        const su = input.settlementUpdate;
        conn
          .prepare(
            `UPDATE settlements SET
              status = ?,
              captured_amount_minor = COALESCE(?, captured_amount_minor),
              reconciled_at = COALESCE(?, reconciled_at)
             WHERE id = ?`
          )
          .run(
            su.status,
            su.capturedAmountMinor ?? null,
            su.reconciledAt ?? null,
            su.settlementId
          );

        if (su.releaseAllocations) {
          conn
            .prepare(
              `UPDATE billable_identity_allocations SET status = 'RELEASED_ON_CANCEL' WHERE settlement_id = ?`
            )
            .run(su.settlementId);
          conn
            .prepare(
              `UPDATE settlement_items SET status = 'CANCELLED' WHERE settlement_id = ?`
            )
            .run(su.settlementId);
        } else if (su.markAllocationsSettled) {
          conn
            .prepare(
              `UPDATE billable_identity_allocations SET status = 'SETTLED' WHERE settlement_id = ?`
            )
            .run(su.settlementId);
        }
      }

      if (input.contractUpdate) {
        const cu = input.contractUpdate;
        conn
          .prepare(
            `UPDATE contracts SET
              status = ?,
              authorised_amount_minor = COALESCE(?, authorised_amount_minor),
              authorisation_expires_at = COALESCE(?, authorisation_expires_at),
              stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
              updated_at = ?
             WHERE id = ?`
          )
          .run(
            cu.status,
            cu.authorisedAmountMinor ?? null,
            cu.authorisationExpiresAt ?? null,
            cu.stripePaymentIntentId ?? null,
            nowIso(),
            cu.contractId
          );
      }

      if (input.auditEvent) {
        this.appendAuditEventTx(conn, input.auditEvent);
      }

      if (input.notifications) {
        for (const n of input.notifications) {
          this.insertNotificationTx(conn, n);
        }
      }

      const inserted = conn
        .prepare(`SELECT * FROM stripe_events WHERE stripe_event_id = ?`)
        .get(ev.stripeEventId) as Record<string, unknown>;
      return mapStripeEventRow(inserted);
    });
  }

  async appendAuditEvent(input: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<AuditEventRecord> {
    return runImmediateTransaction(this.db, (conn) =>
      this.appendAuditEventTx(conn, input)
    );
  }

  async listAuditEvents(contractId: string): Promise<AuditEventRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM audit_events WHERE contract_id = ? ORDER BY sequence_no ASC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map(mapAuditRow);
  }

  async listRecentAuditEventsForAdmin(limit = 50): Promise<AuditEventRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapAuditRow);
  }

  async createNotification(
    input: Omit<NotificationRecord, "id" | "isRead" | "createdAt">
  ): Promise<NotificationRecord | null> {
    return runImmediateTransaction(this.db, (conn) =>
      this.insertNotificationTx(conn, input)
    );
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM notifications WHERE recipient_user_id = ? ORDER BY created_at DESC LIMIT 50`
      )
      .all(userId) as Record<string, unknown>[];
    return rows.map(mapNotificationRow);
  }

  async markNotificationsRead(userId: string, notificationIds?: string[]): Promise<number> {
    return runImmediateTransaction(this.db, (conn) => {
      if (!notificationIds || notificationIds.length === 0) {
        const res = conn
          .prepare(`UPDATE notifications SET is_read = 1 WHERE recipient_user_id = ?`)
          .run(userId);
        return res.changes;
      }
      const placeholders = notificationIds.map(() => "?").join(",");
      const res = conn
        .prepare(
          `UPDATE notifications SET is_read = 1 WHERE recipient_user_id = ? AND id IN (${placeholders})`
        )
        .run(userId, ...notificationIds);
      return res.changes;
    });
  }

  async upsertSimulatedIntent(intent: SimulatedIntentRow): Promise<SimulatedIntentRow> {
    return runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(
          `INSERT INTO simulated_payment_intents (
            id, contract_id, amount_minor, amount_capturable_minor, amount_received_minor,
            currency, capture_method, status, client_secret, expires_at, metadata_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            amount_capturable_minor = excluded.amount_capturable_minor,
            amount_received_minor = excluded.amount_received_minor,
            status = excluded.status,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at`
        )
        .run(
          intent.id,
          intent.contractId,
          intent.amountMinor,
          intent.amountCapturableMinor,
          intent.amountReceivedMinor,
          intent.currency,
          intent.captureMethod,
          intent.status,
          intent.clientSecret,
          intent.expiresAt,
          JSON.stringify(intent.metadata),
          intent.createdAt,
          intent.updatedAt
        );
      const row = conn
        .prepare(`SELECT * FROM simulated_payment_intents WHERE id = ?`)
        .get(intent.id) as Record<string, unknown>;
      return mapSimulatedIntentRow(row);
    });
  }

  async getSimulatedIntent(id: string): Promise<SimulatedIntentRow | null> {
    const row = this.db
      .prepare(`SELECT * FROM simulated_payment_intents WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapSimulatedIntentRow(row) : null;
  }
}

export async function getDefaultRepository(): Promise<ProofLedgerRepository> {
  const { getRuntimeStores } = await import("@/lib/db/runtime-store");
  const { repo } = await getRuntimeStores();
  return repo;
}
