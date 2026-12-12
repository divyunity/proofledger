import type { Pool, PoolClient } from "pg";
import { canonicalHash, newId } from "@/lib/crypto/hash";
import { runPostgresMigrations, withPostgresTx } from "@/lib/db/postgres-client";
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

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function parseJsonVal<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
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
    authorisationExpiresAt: toIsoOrNull(row.authorisation_expires_at),
    paymentGateway: row.payment_gateway
      ? (String(row.payment_gateway) as PaymentGatewayKind)
      : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapPolicyRow(row: Record<string, unknown>): AcceptancePolicyVersionRecord {
  return {
    id: String(row.id),
    contractId: String(row.contract_id),
    version: Number(row.version),
    rules: parseJsonVal(row.rules_json, {
      permittedLabels: [],
      minConfidence: 0.8,
      requireReferenceMatch: true,
      caseSensitiveIdentity: true,
      maxUploadRecords: 1000,
      allowCorrectionsBeforeApproval: true,
    }),
    policyHash: String(row.policy_hash),
    referenceDatasetHash: String(row.reference_dataset_hash),
    lockedAt: toIso(row.locked_at),
    createdAt: toIso(row.created_at),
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
    createdAt: toIso(row.created_at),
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
    submittedAt: toIso(row.submitted_at),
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
    payload: parseJsonVal<Record<string, unknown>>(row.payload_json, {}),
    contentHash: String(row.content_hash),
    status: row.status as DeliverableRecord["status"],
    createdAt: toIso(row.created_at),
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
    reasonCodes: parseJsonVal(row.reason_codes_json, []),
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
    createdAt: toIso(row.created_at),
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
    approvedAt: toIsoOrNull(row.approved_at),
    reconciledAt: toIsoOrNull(row.reconciled_at),
    createdAt: toIso(row.created_at),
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
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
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
    receivedAt: toIso(row.received_at),
    processedAt: toIso(row.processed_at),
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
    payload: parseJsonVal<Record<string, unknown>>(row.payload_json, {}),
    previousHash: String(row.previous_hash),
    eventHash: String(row.event_hash),
    createdAt: toIso(row.created_at),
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
    createdAt: toIso(row.created_at),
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
    expiresAt: toIso(row.expires_at),
    metadata: parseJsonVal<Record<string, string>>(row.metadata_json, {}),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * Full PostgreSQL / Supabase implementation of ProofLedgerRepository using pg.Pool,
 * FOR UPDATE parent row locks, SERIALIZABLE retries, and batched UNNEST operations.
 */
export class PostgresProofLedgerRepository implements ProofLedgerRepository {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<string[]> {
    return runPostgresMigrations(this.pool);
  }

  private async appendAuditEventTx(
    client: PoolClient,
    input: {
      contractId: string;
      actorId: string;
      actorRole: ActorType;
      eventType: string;
      payload: Record<string, unknown>;
    }
  ): Promise<AuditEventRecord> {
    // Lock parent contract row so concurrent first-event appends serialize cleanly
    await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [input.contractId]);

    const lastRes = await client.query<{ sequence_no: number; event_hash: string }>(
      `SELECT sequence_no, event_hash FROM audit_events WHERE contract_id = $1 ORDER BY sequence_no DESC LIMIT 1 FOR UPDATE`,
      [input.contractId]
    );
    const last = lastRes.rows[0];
    const sequenceNo = last ? Number(last.sequence_no) + 1 : 1;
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

    await client.query(
      `INSERT INTO audit_events (id, contract_id, sequence_no, actor_id, actor_role, event_type, payload_json, previous_hash, event_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
      [
        id,
        input.contractId,
        sequenceNo,
        input.actorId,
        input.actorRole,
        input.eventType,
        JSON.stringify(input.payload),
        previousHash,
        eventHash,
        createdAt,
      ]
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

  private async insertNotificationTx(
    client: PoolClient,
    input: Omit<NotificationRecord, "id" | "isRead" | "createdAt">
  ): Promise<NotificationRecord | null> {
    const id = newId("ntf");
    const createdAt = nowIso();
    const res = await client.query(
      `INSERT INTO notifications
       (id, contract_id, recipient_user_id, recipient_role, event_type, title, message, destination_path, dedupe_key, is_read, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10)
       ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING`,
      [
        id,
        input.contractId,
        input.recipientUserId,
        input.recipientRole,
        input.eventType,
        input.title,
        input.message,
        input.destinationPath,
        input.dedupeKey,
        createdAt,
      ]
    );
    if ((res.rowCount ?? 0) === 0) return null;
    return { ...input, id, isRead: false, createdAt };
  }

  async seedDemoWorkspace(): Promise<void> {
    const ts = nowIso();
    await withPostgresTx(this.pool, async (client) => {
      const orgs = [
        ["org-demo-buyer", "Apex AI Labs", "BUYER", true, ts],
        ["org-demo-vendor", "LabelCraft Studio", "VENDOR", true, ts],
        ["org-demo-qa", "Veritas QA", "QA", true, ts],
        ["org-demo-admin", "ProofLedger Ops", "PLATFORM", true, ts],
        ["org-other-buyer", "Rogue AI Corp", "BUYER", false, ts],
      ] as const;
      for (const [id, name, kind, isDemo, createdAt] of orgs) {
        await client.query(
          `INSERT INTO organisations (id, name, kind, is_demo_workspace, created_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
          [id, name, kind, isDemo, createdAt]
        );
      }

      const users = [
        ["usr-buyer-demo", "org-demo-buyer", "BUYER", "buyer@apex-ai.demo", "Maya Lin (Buyer · Apex AI Labs)", ts],
        ["usr-vendor-demo", "org-demo-vendor", "VENDOR", "vendor@labelcraft.demo", "Devon Patel (Vendor · LabelCraft Studio)", ts],
        ["usr-reviewer-demo", "org-demo-qa", "REVIEWER", "reviewer@veritas-qa.demo", "Elena Vance (Reviewer · Veritas QA)", ts],
        ["usr-admin-demo", "org-demo-admin", "ADMIN", "admin@proofledger.demo", "Marcus Reid (Admin · ProofLedger Ops)", ts],
        ["usr-other-buyer", "org-other-buyer", "BUYER", "outsider@rogue-ai.demo", "Outsider Buyer (Rogue AI Corp)", ts],
      ] as const;
      for (const [id, orgId, role, email, displayName, createdAt] of users) {
        await client.query(
          `INSERT INTO users (id, organisation_id, role, email, display_name, created_at)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
          [id, orgId, role, email, displayName, createdAt]
        );
      }
    });
  }

  async resetDemoFixturesOnly(): Promise<{
    deletedContracts: number;
    preservedSandboxContracts: number;
  }> {
    return withPostgresTx(this.pool, async (client) => {
      const res = await client.query<{
        id: string;
        workspace_scope: string;
        payment_gateway: string | null;
      }>(`SELECT id, workspace_scope, payment_gateway FROM contracts FOR UPDATE`);

      let deletedContracts = 0;
      let preservedSandboxContracts = 0;

      for (const c of res.rows) {
        const sRes = await client.query(
          `SELECT 1 FROM settlements WHERE contract_id = $1 AND payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`,
          [c.id]
        );
        const aRes = await client.query(
          `SELECT 1 FROM stripe_payment_attempts WHERE contract_id = $1 AND payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`,
          [c.id]
        );
        const mRes = await client.query(
          `SELECT 1 FROM contract_v2_metadata WHERE contract_id = $1 AND (stripe_subscription_id IS NOT NULL OR stripe_meter_id IS NOT NULL) LIMIT 1`,
          [c.id]
        );
        const pRes = await client.query(
          `SELECT 1 FROM settlement_plan_allocations spa JOIN settlement_plans sp ON sp.id = spa.plan_id WHERE spa.contract_id = $1 AND sp.payment_gateway = 'STRIPE_SANDBOX' LIMIT 1`,
          [c.id]
        );

        if (
          c.workspace_scope !== "DEMO" ||
          c.payment_gateway === "STRIPE_SANDBOX" ||
          (sRes.rowCount ?? 0) > 0 ||
          (aRes.rowCount ?? 0) > 0 ||
          (mRes.rowCount ?? 0) > 0 ||
          (pRes.rowCount ?? 0) > 0
        ) {
          preservedSandboxContracts += 1;
          continue;
        }

        await client.query(`DELETE FROM refunds_and_adjustments WHERE contract_id = $1`, [c.id]);
        await client.query(`DELETE FROM connect_transfers_and_payouts WHERE contract_id = $1`, [c.id]);
        await client.query(`DELETE FROM billing_usage_reports WHERE contract_id = $1`, [c.id]);
        await client.query(`DELETE FROM billable_identity_allocations WHERE contract_id = $1`, [c.id]);
        await client.query(
          `DELETE FROM settlement_items WHERE settlement_id IN (SELECT id FROM settlements WHERE contract_id = $1)`,
          [c.id]
        );
        await client.query(`DELETE FROM simulated_payment_intents WHERE contract_id = $1`, [c.id]);
        await client.query(`DELETE FROM contracts WHERE id = $1`, [c.id]);
        deletedContracts += 1;
      }

      await client.query(
        `DELETE FROM settlement_plans WHERE workspace_scope = 'DEMO' AND payment_gateway != 'STRIPE_SANDBOX' AND stripe_payment_intent_id IS NULL AND stripe_charge_id IS NULL`
      );

      return { deletedContracts, preservedSandboxContracts };
    });
  }

  async listDemoUsers(): Promise<
    Array<UserRecord & { organisationName: string; organisationKind: string }>
  > {
    const res = await this.pool.query(
      `SELECT u.*, o.name AS organisation_name, o.kind AS organisation_kind
       FROM users u
       JOIN organisations o ON o.id = u.organisation_id
       WHERE o.is_demo_workspace = TRUE
       ORDER BY CASE u.role WHEN 'BUYER' THEN 1 WHEN 'VENDOR' THEN 2 WHEN 'REVIEWER' THEN 3 ELSE 4 END`
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      organisationId: String(row.organisation_id),
      role: row.role as UserRecord["role"],
      email: String(row.email),
      displayName: String(row.display_name),
      createdAt: toIso(row.created_at),
      organisationName: String(row.organisation_name),
      organisationKind: String(row.organisation_kind),
    }));
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT id, organisation_id, role, email, display_name, created_at FROM users WHERE id = $1`,
      [userId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      organisationId: String(r.organisation_id),
      role: r.role as UserRecord["role"],
      email: String(r.email),
      displayName: String(r.display_name),
      createdAt: toIso(r.created_at),
    };
  }

  async getOrganisationById(orgId: string): Promise<OrganisationRecord | null> {
    const res = await this.pool.query(
      `SELECT id, name, kind, is_demo_workspace, created_at FROM organisations WHERE id = $1`,
      [orgId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as OrganisationRecord["kind"],
      isDemoWorkspace: Boolean(row.is_demo_workspace),
      createdAt: toIso(row.created_at),
    };
  }

  async createContractWithPolicyAndReferences(
    input: CreateContractInput
  ): Promise<ContractRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const c = input.contract;
      await client.query(
        `INSERT INTO contracts (
          id, buyer_org_id, vendor_org_id, buyer_id, vendor_id, reviewer_id, workspace_scope,
          title, description, ordered_quantity, unit_price_minor, maximum_amount_minor, currency,
          settlement_mode, status, policy_version, active_policy_id, stripe_payment_intent_id,
          authorised_amount_minor, authorisation_expires_at, payment_gateway, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [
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
          c.updatedAt,
        ]
      );

      const p: AcceptancePolicyVersionRecord = input.policy;
      await client.query(
        `INSERT INTO acceptance_policy_versions (
          id, contract_id, version, rules_json, policy_hash, reference_dataset_hash, locked_at, created_at
        ) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)`,
        [
          p.id,
          p.contractId,
          p.version,
          JSON.stringify(p.rules),
          p.policyHash,
          p.referenceDatasetHash,
          p.lockedAt,
          p.createdAt,
        ]
      );

      if (input.referenceItems.length > 0) {
        await client.query(
          `INSERT INTO reference_items (
            id, contract_id, policy_version, source_id, billable_identity, expected_label, reference_hash, created_at
          )
          SELECT * FROM UNNEST(
            $1::text[], $2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[], $8::timestamptz[]
          )`,
          [
            input.referenceItems.map((r) => r.id),
            input.referenceItems.map((r) => r.contractId),
            input.referenceItems.map((r) => r.policyVersion),
            input.referenceItems.map((r) => r.sourceId),
            input.referenceItems.map((r) => r.billableIdentity),
            input.referenceItems.map((r) => r.expectedLabel),
            input.referenceItems.map((r) => r.referenceHash),
            input.referenceItems.map((r) => r.createdAt),
          ]
        );
      }

      if (input.members.length > 0) {
        await client.query(
          `INSERT INTO contract_members (id, contract_id, user_id, organisation_id, role, created_at)
           SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])`,
          [
            input.members.map((m) => m.id),
            input.members.map((m) => m.contractId),
            input.members.map((m) => m.userId),
            input.members.map((m) => m.organisationId),
            input.members.map((m) => m.role),
            input.members.map((m) => m.createdAt),
          ]
        );
      }

      await this.appendAuditEventTx(client, {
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

      await this.insertNotificationTx(client, {
        contractId: c.id,
        recipientUserId: c.vendorId,
        recipientRole: "VENDOR",
        eventType: "CONTRACT_CREATED",
        title: "New deliverable contract assigned",
        message: `${c.title} (${c.orderedQuantity} units) is awaiting buyer authorisation.`,
        destinationPath: `/contracts/${c.id}`,
        dedupeKey: `contract_created:${c.id}:${c.vendorId}`,
      });

      const res = await client.query(`SELECT * FROM contracts WHERE id = $1`, [c.id]);
      return mapContractRow(res.rows[0]);
    });
  }

  async listContractsForUser(user: UserRecord): Promise<ContractRecord[]> {
    if (user.role === "ADMIN") {
      return this.listAllContractsForAdmin();
    }
    const res = await this.pool.query(
      `SELECT DISTINCT c.*
       FROM contracts c
       LEFT JOIN contract_members cm ON cm.contract_id = c.id
       WHERE c.buyer_id = $1 OR c.vendor_id = $2 OR c.reviewer_id = $3
          OR c.buyer_org_id = $4 OR c.vendor_org_id = $5 OR cm.user_id = $6
       ORDER BY c.created_at DESC`,
      [user.id, user.id, user.id, user.organisationId, user.organisationId, user.id]
    );
    return res.rows.map(mapContractRow);
  }

  async listAllContractsForAdmin(): Promise<ContractRecord[]> {
    const res = await this.pool.query(`SELECT * FROM contracts ORDER BY created_at DESC`);
    return res.rows.map(mapContractRow);
  }

  async getContractById(contractId: string): Promise<ContractRecord | null> {
    const res = await this.pool.query(`SELECT * FROM contracts WHERE id = $1`, [contractId]);
    return res.rows[0] ? mapContractRow(res.rows[0]) : null;
  }

  async getContractMembers(contractId: string): Promise<ContractMemberRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM contract_members WHERE contract_id = $1`,
      [contractId]
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      contractId: String(row.contract_id),
      userId: String(row.user_id),
      organisationId: String(row.organisation_id),
      role: row.role as ContractMemberRecord["role"],
      createdAt: toIso(row.created_at),
    }));
  }

  async getAcceptancePolicyById(
    policyId: string
  ): Promise<AcceptancePolicyVersionRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM acceptance_policy_versions WHERE id = $1`,
      [policyId]
    );
    return res.rows[0] ? mapPolicyRow(res.rows[0]) : null;
  }

  async listAcceptancePolicies(
    contractId: string
  ): Promise<AcceptancePolicyVersionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM acceptance_policy_versions WHERE contract_id = $1 ORDER BY version DESC`,
      [contractId]
    );
    return res.rows.map(mapPolicyRow);
  }

  async getReferenceItems(
    contractId: string,
    policyVersion: number
  ): Promise<ReferenceItemRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM reference_items WHERE contract_id = $1 AND policy_version = $2 ORDER BY billable_identity ASC`,
      [contractId, policyVersion]
    );
    return res.rows.map(mapReferenceRow);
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
    return withPostgresTx(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM contracts WHERE id = $1 FOR UPDATE`,
        [input.contractId]
      );
      if (!existing.rows[0]) {
        throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found");
      }
      const updatedAt = nowIso();
      await client.query(
        `UPDATE contracts SET
          status = $1,
          stripe_payment_intent_id = COALESCE($2, stripe_payment_intent_id),
          authorised_amount_minor = COALESCE($3, authorised_amount_minor),
          authorisation_expires_at = COALESCE($4, authorisation_expires_at),
          payment_gateway = COALESCE($5, payment_gateway),
          updated_at = $6
         WHERE id = $7`,
        [
          input.status,
          input.stripePaymentIntentId ?? null,
          input.authorisedAmountMinor ?? null,
          input.authorisationExpiresAt ?? null,
          input.paymentGateway ?? null,
          updatedAt,
          input.contractId,
        ]
      );

      await this.appendAuditEventTx(client, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });

      const updated = await client.query(`SELECT * FROM contracts WHERE id = $1`, [
        input.contractId,
      ]);
      return mapContractRow(updated.rows[0]);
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
    return withPostgresTx(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM contracts WHERE id = $1 FOR UPDATE`,
        [input.contractId]
      );
      if (!existing.rows[0]) {
        throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found");
      }
      await client.query(
        `UPDATE contracts SET
          ordered_quantity = COALESCE($1, ordered_quantity),
          unit_price_minor = COALESCE($2, unit_price_minor),
          maximum_amount_minor = COALESCE($3, maximum_amount_minor),
          updated_at = $4
         WHERE id = $5`,
        [
          input.orderedQuantity ?? null,
          input.unitPriceMinor ?? null,
          input.maximumAmountMinor ?? null,
          nowIso(),
          input.contractId,
        ]
      );

      await this.appendAuditEventTx(client, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });

      const updated = await client.query(`SELECT * FROM contracts WHERE id = $1`, [
        input.contractId,
      ]);
      return mapContractRow(updated.rows[0]);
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
    const res = await this.pool.query(
      `SELECT * FROM submissions WHERE contract_id = $1 ORDER BY submission_number DESC`,
      [contractId]
    );
    return res.rows.map(mapSubmissionRow);
  }

  async getSubmissionById(submissionId: string): Promise<SubmissionRecord | null> {
    const res = await this.pool.query(`SELECT * FROM submissions WHERE id = $1`, [
      submissionId,
    ]);
    return res.rows[0] ? mapSubmissionRow(res.rows[0]) : null;
  }

  async getNextSubmissionNumber(contractId: string): Promise<number> {
    const res = await this.pool.query<{ max_num: number }>(
      `SELECT COALESCE(MAX(submission_number), 0)::int AS max_num FROM submissions WHERE contract_id = $1`,
      [contractId]
    );
    return Number(res.rows[0]?.max_num ?? 0) + 1;
  }

  async createSubmissionWithDeliverables(
    input: CreateSubmissionWithDeliverablesInput
  ): Promise<SubmissionRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const s = input.submission;
      await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [s.contractId]);

      await client.query(
        `INSERT INTO submissions (
          id, contract_id, vendor_id, submission_number, file_name, file_format,
          storage_key, file_hash, raw_record_count, status, is_correction, submitted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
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
          s.isCorrection,
          s.submittedAt,
        ]
      );

      if (input.supersededDeliverableIds.length > 0) {
        await client.query(
          `UPDATE deliverables SET is_current = FALSE, status = 'SUPERSEDED' WHERE id = ANY($1::text[])`,
          [input.supersededDeliverableIds]
        );
      }

      if (input.deliverables.length > 0) {
        await client.query(
          `INSERT INTO deliverables (
            id, contract_id, submission_id, source_id, billable_identity, version,
            is_current, supersedes_deliverable_id, payload_json, content_hash, status, created_at
          )
          SELECT * FROM UNNEST(
            $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[],
            $7::boolean[], $8::text[], $9::jsonb[], $10::text[], $11::text[], $12::timestamptz[]
          )`,
          [
            input.deliverables.map((d) => d.id),
            input.deliverables.map((d) => d.contractId),
            input.deliverables.map((d) => d.submissionId),
            input.deliverables.map((d) => d.sourceId),
            input.deliverables.map((d) => d.billableIdentity),
            input.deliverables.map((d) => d.version),
            input.deliverables.map((d) => d.isCurrent),
            input.deliverables.map((d) => d.supersedesDeliverableId),
            input.deliverables.map((d) => JSON.stringify(d.payload)),
            input.deliverables.map((d) => d.contentHash),
            input.deliverables.map((d) => d.status),
            input.deliverables.map((d) => d.createdAt),
          ]
        );
      }

      await client.query(
        `UPDATE contracts SET status = $1, updated_at = $2 WHERE id = $3`,
        [input.nextContractStatus, nowIso(), s.contractId]
      );

      await this.appendAuditEventTx(client, {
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

      const contractRes = await client.query<{ buyer_id: string; title: string }>(
        `SELECT buyer_id, title FROM contracts WHERE id = $1`,
        [s.contractId]
      );
      const contractRow = contractRes.rows[0];
      if (contractRow) {
        await this.insertNotificationTx(client, {
          contractId: s.contractId,
          recipientUserId: contractRow.buyer_id,
          recipientRole: "BUYER",
          eventType: "DATASET_SUBMITTED",
          title: s.isCorrection
            ? "Correction dataset submitted"
            : "Dataset submitted for verification",
          message: `${s.fileName} (${s.rawRecordCount} records) uploaded for ${contractRow.title}.`,
          destinationPath: `/contracts/${s.contractId}/deliverables`,
          dedupeKey: `dataset_submitted:${s.id}`,
        });
      }

      const subRes = await client.query(`SELECT * FROM submissions WHERE id = $1`, [s.id]);
      return mapSubmissionRow(subRes.rows[0]);
    });
  }

  async listDeliverables(contractId: string): Promise<DeliverableRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM deliverables WHERE contract_id = $1 ORDER BY created_at ASC, version ASC`,
      [contractId]
    );
    return res.rows.map(mapDeliverableRow);
  }

  async getDeliverableById(deliverableId: string): Promise<DeliverableRecord | null> {
    const res = await this.pool.query(`SELECT * FROM deliverables WHERE id = $1`, [
      deliverableId,
    ]);
    return res.rows[0] ? mapDeliverableRow(res.rows[0]) : null;
  }

  async saveVerificationRun(input: SaveVerificationRunInput): Promise<void> {
    await withPostgresTx(this.pool, async (client) => {
      await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [
        input.contractId,
      ]);

      await client.query(`UPDATE submissions SET status = $1 WHERE id = $2`, [
        input.submissionStatus,
        input.submissionId,
      ]);

      if (input.deliverableUpdates.length > 0) {
        await client.query(
          `UPDATE deliverables d SET status = u.status
           FROM UNNEST($1::text[], $2::text[]) AS u(id, status)
           WHERE d.id = u.id`,
          [
            input.deliverableUpdates.map((d) => d.id),
            input.deliverableUpdates.map((d) => d.status),
          ]
        );
      }

      if (input.supersededReceiptUpdates.length > 0) {
        await client.query(
          `UPDATE verification_receipts vr
           SET is_current = FALSE, superseded_by_receipt_id = u.sup_id
           FROM UNNEST($1::text[], $2::text[]) AS u(id, sup_id)
           WHERE vr.id = u.id`,
          [
            input.supersededReceiptUpdates.map((r) => r.id),
            input.supersededReceiptUpdates.map((r) => r.supersededByReceiptId),
          ]
        );
      }

      if (input.receiptsToInsert.length > 0) {
        await client.query(
          `INSERT INTO verification_receipts (
            id, contract_id, submission_id, deliverable_id, billable_identity, policy_id, policy_version,
            verdict, reason_codes_json, reason_summary, evidence_hash, verification_method,
            reviewer_id, review_justification, billable_amount_minor, is_current, superseded_by_receipt_id, created_at
          )
          SELECT * FROM UNNEST(
            $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[],
            $8::text[], $9::jsonb[], $10::text[], $11::text[], $12::text[],
            $13::text[], $14::text[], $15::bigint[], $16::boolean[], $17::text[], $18::timestamptz[]
          )`,
          [
            input.receiptsToInsert.map((r) => r.id),
            input.receiptsToInsert.map((r) => r.contractId),
            input.receiptsToInsert.map((r) => r.submissionId),
            input.receiptsToInsert.map((r) => r.deliverableId),
            input.receiptsToInsert.map((r) => r.billableIdentity),
            input.receiptsToInsert.map((r) => r.policyId),
            input.receiptsToInsert.map((r) => r.policyVersion),
            input.receiptsToInsert.map((r) => r.verdict),
            input.receiptsToInsert.map((r) => JSON.stringify(r.reasonCodes)),
            input.receiptsToInsert.map((r) => r.reasonSummary),
            input.receiptsToInsert.map((r) => r.evidenceHash),
            input.receiptsToInsert.map((r) => r.verificationMethod),
            input.receiptsToInsert.map((r) => r.reviewerId),
            input.receiptsToInsert.map((r) => r.reviewJustification),
            input.receiptsToInsert.map((r) => r.billableAmountMinor),
            input.receiptsToInsert.map((r) => r.isCurrent),
            input.receiptsToInsert.map((r) => r.supersededByReceiptId),
            input.receiptsToInsert.map((r) => r.createdAt),
          ]
        );
      }

      await client.query(
        `UPDATE contracts SET status = $1, updated_at = $2 WHERE id = $3`,
        [input.nextContractStatus, nowIso(), input.contractId]
      );

      await this.appendAuditEventTx(client, {
        contractId: input.contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: "VERIFICATION_COMPLETED",
        payload: {
          submissionId: input.submissionId,
          ...input.summary,
        },
      });

      const contractRes = await client.query<{
        buyer_id: string;
        vendor_id: string;
        reviewer_id: string | null;
        title: string;
      }>(`SELECT buyer_id, vendor_id, reviewer_id, title FROM contracts WHERE id = $1`, [
        input.contractId,
      ]);
      const contractRow = contractRes.rows[0];
      if (contractRow) {
        for (const target of [
          { userId: contractRow.buyer_id, role: "BUYER" as const },
          { userId: contractRow.vendor_id, role: "VENDOR" as const },
        ]) {
          await this.insertNotificationTx(client, {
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
          await this.insertNotificationTx(client, {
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
      }
    });
  }

  async listVerificationReceipts(
    contractId: string,
    includeHistory = false
  ): Promise<VerificationReceiptRecord[]> {
    const sql = includeHistory
      ? `SELECT * FROM verification_receipts WHERE contract_id = $1 ORDER BY created_at ASC`
      : `SELECT * FROM verification_receipts WHERE contract_id = $1 AND (is_current = TRUE OR verdict = 'DUPLICATE') ORDER BY created_at ASC`;
    const res = await this.pool.query(sql, [contractId]);
    return res.rows.map(mapReceiptRow);
  }

  async getVerificationReceiptById(
    receiptId: string
  ): Promise<VerificationReceiptRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM verification_receipts WHERE id = $1`,
      [receiptId]
    );
    return res.rows[0] ? mapReceiptRow(res.rows[0]) : null;
  }

  async applyHumanReview(
    input: ApplyHumanReviewInput
  ): Promise<VerificationReceiptRecord> {
    return withPostgresTx(this.pool, async (client) => {
      await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [
        input.contractId,
      ]);
      const curRes = await client.query<{ is_current: boolean; verdict: string }>(
        `SELECT is_current, verdict FROM verification_receipts WHERE id = $1 FOR UPDATE`,
        [input.originalReceiptId]
      );
      const currentOriginal = curRes.rows[0];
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

      await client.query(
        `UPDATE verification_receipts SET is_current = FALSE, superseded_by_receipt_id = $1 WHERE id = $2`,
        [input.newReceipt.id, input.originalReceiptId]
      );

      const r = input.newReceipt;
      await client.query(
        `INSERT INTO verification_receipts (
          id, contract_id, submission_id, deliverable_id, billable_identity, policy_id, policy_version,
          verdict, reason_codes_json, reason_summary, evidence_hash, verification_method,
          reviewer_id, review_justification, billable_amount_minor, is_current, superseded_by_receipt_id, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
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
          r.isCurrent,
          r.supersededByReceiptId,
          r.createdAt,
        ]
      );

      await client.query(`UPDATE deliverables SET status = $1 WHERE id = $2`, [
        input.deliverableStatus,
        input.deliverableId,
      ]);

      await client.query(
        `UPDATE contracts SET status = $1, updated_at = $2 WHERE id = $3`,
        [input.nextContractStatus, nowIso(), input.contractId]
      );

      await this.appendAuditEventTx(client, {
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
    return withPostgresTx(this.pool, async (client) => {
      const s = input.settlement;
      await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [
        s.contractId,
      ]);

      await client.query(
        `INSERT INTO settlements (
          id, contract_id, stripe_payment_intent_id, payment_gateway, settlement_mode,
          authorised_amount_minor, approved_amount_minor, captured_amount_minor, currency,
          receipt_snapshot_hash, excluded_unresolved_count, unresolved_acknowledged,
          status, approved_by, approved_at, reconciled_at, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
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
          s.unresolvedAcknowledged,
          s.status,
          s.approvedBy,
          s.approvedAt,
          s.reconciledAt,
          s.createdAt,
        ]
      );

      try {
        if (input.items.length > 0) {
          await client.query(
            `INSERT INTO settlement_items (id, settlement_id, verification_receipt_id, billable_identity, billable_amount_minor)
             SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::bigint[])`,
            [
              input.items.map((i) => i.id),
              input.items.map((i) => i.settlementId),
              input.items.map((i) => i.verificationReceiptId),
              input.items.map((i) => i.billableIdentity),
              input.items.map((i) => i.billableAmountMinor),
            ]
          );
        }
        if (input.allocations.length > 0) {
          await client.query(
            `INSERT INTO billable_identity_allocations (
              id, contract_id, billable_identity, settlement_id, verification_receipt_id,
              settlement_mode, allocated_amount_minor, status, created_at
            )
            SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[], $8::text[], $9::timestamptz[])`,
            [
              input.allocations.map((a) => a.id),
              input.allocations.map((a) => a.contractId),
              input.allocations.map((a) => a.billableIdentity),
              input.allocations.map((a) => a.settlementId),
              input.allocations.map((a) => a.verificationReceiptId),
              input.allocations.map((a) => a.settlementMode),
              input.allocations.map((a) => a.allocatedAmountMinor),
              input.allocations.map((a) => a.status),
              input.allocations.map((a) => a.createdAt),
            ]
          );
        }
      } catch (err) {
        const pgCode =
          err && typeof err === "object" && "code" in err
            ? String((err as { code?: unknown }).code)
            : "";
        if (pgCode === "23505") {
          throw new DomainError(
            "DUPLICATE_BILLABLE_ALLOCATION",
            409,
            "One or more billable identities or receipts are already allocated to a settlement or another billing mode."
          );
        }
        throw err;
      }

      await this.appendAuditEventTx(client, {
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

      const res = await client.query(`SELECT * FROM settlements WHERE id = $1`, [s.id]);
      return mapSettlementRow(res.rows[0]);
    });
  }

  async listSettlements(contractId: string): Promise<SettlementRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM settlements WHERE contract_id = $1 ORDER BY created_at DESC`,
      [contractId]
    );
    return res.rows.map(mapSettlementRow);
  }

  async listAllSettlementsForAdmin(): Promise<SettlementRecord[]> {
    const res = await this.pool.query(`SELECT * FROM settlements ORDER BY created_at DESC`);
    return res.rows.map(mapSettlementRow);
  }

  async getSettlementById(settlementId: string): Promise<SettlementRecord | null> {
    const res = await this.pool.query(`SELECT * FROM settlements WHERE id = $1`, [
      settlementId,
    ]);
    return res.rows[0] ? mapSettlementRow(res.rows[0]) : null;
  }

  async getSettlementByPaymentIntentId(
    paymentIntentId: string
  ): Promise<SettlementRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM settlements WHERE stripe_payment_intent_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [paymentIntentId]
    );
    return res.rows[0] ? mapSettlementRow(res.rows[0]) : null;
  }

  async listSettlementItems(settlementId: string): Promise<SettlementItemRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM settlement_items WHERE settlement_id = $1 ORDER BY billable_identity ASC`,
      [settlementId]
    );
    return res.rows.map((row) => ({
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
    const res = await this.pool.query(
      `SELECT * FROM billable_identity_allocations WHERE contract_id = $1 AND status IN ('LOCKED', 'SETTLED')`,
      [contractId]
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      contractId: String(row.contract_id),
      billableIdentity: String(row.billable_identity),
      settlementId: String(row.settlement_id),
      verificationReceiptId: String(row.verification_receipt_id),
      settlementMode: row.settlement_mode as BillableIdentityAllocationRecord["settlementMode"],
      allocatedAmountMinor: Number(row.allocated_amount_minor),
      status: row.status as BillableIdentityAllocationRecord["status"],
      createdAt: toIso(row.created_at),
    }));
  }

  async approveSettlement(input: {
    settlementId: string;
    approvedBy: string;
    approvedAt: string;
    unresolvedAcknowledged: boolean;
    actor: { id: string; role: ActorType };
  }): Promise<SettlementRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM settlements WHERE id = $1 FOR UPDATE`,
        [input.settlementId]
      );
      const existing = existingRes.rows[0];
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

      await client.query(
        `UPDATE settlements SET status = 'APPROVED', approved_by = $1, approved_at = $2, unresolved_acknowledged = $3 WHERE id = $4`,
        [
          input.approvedBy,
          input.approvedAt,
          input.unresolvedAcknowledged,
          input.settlementId,
        ]
      );

      const contractId = String(existing.contract_id);
      await client.query(
        `UPDATE contracts SET status = 'APPROVED', updated_at = $1 WHERE id = $2`,
        [nowIso(), contractId]
      );

      await this.appendAuditEventTx(client, {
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

      const contractRes = await client.query<{ vendor_id: string; title: string }>(
        `SELECT vendor_id, title FROM contracts WHERE id = $1`,
        [contractId]
      );
      const contractRow = contractRes.rows[0];
      if (contractRow) {
        await this.insertNotificationTx(client, {
          contractId,
          recipientUserId: contractRow.vendor_id,
          recipientRole: "VENDOR",
          eventType: "SETTLEMENT_APPROVED",
          title: "Settlement approved",
          message: `Buyer approved ${Number(existing.approved_amount_minor)} cents on ${contractRow.title}.`,
          destinationPath: `/contracts/${contractId}/settlement`,
          dedupeKey: `settlement_approved:${input.settlementId}`,
        });
      }

      const updated = await client.query(`SELECT * FROM settlements WHERE id = $1`, [
        input.settlementId,
      ]);
      return mapSettlementRow(updated.rows[0]);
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
    return withPostgresTx(this.pool, async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM settlements WHERE id = $1 FOR UPDATE`,
        [input.settlementId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new DomainError("SETTLEMENT_NOT_FOUND", 404, "Settlement not found");
      }

      await client.query(
        `UPDATE settlements SET
          status = $1,
          captured_amount_minor = COALESCE($2, captured_amount_minor),
          reconciled_at = COALESCE($3, reconciled_at)
         WHERE id = $4`,
        [
          input.status,
          input.capturedAmountMinor ?? null,
          input.reconciledAt ?? null,
          input.settlementId,
        ]
      );

      if (input.releaseAllocations) {
        await client.query(
          `UPDATE billable_identity_allocations SET status = 'RELEASED_ON_CANCEL' WHERE settlement_id = $1`,
          [input.settlementId]
        );
        await client.query(
          `UPDATE settlement_items SET status = 'CANCELLED' WHERE settlement_id = $1`,
          [input.settlementId]
        );
      } else if (input.markAllocationsSettled) {
        await client.query(
          `UPDATE billable_identity_allocations SET status = 'SETTLED' WHERE settlement_id = $1`,
          [input.settlementId]
        );
      }

      const contractId = String(existing.contract_id);
      if (input.contractStatus) {
        await client.query(
          `UPDATE contracts SET
            status = $1,
            authorised_amount_minor = COALESCE($2, authorised_amount_minor),
            updated_at = $3
           WHERE id = $4`,
          [
            input.contractStatus,
            input.contractAuthorisedAmountMinor ?? null,
            nowIso(),
            contractId,
          ]
        );
      }

      await this.appendAuditEventTx(client, {
        contractId,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        eventType: input.eventType,
        payload: input.auditPayload,
      });

      const updated = await client.query(`SELECT * FROM settlements WHERE id = $1`, [
        input.settlementId,
      ]);
      return mapSettlementRow(updated.rows[0]);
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
    return withPostgresTx(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM stripe_payment_attempts WHERE idempotency_key = $1 FOR UPDATE`,
        [input.idempotencyKey]
      );
      if (existing.rows[0]) {
        return mapAttemptRow(existing.rows[0]);
      }

      const id = newId("pay");
      const ts = nowIso();
      await client.query(
        `INSERT INTO stripe_payment_attempts (
          id, contract_id, settlement_id, operation, payment_gateway,
          stripe_payment_intent_id, idempotency_key, amount_minor, currency,
          status, stripe_status, error_code, error_message, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,NULL,NULL,$11,$12)`,
        [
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
          ts,
        ]
      );

      const inserted = await client.query(
        `SELECT * FROM stripe_payment_attempts WHERE id = $1`,
        [id]
      );
      return mapAttemptRow(inserted.rows[0]);
    });
  }

  async getPaymentAttemptByIdempotencyKey(
    idempotencyKey: string
  ): Promise<StripePaymentAttemptRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_payment_attempts WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    return res.rows[0] ? mapAttemptRow(res.rows[0]) : null;
  }

  async updatePaymentAttempt(input: {
    id: string;
    status: PaymentAttemptStatus;
    stripePaymentIntentId?: string | null;
    stripeStatus?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<StripePaymentAttemptRecord> {
    return withPostgresTx(this.pool, async (client) => {
      await client.query(
        `UPDATE stripe_payment_attempts SET
          status = $1,
          stripe_payment_intent_id = COALESCE($2, stripe_payment_intent_id),
          stripe_status = COALESCE($3, stripe_status),
          error_code = $4,
          error_message = $5,
          updated_at = $6
         WHERE id = $7`,
        [
          input.status,
          input.stripePaymentIntentId ?? null,
          input.stripeStatus ?? null,
          input.errorCode ?? null,
          input.errorMessage ?? null,
          nowIso(),
          input.id,
        ]
      );
      const updated = await client.query(
        `SELECT * FROM stripe_payment_attempts WHERE id = $1`,
        [input.id]
      );
      return mapAttemptRow(updated.rows[0]);
    });
  }

  async listPaymentAttempts(contractId: string): Promise<StripePaymentAttemptRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_payment_attempts WHERE contract_id = $1 ORDER BY created_at DESC`,
      [contractId]
    );
    return res.rows.map(mapAttemptRow);
  }

  async getStripeEventById(stripeEventId: string): Promise<StripeEventRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_events WHERE stripe_event_id = $1`,
      [stripeEventId]
    );
    return res.rows[0] ? mapStripeEventRow(res.rows[0]) : null;
  }

  async listStripeEvents(limit = 50): Promise<StripeEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM stripe_events ORDER BY received_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map(mapStripeEventRow);
  }

  async recordStripeEventTransactionally(
    input: RecordStripeEventInput
  ): Promise<StripeEventRecord> {
    return withPostgresTx(this.pool, async (client) => {
      const existing = await client.query(
        `SELECT * FROM stripe_events WHERE stripe_event_id = $1 FOR UPDATE`,
        [input.event.stripeEventId]
      );
      if (existing.rows[0]) {
        return {
          ...mapStripeEventRow(existing.rows[0]),
          processingStatus: "IGNORED_DUPLICATE",
        };
      }

      const ev = input.event;
      await client.query(
        `INSERT INTO stripe_events (
          stripe_event_id, event_type, livemode, payment_intent_id, settlement_id,
          processing_status, payload_hash, error_message, received_at, processed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          ev.stripeEventId,
          ev.eventType,
          ev.livemode,
          ev.paymentIntentId,
          ev.settlementId,
          ev.processingStatus,
          ev.payloadHash,
          ev.errorMessage,
          ev.receivedAt,
          ev.processedAt,
        ]
      );

      if (input.settlementUpdate) {
        const su = input.settlementUpdate;
        await client.query(
          `UPDATE settlements SET
            status = $1,
            captured_amount_minor = COALESCE($2, captured_amount_minor),
            reconciled_at = COALESCE($3, reconciled_at)
           WHERE id = $4`,
          [
            su.status,
            su.capturedAmountMinor ?? null,
            su.reconciledAt ?? null,
            su.settlementId,
          ]
        );

        if (su.releaseAllocations) {
          await client.query(
            `UPDATE billable_identity_allocations SET status = 'RELEASED_ON_CANCEL' WHERE settlement_id = $1`,
            [su.settlementId]
          );
          await client.query(
            `UPDATE settlement_items SET status = 'CANCELLED' WHERE settlement_id = $1`,
            [su.settlementId]
          );
        } else if (su.markAllocationsSettled) {
          await client.query(
            `UPDATE billable_identity_allocations SET status = 'SETTLED' WHERE settlement_id = $1`,
            [su.settlementId]
          );
        }
      }

      if (input.contractUpdate) {
        const cu = input.contractUpdate;
        await client.query(
          `UPDATE contracts SET
            status = $1,
            authorised_amount_minor = COALESCE($2, authorised_amount_minor),
            authorisation_expires_at = COALESCE($3, authorisation_expires_at),
            stripe_payment_intent_id = COALESCE($4, stripe_payment_intent_id),
            updated_at = $5
           WHERE id = $6`,
          [
            cu.status,
            cu.authorisedAmountMinor ?? null,
            cu.authorisationExpiresAt ?? null,
            cu.stripePaymentIntentId ?? null,
            nowIso(),
            cu.contractId,
          ]
        );
      }

      if (input.auditEvent) {
        await this.appendAuditEventTx(client, input.auditEvent);
      }

      if (input.notifications) {
        for (const n of input.notifications) {
          await this.insertNotificationTx(client, n);
        }
      }

      const inserted = await client.query(
        `SELECT * FROM stripe_events WHERE stripe_event_id = $1`,
        [ev.stripeEventId]
      );
      return mapStripeEventRow(inserted.rows[0]);
    });
  }

  async appendAuditEvent(input: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<AuditEventRecord> {
    return withPostgresTx(this.pool, (client) => this.appendAuditEventTx(client, input));
  }

  async listAuditEvents(contractId: string): Promise<AuditEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM audit_events WHERE contract_id = $1 ORDER BY sequence_no ASC`,
      [contractId]
    );
    return res.rows.map(mapAuditRow);
  }

  async listRecentAuditEventsForAdmin(limit = 50): Promise<AuditEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM audit_events ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map(mapAuditRow);
  }

  async createNotification(
    input: Omit<NotificationRecord, "id" | "isRead" | "createdAt">
  ): Promise<NotificationRecord | null> {
    return withPostgresTx(this.pool, (client) =>
      this.insertNotificationTx(client, input)
    );
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map(mapNotificationRow);
  }

  async markNotificationsRead(userId: string, notificationIds?: string[]): Promise<number> {
    return withPostgresTx(this.pool, async (client) => {
      if (!notificationIds || notificationIds.length === 0) {
        const res = await client.query(
          `UPDATE notifications SET is_read = TRUE WHERE recipient_user_id = $1`,
          [userId]
        );
        return res.rowCount ?? 0;
      }
      const res = await client.query(
        `UPDATE notifications SET is_read = TRUE WHERE recipient_user_id = $1 AND id = ANY($2::text[])`,
        [userId, notificationIds]
      );
      return res.rowCount ?? 0;
    });
  }

  async upsertSimulatedIntent(intent: SimulatedIntentRow): Promise<SimulatedIntentRow> {
    return withPostgresTx(this.pool, async (client) => {
      await client.query(
        `INSERT INTO simulated_payment_intents (
          id, contract_id, amount_minor, amount_capturable_minor, amount_received_minor,
          currency, capture_method, status, client_secret, expires_at, metadata_json, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)
        ON CONFLICT(id) DO UPDATE SET
          amount_capturable_minor = EXCLUDED.amount_capturable_minor,
          amount_received_minor = EXCLUDED.amount_received_minor,
          status = EXCLUDED.status,
          expires_at = EXCLUDED.expires_at,
          updated_at = EXCLUDED.updated_at`,
        [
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
          intent.updatedAt,
        ]
      );
      const res = await client.query(
        `SELECT * FROM simulated_payment_intents WHERE id = $1`,
        [intent.id]
      );
      return mapSimulatedIntentRow(res.rows[0]);
    });
  }

  async getSimulatedIntent(id: string): Promise<SimulatedIntentRow | null> {
    const res = await this.pool.query(
      `SELECT * FROM simulated_payment_intents WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapSimulatedIntentRow(res.rows[0]) : null;
  }
}
