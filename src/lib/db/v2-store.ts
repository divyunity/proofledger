import { newId } from "@/lib/crypto/hash";
import { runImmediateTransaction, type SqliteDb } from "@/lib/db/sqlite-client";
import type { V2EcosystemStore } from "@/lib/db/v2-store-types";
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

export type { V2EcosystemStore };

function nowIso(): string {
  return new Date().toISOString();
}

export class SqliteV2Store implements V2EcosystemStore {
  constructor(private readonly db: SqliteDb) {}

  async seedV2Defaults(): Promise<void> {
    const ts = nowIso();
    runImmediateTransaction(this.db, (conn) => {
      const orgs = conn.prepare(`SELECT id, name, kind FROM organisations`).all() as Array<{
        id: string;
        name: string;
        kind: string;
      }>;
      for (const o of orgs) {
        const slug = o.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        const caps =
          o.kind === "VENDOR"
            ? JSON.stringify(["DATA_ANNOTATION", "TEXT_CLASSIFICATION", "QA_REVIEW"])
            : "[]";
        conn
          .prepare(
            `UPDATE organisations SET
              slug = COALESCE(slug, ?),
              service_capabilities_json = CASE WHEN service_capabilities_json = '[]' THEN ? ELSE service_capabilities_json END
             WHERE id = ?`
          )
          .run(slug, caps, o.id);
      }

      const users = conn
        .prepare(`SELECT id, organisation_id, role FROM users`)
        .all() as Array<{ id: string; organisation_id: string; role: string }>;
      for (const u of users) {
        conn
          .prepare(
            `INSERT OR IGNORE INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
             VALUES (?, ?, ?, ?, 1, ?)`
          )
          .run(`mbr_${u.id}`, u.organisation_id, u.id, u.role, ts);
        conn
          .prepare(
            `UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`
          )
          .run(ts, u.id);
        conn
          .prepare(
            `INSERT OR IGNORE INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
             VALUES (?, 1, 1, 0, ?)`
          )
          .run(u.id, ts);
      }

      conn
        .prepare(
          `INSERT OR IGNORE INTO system_config (key, value_json, updated_by, updated_at) VALUES (?, ?, 'system', ?)`
        )
        .run(
          "platform_defaults",
          JSON.stringify({
            usdMinimumSettlementMinor: 50,
            defaultPlatformFeeBps: 250,
            maxUploadBytes: 5 * 1024 * 1024,
            allowDemoModeEnv: process.env.ALLOW_DEMO_MODE !== "false",
          }),
          ts
        );
    });
  }

  // ---------------- Organisations & Profiles ----------------
  async listOrganisations(kind?: string): Promise<OrganisationProfile[]> {
    const sql = kind
      ? `SELECT * FROM organisations WHERE kind = ? ORDER BY created_at DESC`
      : `SELECT * FROM organisations ORDER BY created_at DESC`;
    const rows = (
      kind ? this.db.prepare(sql).all(kind) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      slug: r.slug ? String(r.slug) : String(r.id),
      kind: r.kind as OrganisationProfile["kind"],
      description: String(r.description ?? ""),
      serviceCapabilities: JSON.parse(String(r.service_capabilities_json || "[]")),
      stripeCustomerId: r.stripe_customer_id ? String(r.stripe_customer_id) : null,
      stripeConnectAccountId: r.stripe_connect_account_id
        ? String(r.stripe_connect_account_id)
        : null,
      connectStatus: (r.connect_status || "NOT_STARTED") as ConnectStatus,
      isDemoWorkspace: Boolean(r.is_demo_workspace),
      isSuspended: Boolean(r.is_suspended),
      createdAt: String(r.created_at),
    }));
  }

  async getOrganisationProfile(orgId: string): Promise<OrganisationProfile | null> {
    const r = this.db
      .prepare(`SELECT * FROM organisations WHERE id = ?`)
      .get(orgId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      slug: r.slug ? String(r.slug) : String(r.id),
      kind: r.kind as OrganisationProfile["kind"],
      description: String(r.description ?? ""),
      serviceCapabilities: JSON.parse(String(r.service_capabilities_json || "[]")),
      stripeCustomerId: r.stripe_customer_id ? String(r.stripe_customer_id) : null,
      stripeConnectAccountId: r.stripe_connect_account_id
        ? String(r.stripe_connect_account_id)
        : null,
      connectStatus: (r.connect_status || "NOT_STARTED") as ConnectStatus,
      isDemoWorkspace: Boolean(r.is_demo_workspace),
      isSuspended: Boolean(r.is_suspended),
      createdAt: String(r.created_at),
    };
  }

  async updateOrganisationProfile(input: {
    organisationId: string;
    name?: string;
    description?: string;
    serviceCapabilities?: string[];
    stripeCustomerId?: string | null;
    stripeConnectAccountId?: string | null;
    connectStatus?: ConnectStatus;
    isSuspended?: boolean;
  }): Promise<OrganisationProfile> {
    runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(
          `UPDATE organisations SET
            name = COALESCE(?, name),
            description = COALESCE(?, description),
            service_capabilities_json = COALESCE(?, service_capabilities_json),
            stripe_customer_id = COALESCE(?, stripe_customer_id),
            stripe_connect_account_id = COALESCE(?, stripe_connect_account_id),
            connect_status = COALESCE(?, connect_status),
            is_suspended = COALESCE(?, is_suspended)
           WHERE id = ?`
        )
        .run(
          input.name ?? null,
          input.description ?? null,
          input.serviceCapabilities ? JSON.stringify(input.serviceCapabilities) : null,
          input.stripeCustomerId ?? null,
          input.stripeConnectAccountId ?? null,
          input.connectStatus ?? null,
          input.isSuspended === undefined ? null : input.isSuspended ? 1 : 0,
          input.organisationId
        );
    });
    return (await this.getOrganisationProfile(input.organisationId))!;
  }

  // ---------------- Real Auth, Users, Sessions & Invitations ----------------
  async getUserAuthRowByEmail(email: string): Promise<{
    user: AuthUserProfile;
    passwordHash: string | null;
  } | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE LOWER(email) = LOWER(?)`)
      .get(email.trim()) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      user: {
        id: String(r.id),
        organisationId: String(r.organisation_id),
        role: r.role as Role,
        email: String(r.email),
        displayName: String(r.display_name),
        status: (r.status || "ACTIVE") as AuthUserProfile["status"],
        emailVerifiedAt: r.email_verified_at ? String(r.email_verified_at) : null,
        createdAt: String(r.created_at),
      },
      passwordHash: r.password_hash ? String(r.password_hash) : null,
    };
  }

  async getUserAuthProfile(userId: string): Promise<AuthUserProfile | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(userId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      organisationId: String(r.organisation_id),
      role: r.role as Role,
      email: String(r.email),
      displayName: String(r.display_name),
      status: (r.status || "ACTIVE") as AuthUserProfile["status"],
      emailVerifiedAt: r.email_verified_at ? String(r.email_verified_at) : null,
      createdAt: String(r.created_at),
    };
  }

  async listAllUsersForAdmin(): Promise<AuthUserProfile[]> {
    const rows = this.db
      .prepare(`SELECT * FROM users ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      role: r.role as Role,
      email: String(r.email),
      displayName: String(r.display_name),
      status: (r.status || "ACTIVE") as AuthUserProfile["status"],
      emailVerifiedAt: r.email_verified_at ? String(r.email_verified_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async createUserAndOrganisation(input: {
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
  }): Promise<AuthUserProfile> {
    const ts = nowIso();
    runImmediateTransaction(this.db, (conn) => {
      if (input.createNewOrg) {
        const slug = input.organisationName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        conn
          .prepare(
            `INSERT INTO organisations (
              id, name, slug, kind, description, service_capabilities_json, is_demo_workspace, created_at
            ) VALUES (?, ?, ?, ?, '', ?, 0, ?)`
          )
          .run(
            input.organisationId,
            input.organisationName,
            `${slug}-${input.organisationId.slice(-4)}`,
            input.organisationKind,
            JSON.stringify(input.serviceCapabilities),
            ts
          );
      }

      conn
        .prepare(
          `INSERT INTO users (
            id, organisation_id, role, email, display_name, password_hash, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`
        )
        .run(
          input.userId,
          input.organisationId,
          input.role,
          input.email.trim().toLowerCase(),
          input.displayName,
          input.passwordHash,
          ts
        );

      conn
        .prepare(
          `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
           VALUES (?, ?, ?, ?, 1, ?)`
        )
        .run(newId("om"), input.organisationId, input.userId, input.role, ts);

      conn
        .prepare(
          `INSERT OR IGNORE INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
           VALUES (?, 1, 1, 0, ?)`
        )
        .run(input.userId, ts);
    });
    return (await this.getUserAuthProfile(input.userId))!;
  }

  async createUserSession(input: {
    userId: string;
    activeOrganisationId: string;
    tokenHash: string;
    expiresAt: string;
    userAgent: string | null;
    ipAddress: string | null;
  }): Promise<string> {
    const id = newId("ses");
    this.db
      .prepare(
        `INSERT INTO user_sessions (
          id, user_id, active_organisation_id, token_hash, user_agent, ip_address, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.userId,
        input.activeOrganisationId,
        input.tokenHash,
        input.userAgent,
        input.ipAddress,
        input.expiresAt,
        nowIso()
      );
    return id;
  }

  async resolveActiveSessionByTokenHash(tokenHash: string): Promise<{
    sessionId: string;
    user: AuthUserProfile;
    activeOrganisation: OrganisationProfile;
    memberRole: Role;
  } | null> {
    const s = this.db
      .prepare(
        `SELECT * FROM user_sessions WHERE token_hash = ? AND revoked_at IS NULL`
      )
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!s) return null;
    if (Date.parse(String(s.expires_at)) < Date.now()) return null;

    const user = await this.getUserAuthProfile(String(s.user_id));
    if (!user || user.status !== "ACTIVE") return null;

    const org = await this.getOrganisationProfile(String(s.active_organisation_id));
    if (!org || org.isSuspended) return null;

    const mbr = this.db
      .prepare(
        `SELECT role, is_active FROM organisation_members WHERE organisation_id = ? AND user_id = ?`
      )
      .get(org.id, user.id) as { role: Role; is_active: number } | undefined;

    if (!mbr || !mbr.is_active) return null;

    return {
      sessionId: String(s.id),
      user,
      activeOrganisation: org,
      memberRole: mbr.role,
    };
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    this.db
      .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?`)
      .run(nowIso(), tokenHash);
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    this.db
      .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`)
      .run(nowIso(), userId);
  }

  async switchSessionOrganisation(sessionId: string, organisationId: string): Promise<void> {
    this.db
      .prepare(`UPDATE user_sessions SET active_organisation_id = ? WHERE id = ?`)
      .run(organisationId, sessionId);
  }

  async createAuthToken(input: {
    userId: string;
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET";
    tokenHash: string;
    expiresAt: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(newId("tok"), input.userId, input.purpose, input.tokenHash, input.expiresAt, nowIso());
  }

  async consumeAuthToken(
    tokenHash: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<string | null> {
    return runImmediateTransaction(this.db, (conn) => {
      const row = conn
        .prepare(
          `SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?`
        )
        .get(tokenHash, purpose) as
        | { id: string; user_id: string; expires_at: string; used_at: string | null }
        | undefined;
      if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
        return null;
      }
      conn
        .prepare(`UPDATE auth_tokens SET used_at = ? WHERE id = ?`)
        .run(nowIso(), row.id);
      return row.user_id;
    });
  }

  async invalidateUnusedAuthTokens(
    userId: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL`
      )
      .run(nowIso(), userId, purpose);
  }

  async markEmailVerified(userId: string): Promise<void> {
    this.db
      .prepare(`UPDATE users SET email_verified_at = ? WHERE id = ?`)
      .run(nowIso(), userId);
  }

  async updateUserPassword(userId: string, passwordHash: string): Promise<void> {
    runImmediateTransaction(this.db, (conn) => {
      conn.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(passwordHash, userId);
      conn
        .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`)
        .run(nowIso(), userId);
    });
  }

  async updateUserProfile(userId: string, displayName: string): Promise<AuthUserProfile> {
    this.db
      .prepare(`UPDATE users SET display_name = ? WHERE id = ?`)
      .run(displayName, userId);
    return (await this.getUserAuthProfile(userId))!;
  }

  async setUserStatus(userId: string, status: AuthUserProfile["status"]): Promise<void> {
    runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(
          `UPDATE users SET status = ?, deleted_at = CASE WHEN ? = 'DELETED' THEN ? ELSE deleted_at END WHERE id = ?`
        )
        .run(status, status, nowIso(), userId);
      if (status !== "ACTIVE") {
        conn
          .prepare(`UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`)
          .run(nowIso(), userId);
      }
    });
  }

  async listUserMemberships(userId: string): Promise<OrganisationMembership[]> {
    const rows = this.db
      .prepare(
        `SELECT om.*, o.name AS org_name, o.kind AS org_kind
         FROM organisation_members om
         JOIN organisations o ON o.id = om.organisation_id
         WHERE om.user_id = ? AND om.is_active = 1`
      )
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      organisationName: String(r.org_name),
      organisationKind: String(r.org_kind),
      userId: String(r.user_id),
      role: r.role as Role,
      isActive: Boolean(r.is_active),
      createdAt: String(r.created_at),
    }));
  }

  async listOrgMembers(
    organisationId: string
  ): Promise<
    Array<OrganisationMembership & { email: string; displayName: string; userStatus: string }>
  > {
    const rows = this.db
      .prepare(
        `SELECT om.*, o.name AS org_name, o.kind AS org_kind, u.email, u.display_name, u.status AS user_status
         FROM organisation_members om
         JOIN organisations o ON o.id = om.organisation_id
         JOIN users u ON u.id = om.user_id
         WHERE om.organisation_id = ?`
      )
      .all(organisationId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      organisationName: String(r.org_name),
      organisationKind: String(r.org_kind),
      userId: String(r.user_id),
      role: r.role as Role,
      isActive: Boolean(r.is_active),
      createdAt: String(r.created_at),
      email: String(r.email),
      displayName: String(r.display_name),
      userStatus: String(r.user_status || "ACTIVE"),
    }));
  }

  async upsertOrgMembership(input: {
    organisationId: string;
    userId: string;
    role: Role;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(organisation_id, user_id) DO UPDATE SET role = excluded.role, is_active = 1`
      )
      .run(newId("om"), input.organisationId, input.userId, input.role, nowIso());
  }

  async updateOrgMemberRoleAndStatus(input: {
    organisationId: string;
    userId: string;
    role: Role;
    isActive: boolean;
  }): Promise<void> {
    runImmediateTransaction(this.db, (conn) => {
      conn
        .prepare(
          `UPDATE organisation_members SET role = ?, is_active = ? WHERE organisation_id = ? AND user_id = ?`
        )
        .run(input.role, input.isActive ? 1 : 0, input.organisationId, input.userId);
      conn
        .prepare(
          `UPDATE users SET role = ? WHERE id = ? AND organisation_id = ?`
        )
        .run(input.role, input.userId, input.organisationId);
    });
  }

  async createOrgInvitation(input: {
    organisationId: string;
    email: string;
    role: Role;
    invitedBy: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<OrganisationInvitation> {
    const id = newId("inv");
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO organisation_invitations (
          id, organisation_id, email, role, invited_by, token_hash, status, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`
      )
      .run(
        id,
        input.organisationId,
        input.email.trim().toLowerCase(),
        input.role,
        input.invitedBy,
        input.tokenHash,
        input.expiresAt,
        ts
      );
    return {
      id,
      organisationId: input.organisationId,
      email: input.email.trim().toLowerCase(),
      role: input.role,
      invitedBy: input.invitedBy,
      status: "PENDING",
      expiresAt: input.expiresAt,
      createdAt: ts,
    };
  }

  async listOrgInvitations(organisationId: string): Promise<OrganisationInvitation[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM organisation_invitations WHERE organisation_id = ? ORDER BY created_at DESC`
      )
      .all(organisationId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      email: String(r.email),
      role: r.role as Role,
      invitedBy: String(r.invited_by),
      status: r.status as OrganisationInvitation["status"],
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    }));
  }

  async acceptOrgInvitation(
    tokenHash: string,
    userId: string,
    userEmail: string
  ): Promise<OrganisationInvitation | null> {
    return runImmediateTransaction(this.db, (conn) => {
      const r = conn
        .prepare(`SELECT * FROM organisation_invitations WHERE token_hash = ? AND status = 'PENDING'`)
        .get(tokenHash) as Record<string, unknown> | undefined;
      if (!r || Date.parse(String(r.expires_at)) < Date.now()) return null;
      if (String(r.email).toLowerCase() !== userEmail.trim().toLowerCase()) return null;

      conn
        .prepare(`UPDATE organisation_invitations SET status = 'ACCEPTED' WHERE id = ?`)
        .run(String(r.id));
      conn
        .prepare(
          `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(organisation_id, user_id) DO UPDATE SET role = excluded.role, is_active = 1`
        )
        .run(newId("om"), String(r.organisation_id), userId, String(r.role), nowIso());

      return {
        id: String(r.id),
        organisationId: String(r.organisation_id),
        email: String(r.email),
        role: r.role as Role,
        invitedBy: String(r.invited_by),
        status: "ACCEPTED",
        expiresAt: String(r.expires_at),
        createdAt: String(r.created_at),
      };
    });
  }

  async recordSecurityEvent(input: {
    userId: string | null;
    organisationId: string | null;
    eventType: string;
    severity?: "INFO" | "WARN" | "HIGH";
    details?: Record<string, unknown>;
    ipAddress?: string | null;
  }): Promise<SecurityEventRecord> {
    const ev: SecurityEventRecord = {
      id: newId("sec"),
      userId: input.userId,
      organisationId: input.organisationId,
      eventType: input.eventType,
      severity: input.severity ?? "INFO",
      details: input.details ?? {},
      ipAddress: input.ipAddress ?? null,
      createdAt: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO security_events (id, user_id, organisation_id, event_type, severity, details_json, ip_address, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.id,
        ev.userId,
        ev.organisationId,
        ev.eventType,
        ev.severity,
        JSON.stringify(ev.details),
        ev.ipAddress,
        ev.createdAt
      );
    return ev;
  }

  async listSecurityEvents(limit = 50): Promise<SecurityEventRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM security_events ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      userId: r.user_id ? String(r.user_id) : null,
      organisationId: r.organisation_id ? String(r.organisation_id) : null,
      eventType: String(r.event_type),
      severity: r.severity as SecurityEventRecord["severity"],
      details: JSON.parse(String(r.details_json || "{}")),
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      createdAt: String(r.created_at),
    }));
  }

  // ---------------- Contract v2 Metadata, Negotiation & Milestones ----------------
  async upsertContractV2Metadata(meta: ContractV2Metadata): Promise<ContractV2Metadata> {
    this.db
      .prepare(
        `INSERT INTO contract_v2_metadata (
          contract_id, pricing_model, billing_cadence, negotiation_status, adapter_type,
          platform_fee_bps, buyer_accepted_at, vendor_accepted_at,
          stripe_customer_id, stripe_product_id, stripe_price_id, stripe_meter_id,
          stripe_meter_event_name, stripe_subscription_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(contract_id) DO UPDATE SET
          pricing_model = excluded.pricing_model,
          billing_cadence = excluded.billing_cadence,
          negotiation_status = excluded.negotiation_status,
          adapter_type = excluded.adapter_type,
          platform_fee_bps = excluded.platform_fee_bps,
          buyer_accepted_at = excluded.buyer_accepted_at,
          vendor_accepted_at = excluded.vendor_accepted_at,
          stripe_customer_id = COALESCE(excluded.stripe_customer_id, contract_v2_metadata.stripe_customer_id),
          stripe_product_id = COALESCE(excluded.stripe_product_id, contract_v2_metadata.stripe_product_id),
          stripe_price_id = COALESCE(excluded.stripe_price_id, contract_v2_metadata.stripe_price_id),
          stripe_meter_id = COALESCE(excluded.stripe_meter_id, contract_v2_metadata.stripe_meter_id),
          stripe_meter_event_name = COALESCE(excluded.stripe_meter_event_name, contract_v2_metadata.stripe_meter_event_name),
          stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, contract_v2_metadata.stripe_subscription_id)`
      )
      .run(
        meta.contractId,
        meta.pricingModel,
        meta.billingCadence,
        meta.negotiationStatus,
        meta.adapterType,
        meta.platformFeeBps,
        meta.buyerAcceptedAt,
        meta.vendorAcceptedAt,
        meta.stripeCustomerId,
        meta.stripeProductId,
        meta.stripePriceId,
        meta.stripeMeterId,
        meta.stripeMeterEventName,
        meta.stripeSubscriptionId
      );
    return (await this.getContractV2Metadata(meta.contractId))!;
  }

  async getContractV2Metadata(contractId: string): Promise<ContractV2Metadata | null> {
    const r = this.db
      .prepare(`SELECT * FROM contract_v2_metadata WHERE contract_id = ?`)
      .get(contractId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      contractId: String(r.contract_id),
      pricingModel: r.pricing_model as ContractV2Metadata["pricingModel"],
      billingCadence: r.billing_cadence as ContractV2Metadata["billingCadence"],
      negotiationStatus: r.negotiation_status as ContractV2Metadata["negotiationStatus"],
      adapterType: r.adapter_type as ContractV2Metadata["adapterType"],
      platformFeeBps: Number(r.platform_fee_bps),
      buyerAcceptedAt: r.buyer_accepted_at ? String(r.buyer_accepted_at) : null,
      vendorAcceptedAt: r.vendor_accepted_at ? String(r.vendor_accepted_at) : null,
      stripeCustomerId: r.stripe_customer_id ? String(r.stripe_customer_id) : null,
      stripeProductId: r.stripe_product_id ? String(r.stripe_product_id) : null,
      stripePriceId: r.stripe_price_id ? String(r.stripe_price_id) : null,
      stripeMeterId: r.stripe_meter_id ? String(r.stripe_meter_id) : null,
      stripeMeterEventName: r.stripe_meter_event_name
        ? String(r.stripe_meter_event_name)
        : null,
      stripeSubscriptionId: r.stripe_subscription_id
        ? String(r.stripe_subscription_id)
        : null,
    };
  }

  async addNegotiationEvent(input: {
    contractId: string;
    actorId: string;
    actorRole: ActorType;
    action: ContractNegotiationEvent["action"];
    proposedTerms: Record<string, unknown>;
    message: string;
  }): Promise<ContractNegotiationEvent> {
    const ev: ContractNegotiationEvent = {
      id: newId("neg"),
      contractId: input.contractId,
      actorId: input.actorId,
      actorRole: input.actorRole,
      action: input.action,
      proposedTerms: input.proposedTerms,
      message: input.message,
      createdAt: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO contract_negotiation_events (id, contract_id, actor_id, actor_role, action, proposed_terms_json, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.id,
        ev.contractId,
        ev.actorId,
        ev.actorRole,
        ev.action,
        JSON.stringify(ev.proposedTerms),
        ev.message,
        ev.createdAt
      );
    return ev;
  }

  async listNegotiationEvents(contractId: string): Promise<ContractNegotiationEvent[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM contract_negotiation_events WHERE contract_id = ? ORDER BY created_at ASC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      actorId: String(r.actor_id),
      actorRole: r.actor_role as ActorType,
      action: r.action as ContractNegotiationEvent["action"],
      proposedTerms: JSON.parse(String(r.proposed_terms_json || "{}")),
      message: String(r.message),
      createdAt: String(r.created_at),
    }));
  }

  async createMilestone(input: {
    contractId: string;
    sequenceNo?: number;
    title: string;
    targetQuantity: number;
    amountMinor: number;
    dueDate: string | null;
  }): Promise<ContractMilestone> {
    return runImmediateTransaction(this.db, (conn) => {
      const seqRow = conn
        .prepare(
          `SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM contract_milestones WHERE contract_id = ?`
        )
        .get(input.contractId) as { max_seq: number };
      const sequenceNo = input.sequenceNo ?? Number(seqRow.max_seq) + 1;
      const m: ContractMilestone = {
        id: newId("mls"),
        contractId: input.contractId,
        sequenceNo,
        title: input.title,
        targetQuantity: input.targetQuantity,
        amountMinor: input.amountMinor,
        status: "PENDING",
        dueDate: input.dueDate,
        createdAt: nowIso(),
      };
      conn
        .prepare(
          `INSERT INTO contract_milestones (id, contract_id, sequence_no, title, target_quantity, amount_minor, status, due_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          m.id,
          m.contractId,
          m.sequenceNo,
          m.title,
          m.targetQuantity,
          m.amountMinor,
          m.status,
          m.dueDate,
          m.createdAt
        );
      return m;
    });
  }

  async listMilestones(contractId: string): Promise<ContractMilestone[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM contract_milestones WHERE contract_id = ? ORDER BY sequence_no ASC`
      )
      .all(contractId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      sequenceNo: Number(r.sequence_no),
      title: String(r.title),
      targetQuantity: Number(r.target_quantity),
      amountMinor: Number(r.amount_minor),
      status: r.status as ContractMilestone["status"],
      dueDate: r.due_date ? String(r.due_date) : null,
      createdAt: String(r.created_at),
    }));
  }

  // ---------------- Disputes ----------------
  async createDispute(
    input: Omit<DisputeRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<DisputeRecord> {
    const ts = nowIso();
    const d: DisputeRecord = {
      ...input,
      id: newId("dsp"),
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO disputes (
          id, contract_id, verification_receipt_id, deliverable_id, opened_by, opened_role,
          reason_code, description, evidence_json, status, assigned_reviewer_id,
          buyer_response, resolution_summary, resolved_by, resolved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.id,
        d.contractId,
        d.verificationReceiptId,
        d.deliverableId,
        d.openedBy,
        d.openedRole,
        d.reasonCode,
        d.description,
        JSON.stringify(d.evidence),
        d.status,
        d.assignedReviewerId,
        d.buyerResponse,
        d.resolutionSummary,
        d.resolvedBy,
        d.resolvedAt,
        d.createdAt,
        d.updatedAt
      );
    return d;
  }

  async listDisputes(filter?: {
    contractId?: string;
    reviewerId?: string;
  }): Promise<DisputeRecord[]> {
    let sql = `SELECT * FROM disputes`;
    const args: unknown[] = [];
    if (filter?.contractId) {
      sql += ` WHERE contract_id = ?`;
      args.push(filter.contractId);
    } else if (filter?.reviewerId) {
      sql += ` WHERE assigned_reviewer_id = ?`;
      args.push(filter.reviewerId);
    }
    sql += ` ORDER BY updated_at DESC`;
    const rows = this.db.prepare(sql).all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      verificationReceiptId: String(r.verification_receipt_id),
      deliverableId: String(r.deliverable_id),
      openedBy: String(r.opened_by),
      openedRole: r.opened_role as Role,
      reasonCode: String(r.reason_code),
      description: String(r.description),
      evidence: JSON.parse(String(r.evidence_json || "{}")),
      status: r.status as DisputeStatus,
      assignedReviewerId: r.assigned_reviewer_id ? String(r.assigned_reviewer_id) : null,
      buyerResponse: r.buyer_response ? String(r.buyer_response) : null,
      resolutionSummary: r.resolution_summary ? String(r.resolution_summary) : null,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async getDisputeById(disputeId: string): Promise<DisputeRecord | null> {
    const rows = this.db
      .prepare(`SELECT * FROM disputes WHERE id = ?`)
      .all(disputeId) as Record<string, unknown>[];
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      contractId: String(r.contract_id),
      verificationReceiptId: String(r.verification_receipt_id),
      deliverableId: String(r.deliverable_id),
      openedBy: String(r.opened_by),
      openedRole: r.opened_role as Role,
      reasonCode: String(r.reason_code),
      description: String(r.description),
      evidence: JSON.parse(String(r.evidence_json || "{}")),
      status: r.status as DisputeStatus,
      assignedReviewerId: r.assigned_reviewer_id ? String(r.assigned_reviewer_id) : null,
      buyerResponse: r.buyer_response ? String(r.buyer_response) : null,
      resolutionSummary: r.resolution_summary ? String(r.resolution_summary) : null,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async updateDispute(input: {
    disputeId: string;
    status: DisputeStatus;
    buyerResponse?: string | null;
    assignedReviewerId?: string | null;
    resolutionSummary?: string | null;
    resolvedBy?: string | null;
    resolvedAt?: string | null;
  }): Promise<DisputeRecord> {
    this.db
      .prepare(
        `UPDATE disputes SET
          status = ?,
          buyer_response = COALESCE(?, buyer_response),
          assigned_reviewer_id = COALESCE(?, assigned_reviewer_id),
          resolution_summary = COALESCE(?, resolution_summary),
          resolved_by = COALESCE(?, resolved_by),
          resolved_at = COALESCE(?, resolved_at),
          updated_at = ?
         WHERE id = ?`
      )
      .run(
        input.status,
        input.buyerResponse ?? null,
        input.assignedReviewerId ?? null,
        input.resolutionSummary ?? null,
        input.resolvedBy ?? null,
        input.resolvedAt ?? null,
        nowIso(),
        input.disputeId
      );
    return (await this.getDisputeById(input.disputeId))!;
  }

  async addDisputeMessage(input: {
    disputeId: string;
    authorId: string;
    authorRole: ActorType;
    body: string;
    attachments?: string[];
  }): Promise<DisputeMessageRecord> {
    const m: DisputeMessageRecord = {
      id: newId("dmsg"),
      disputeId: input.disputeId,
      authorId: input.authorId,
      authorRole: input.authorRole,
      body: input.body,
      attachments: input.attachments ?? [],
      createdAt: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO dispute_messages (id, dispute_id, author_id, author_role, body, attachments_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        m.id,
        m.disputeId,
        m.authorId,
        m.authorRole,
        m.body,
        JSON.stringify(m.attachments),
        m.createdAt
      );
    return m;
  }

  async listDisputeMessages(disputeId: string): Promise<DisputeMessageRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM dispute_messages WHERE dispute_id = ? ORDER BY created_at ASC`)
      .all(disputeId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      disputeId: String(r.dispute_id),
      authorId: String(r.author_id),
      authorRole: r.author_role as ActorType,
      body: String(r.body),
      attachments: JSON.parse(String(r.attachments_json || "[]")),
      createdAt: String(r.created_at),
    }));
  }

  // ---------------- Billing, Invoices, Refunds, Adjustments & Connect ----------------
  async recordBillingUsageReport(
    input: Omit<BillingUsageReportRecord, "id" | "createdAt">
  ): Promise<BillingUsageReportRecord> {
    const rec: BillingUsageReportRecord = {
      ...input,
      id: newId("usg"),
      createdAt: nowIso(),
    };
    this.db
      .prepare(
        `INSERT INTO billing_usage_reports (
          id, contract_id, settlement_id, verification_receipt_id, billable_identity,
          stripe_meter_event_id, quantity, unit_price_minor, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.contractId,
        rec.settlementId,
        rec.verificationReceiptId,
        rec.billableIdentity,
        rec.stripeMeterEventId,
        rec.quantity,
        rec.unitPriceMinor,
        rec.status,
        rec.createdAt
      );
    return rec;
  }

  async listBillingUsageReports(contractId?: string): Promise<BillingUsageReportRecord[]> {
    const sql = contractId
      ? `SELECT * FROM billing_usage_reports WHERE contract_id = ? ORDER BY created_at DESC`
      : `SELECT * FROM billing_usage_reports ORDER BY created_at DESC`;
    const rows = (
      contractId ? this.db.prepare(sql).all(contractId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      settlementId: r.settlement_id ? String(r.settlement_id) : null,
      verificationReceiptId: String(r.verification_receipt_id),
      billableIdentity: String(r.billable_identity),
      stripeMeterEventId: String(r.stripe_meter_event_id),
      quantity: Number(r.quantity),
      unitPriceMinor: Number(r.unit_price_minor),
      status: r.status as BillingUsageReportRecord["status"],
      createdAt: String(r.created_at),
    }));
  }

  async markBillingUsageReportsInvoiced(reportIds: string[]): Promise<void> {
    if (reportIds.length === 0) return;
    runImmediateTransaction(this.db, (conn) => {
      const placeholders = reportIds.map(() => "?").join(",");
      conn
        .prepare(`UPDATE billing_usage_reports SET status = 'INVOICED' WHERE id IN (${placeholders})`)
        .run(...reportIds);
    });
  }

  async upsertStripeInvoice(
    input: Omit<StripeInvoiceRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripeInvoiceRecord> {
    const ts = nowIso();
    const id = newId("inv");
    this.db
      .prepare(
        `INSERT INTO stripe_invoices (
          id, contract_id, settlement_id, stripe_invoice_id, stripe_customer_id,
          amount_due_minor, amount_paid_minor, currency, status, hosted_invoice_url,
          invoice_pdf_url, period_start, period_end, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(stripe_invoice_id) DO UPDATE SET
          amount_due_minor = excluded.amount_due_minor,
          amount_paid_minor = excluded.amount_paid_minor,
          status = excluded.status,
          hosted_invoice_url = COALESCE(excluded.hosted_invoice_url, stripe_invoices.hosted_invoice_url),
          invoice_pdf_url = COALESCE(excluded.invoice_pdf_url, stripe_invoices.invoice_pdf_url),
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        input.contractId,
        input.settlementId,
        input.stripeInvoiceId,
        input.stripeCustomerId,
        input.amountDueMinor,
        input.amountPaidMinor,
        input.currency,
        input.status,
        input.hostedInvoiceUrl,
        input.invoicePdfUrl,
        input.periodStart,
        input.periodEnd,
        ts,
        ts
      );
    const list = await this.listStripeInvoices(input.contractId);
    return list.find((x) => x.stripeInvoiceId === input.stripeInvoiceId)!;
  }

  async listStripeInvoices(contractId?: string): Promise<StripeInvoiceRecord[]> {
    const sql = contractId
      ? `SELECT * FROM stripe_invoices WHERE contract_id = ? ORDER BY created_at DESC`
      : `SELECT * FROM stripe_invoices ORDER BY created_at DESC`;
    const rows = (
      contractId ? this.db.prepare(sql).all(contractId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      settlementId: r.settlement_id ? String(r.settlement_id) : null,
      stripeInvoiceId: String(r.stripe_invoice_id),
      stripeCustomerId: String(r.stripe_customer_id),
      amountDueMinor: Number(r.amount_due_minor),
      amountPaidMinor: Number(r.amount_paid_minor),
      currency: String(r.currency),
      status: r.status as StripeInvoiceRecord["status"],
      hostedInvoiceUrl: r.hosted_invoice_url ? String(r.hosted_invoice_url) : null,
      invoicePdfUrl: r.invoice_pdf_url ? String(r.invoice_pdf_url) : null,
      periodStart: r.period_start ? String(r.period_start) : null,
      periodEnd: r.period_end ? String(r.period_end) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async createRefundOrAdjustment(
    input: Omit<RefundOrAdjustmentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<RefundOrAdjustmentRecord> {
    const ts = nowIso();
    const rec: RefundOrAdjustmentRecord = {
      ...input,
      id: newId("adj"),
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO refunds_and_adjustments (
          id, contract_id, settlement_id, kind, amount_minor, currency, reason,
          stripe_refund_id, stripe_payment_intent_id, status, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.contractId,
        rec.settlementId,
        rec.kind,
        rec.amountMinor,
        rec.currency,
        rec.reason,
        rec.stripeRefundId,
        rec.stripePaymentIntentId,
        rec.status,
        rec.createdBy,
        rec.createdAt,
        rec.updatedAt
      );
    return rec;
  }

  async listRefundsAndAdjustments(
    contractId?: string
  ): Promise<RefundOrAdjustmentRecord[]> {
    const sql = contractId
      ? `SELECT * FROM refunds_and_adjustments WHERE contract_id = ? ORDER BY created_at DESC`
      : `SELECT * FROM refunds_and_adjustments ORDER BY created_at DESC`;
    const rows = (
      contractId ? this.db.prepare(sql).all(contractId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      settlementId: String(r.settlement_id),
      kind: r.kind as RefundOrAdjustmentRecord["kind"],
      amountMinor: Number(r.amount_minor),
      currency: String(r.currency),
      reason: String(r.reason),
      stripeRefundId: r.stripe_refund_id ? String(r.stripe_refund_id) : null,
      stripePaymentIntentId: r.stripe_payment_intent_id
        ? String(r.stripe_payment_intent_id)
        : null,
      status: r.status as RefundOrAdjustmentRecord["status"],
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async recordConnectTransferOrPayout(
    input: Omit<ConnectTransferPayoutRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<ConnectTransferPayoutRecord> {
    const ts = nowIso();
    const rec: ConnectTransferPayoutRecord = {
      ...input,
      id: newId("trf"),
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO connect_transfers_and_payouts (
          id, contract_id, settlement_id, vendor_org_id, stripe_connect_account_id,
          stripe_transfer_id, stripe_payout_id, gross_amount_minor, platform_fee_minor,
          net_amount_minor, currency, status, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.contractId,
        rec.settlementId,
        rec.vendorOrgId,
        rec.stripeConnectAccountId,
        rec.stripeTransferId,
        rec.stripePayoutId,
        rec.grossAmountMinor,
        rec.platformFeeMinor,
        rec.netAmountMinor,
        rec.currency,
        rec.status,
        rec.errorMessage,
        rec.createdAt,
        rec.updatedAt
      );
    return rec;
  }

  async listConnectTransfersAndPayouts(
    vendorOrgId?: string
  ): Promise<ConnectTransferPayoutRecord[]> {
    const sql = vendorOrgId
      ? `SELECT * FROM connect_transfers_and_payouts WHERE vendor_org_id = ? ORDER BY created_at DESC`
      : `SELECT * FROM connect_transfers_and_payouts ORDER BY created_at DESC`;
    const rows = (
      vendorOrgId ? this.db.prepare(sql).all(vendorOrgId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      settlementId: String(r.settlement_id),
      vendorOrgId: String(r.vendor_org_id),
      stripeConnectAccountId: r.stripe_connect_account_id
        ? String(r.stripe_connect_account_id)
        : null,
      stripeTransferId: r.stripe_transfer_id ? String(r.stripe_transfer_id) : null,
      stripePayoutId: r.stripe_payout_id ? String(r.stripe_payout_id) : null,
      grossAmountMinor: Number(r.gross_amount_minor),
      platformFeeMinor: Number(r.platform_fee_minor),
      netAmountMinor: Number(r.net_amount_minor),
      currency: String(r.currency),
      status: r.status as ConnectTransferPayoutRecord["status"],
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  // ---------------- Outbox, Notification Prefs, Background Jobs & System Config ----------------
  async getNotificationPreferences(
    userId: string
  ): Promise<NotificationPreferenceRecord> {
    const r = this.db
      .prepare(`SELECT * FROM notification_preferences WHERE user_id = ?`)
      .get(userId) as Record<string, unknown> | undefined;
    if (!r) {
      return {
        userId,
        emailEnabled: true,
        inAppEnabled: true,
        marketingEnabled: false,
        updatedAt: nowIso(),
      };
    }
    return {
      userId: String(r.user_id),
      emailEnabled: Boolean(r.email_enabled),
      inAppEnabled: Boolean(r.in_app_enabled),
      marketingEnabled: Boolean(r.marketing_enabled),
      updatedAt: String(r.updated_at),
    };
  }

  async updateNotificationPreferences(
    input: NotificationPreferenceRecord
  ): Promise<NotificationPreferenceRecord> {
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           email_enabled = excluded.email_enabled,
           in_app_enabled = excluded.in_app_enabled,
           marketing_enabled = excluded.marketing_enabled,
           updated_at = excluded.updated_at`
      )
      .run(
        input.userId,
        input.emailEnabled ? 1 : 0,
        input.inAppEnabled ? 1 : 0,
        input.marketingEnabled ? 1 : 0,
        ts
      );
    return { ...input, updatedAt: ts };
  }

  async enqueueEmailOutbox(input: {
    userId: string | null;
    recipientEmail: string;
    templateKey: string;
    subject: string;
    bodyText: string;
    dedupeKey: string;
  }): Promise<EmailOutboxRecord | null> {
    const id = newId("eml");
    const ts = nowIso();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO email_outbox (
          id, user_id, recipient_email, template_key, subject, body_text, dedupe_key, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
      )
      .run(
        id,
        input.userId,
        input.recipientEmail,
        input.templateKey,
        input.subject,
        input.bodyText,
        input.dedupeKey,
        ts
      );
    if (res.changes === 0) return null;
    return {
      id,
      userId: input.userId,
      recipientEmail: input.recipientEmail,
      templateKey: input.templateKey,
      subject: input.subject,
      bodyText: input.bodyText,
      dedupeKey: input.dedupeKey,
      status: "PENDING",
      provider: null,
      providerMessageId: null,
      attempts: 0,
      lastError: null,
      createdAt: ts,
      sentAt: null,
    };
  }

  async updateEmailOutboxStatus(input: {
    id: string;
    status: EmailOutboxRecord["status"];
    provider: string | null;
    providerMessageId: string | null;
    error: string | null;
  }): Promise<void> {
    this.db
      .prepare(
        `UPDATE email_outbox SET
          status = ?,
          provider = ?,
          provider_message_id = ?,
          attempts = attempts + 1,
          last_error = ?,
          sent_at = CASE WHEN ? = 'SENT' THEN ? ELSE sent_at END
         WHERE id = ?`
      )
      .run(
        input.status,
        input.provider,
        input.providerMessageId,
        input.error,
        input.status,
        nowIso(),
        input.id
      );
  }

  async listEmailOutbox(userId?: string, limit = 50): Promise<EmailOutboxRecord[]> {
    const sql = userId
      ? `SELECT * FROM email_outbox WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
      : `SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT ?`;
    const rows = (
      userId ? this.db.prepare(sql).all(userId, limit) : this.db.prepare(sql).all(limit)
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      userId: r.user_id ? String(r.user_id) : null,
      recipientEmail: String(r.recipient_email),
      templateKey: String(r.template_key),
      subject: String(r.subject),
      bodyText: String(r.body_text),
      dedupeKey: String(r.dedupe_key),
      status: r.status as EmailOutboxRecord["status"],
      provider: r.provider ? String(r.provider) : null,
      providerMessageId: r.provider_message_id ? String(r.provider_message_id) : null,
      attempts: Number(r.attempts),
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: String(r.created_at),
      sentAt: r.sent_at ? String(r.sent_at) : null,
    }));
  }

  async createBackgroundJob(input: {
    jobType: string;
    contractId: string | null;
    payload: Record<string, unknown>;
  }): Promise<BackgroundJobRecord> {
    const ts = nowIso();
    const job: BackgroundJobRecord = {
      id: newId("job"),
      jobType: input.jobType,
      contractId: input.contractId,
      payload: input.payload,
      status: "QUEUED",
      progressPct: 0,
      attempts: 0,
      result: null,
      errorMessage: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO background_jobs (id, job_type, contract_id, payload_json, status, progress_pct, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'QUEUED', 0, 0, ?, ?)`
      )
      .run(job.id, job.jobType, job.contractId, JSON.stringify(job.payload), ts, ts);
    return job;
  }

  async updateBackgroundJob(input: {
    id: string;
    status: BackgroundJobRecord["status"];
    progressPct: number;
    result?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }): Promise<BackgroundJobRecord> {
    this.db
      .prepare(
        `UPDATE background_jobs SET
          status = ?,
          progress_pct = ?,
          attempts = CASE WHEN ? = 'RUNNING' THEN attempts + 1 ELSE attempts END,
          result_json = COALESCE(?, result_json),
          error_message = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .run(
        input.status,
        input.progressPct,
        input.status,
        input.result ? JSON.stringify(input.result) : null,
        input.errorMessage ?? null,
        nowIso(),
        input.id
      );
    const r = this.db
      .prepare(`SELECT * FROM background_jobs WHERE id = ?`)
      .get(input.id) as Record<string, unknown>;
    return {
      id: String(r.id),
      jobType: String(r.job_type),
      contractId: r.contract_id ? String(r.contract_id) : null,
      payload: JSON.parse(String(r.payload_json || "{}")),
      status: r.status as BackgroundJobRecord["status"],
      progressPct: Number(r.progress_pct),
      attempts: Number(r.attempts),
      result: r.result_json ? JSON.parse(String(r.result_json)) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listBackgroundJobs(contractId?: string): Promise<BackgroundJobRecord[]> {
    const sql = contractId
      ? `SELECT * FROM background_jobs WHERE contract_id = ? ORDER BY created_at DESC LIMIT 30`
      : `SELECT * FROM background_jobs ORDER BY created_at DESC LIMIT 50`;
    const rows = (
      contractId ? this.db.prepare(sql).all(contractId) : this.db.prepare(sql).all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      jobType: String(r.job_type),
      contractId: r.contract_id ? String(r.contract_id) : null,
      payload: JSON.parse(String(r.payload_json || "{}")),
      status: r.status as BackgroundJobRecord["status"],
      progressPct: Number(r.progress_pct),
      attempts: Number(r.attempts),
      result: r.result_json ? JSON.parse(String(r.result_json)) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  async listSystemConfig(): Promise<
    Array<{ key: string; value: unknown; updatedBy: string | null; updatedAt: string }>
  > {
    const rows = this.db
      .prepare(`SELECT * FROM system_config ORDER BY key ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      key: String(r.key),
      value: JSON.parse(String(r.value_json)),
      updatedBy: r.updated_by ? String(r.updated_by) : null,
      updatedAt: String(r.updated_at),
    }));
  }

  async getSystemConfigValue<T>(key: string): Promise<T | null> {
    const r = this.db
      .prepare(`SELECT value_json FROM system_config WHERE key = ?`)
      .get(key) as { value_json: string } | undefined;
    if (!r) return null;
    try {
      return JSON.parse(r.value_json) as T;
    } catch {
      return null;
    }
  }

  async upsertSystemConfig(key: string, value: unknown, updatedBy: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO system_config (key, value_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), updatedBy, nowIso());
  }

  async createPlatformAlert(input: {
    recipientUserId: string;
    recipientRole: Role;
    eventType: string;
    title: string;
    message: string;
    destinationPath: string;
    dedupeKey: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_alerts
         (id, recipient_user_id, recipient_role, event_type, title, message, destination_path, dedupe_key, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        newId("alt"),
        input.recipientUserId,
        input.recipientRole,
        input.eventType,
        input.title,
        input.message,
        input.destinationPath,
        input.dedupeKey,
        nowIso()
      );
  }

  async listPlatformAlertsForUser(userId: string): Promise<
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
  > {
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_alerts WHERE recipient_user_id = ? ORDER BY created_at DESC LIMIT 50`
      )
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      contractId: null,
      recipientUserId: String(r.recipient_user_id),
      recipientRole: r.recipient_role as Role,
      eventType: String(r.event_type),
      title: String(r.title),
      message: String(r.message),
      destinationPath: String(r.destination_path),
      isRead: Boolean(r.is_read),
      createdAt: String(r.created_at),
    }));
  }

  async markPlatformAlertsRead(userId: string, alertIds?: string[]): Promise<number> {
    return runImmediateTransaction(this.db, (conn) => {
      if (!alertIds || alertIds.length === 0) {
        const res = conn
          .prepare(`UPDATE platform_alerts SET is_read = 1 WHERE recipient_user_id = ?`)
          .run(userId);
        return res.changes;
      }
      const placeholders = alertIds.map(() => "?").join(",");
      const res = conn
        .prepare(
          `UPDATE platform_alerts SET is_read = 1 WHERE recipient_user_id = ? AND id IN (${placeholders})`
        )
        .run(userId, ...alertIds);
      return res.changes;
    });
  }
}

export async function getDefaultV2Store(): Promise<V2EcosystemStore> {
  const { getRuntimeStores } = await import("@/lib/db/runtime-store");
  const { v2 } = await getRuntimeStores();
  return v2;
}
