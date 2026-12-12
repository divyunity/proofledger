import type { Pool } from "pg";
import { newId } from "@/lib/crypto/hash";
import { withPostgresTx } from "@/lib/db/postgres-client";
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

export class PostgresV2Store implements V2EcosystemStore {
  constructor(private readonly pool: Pool) {}

  async seedV2Defaults(): Promise<void> {
    const ts = nowIso();
    await withPostgresTx(this.pool, async (client) => {
      const orgRes = await client.query<{ id: string; name: string; kind: string }>(
        `SELECT id, name, kind FROM organisations`
      );
      for (const o of orgRes.rows) {
        const slug = o.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        const caps =
          o.kind === "VENDOR"
            ? JSON.stringify(["DATA_ANNOTATION", "TEXT_CLASSIFICATION", "QA_REVIEW"])
            : "[]";
        await client.query(
          `UPDATE organisations SET
            slug = COALESCE(slug, $1),
            service_capabilities_json = CASE WHEN service_capabilities_json = '[]'::jsonb THEN $2::jsonb ELSE service_capabilities_json END
           WHERE id = $3`,
          [slug, caps, o.id]
        );
      }

      const usersRes = await client.query<{
        id: string;
        organisation_id: string;
        role: string;
      }>(`SELECT id, organisation_id, role FROM users`);
      for (const u of usersRes.rows) {
        await client.query(
          `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
           VALUES ($1, $2, $3, $4, TRUE, $5) ON CONFLICT (organisation_id, user_id) DO NOTHING`,
          [`mbr_${u.id}`, u.organisation_id, u.id, u.role, ts]
        );
        await client.query(
          `UPDATE users SET email_verified_at = COALESCE(email_verified_at, $1) WHERE id = $2`,
          [ts, u.id]
        );
        await client.query(
          `INSERT INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
           VALUES ($1, TRUE, TRUE, FALSE, $2) ON CONFLICT (user_id) DO NOTHING`,
          [u.id, ts]
        );
      }

      await client.query(
        `INSERT INTO system_config (key, value_json, updated_by, updated_at)
         VALUES ($1, $2::jsonb, 'system', $3) ON CONFLICT (key) DO NOTHING`,
        [
          "platform_defaults",
          JSON.stringify({
            usdMinimumSettlementMinor: 50,
            defaultPlatformFeeBps: 250,
            maxUploadBytes: 5 * 1024 * 1024,
            allowDemoModeEnv: process.env.ALLOW_DEMO_MODE !== "false",
          }),
          ts,
        ]
      );
    });
  }

  async listOrganisations(kind?: string): Promise<OrganisationProfile[]> {
    const res = kind
      ? await this.pool.query(
          `SELECT * FROM organisations WHERE kind = $1 ORDER BY created_at DESC`,
          [kind]
        )
      : await this.pool.query(`SELECT * FROM organisations ORDER BY created_at DESC`);
    return res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      slug: r.slug ? String(r.slug) : String(r.id),
      kind: r.kind as OrganisationProfile["kind"],
      description: String(r.description ?? ""),
      serviceCapabilities: parseJsonVal<string[]>(r.service_capabilities_json, []),
      stripeCustomerId: r.stripe_customer_id ? String(r.stripe_customer_id) : null,
      stripeConnectAccountId: r.stripe_connect_account_id
        ? String(r.stripe_connect_account_id)
        : null,
      connectStatus: (r.connect_status || "NOT_STARTED") as ConnectStatus,
      isDemoWorkspace: Boolean(r.is_demo_workspace),
      isSuspended: Boolean(r.is_suspended),
      createdAt: toIso(r.created_at),
    }));
  }

  async getOrganisationProfile(orgId: string): Promise<OrganisationProfile | null> {
    const res = await this.pool.query(`SELECT * FROM organisations WHERE id = $1`, [
      orgId,
    ]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      slug: r.slug ? String(r.slug) : String(r.id),
      kind: r.kind as OrganisationProfile["kind"],
      description: String(r.description ?? ""),
      serviceCapabilities: parseJsonVal<string[]>(r.service_capabilities_json, []),
      stripeCustomerId: r.stripe_customer_id ? String(r.stripe_customer_id) : null,
      stripeConnectAccountId: r.stripe_connect_account_id
        ? String(r.stripe_connect_account_id)
        : null,
      connectStatus: (r.connect_status || "NOT_STARTED") as ConnectStatus,
      isDemoWorkspace: Boolean(r.is_demo_workspace),
      isSuspended: Boolean(r.is_suspended),
      createdAt: toIso(r.created_at),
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
    await withPostgresTx(this.pool, async (client) => {
      await client.query(
        `UPDATE organisations SET
          name = COALESCE($1, name),
          description = COALESCE($2, description),
          service_capabilities_json = COALESCE($3::jsonb, service_capabilities_json),
          stripe_customer_id = COALESCE($4, stripe_customer_id),
          stripe_connect_account_id = COALESCE($5, stripe_connect_account_id),
          connect_status = COALESCE($6, connect_status),
          is_suspended = COALESCE($7, is_suspended)
         WHERE id = $8`,
        [
          input.name ?? null,
          input.description ?? null,
          input.serviceCapabilities ? JSON.stringify(input.serviceCapabilities) : null,
          input.stripeCustomerId ?? null,
          input.stripeConnectAccountId ?? null,
          input.connectStatus ?? null,
          input.isSuspended ?? null,
          input.organisationId,
        ]
      );
    });
    return (await this.getOrganisationProfile(input.organisationId))!;
  }

  async getUserAuthRowByEmail(email: string): Promise<{
    user: AuthUserProfile;
    passwordHash: string | null;
  } | null> {
    const res = await this.pool.query(
      `SELECT * FROM users WHERE LOWER(email) = LOWER($1)`,
      [email.trim()]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      user: {
        id: String(r.id),
        organisationId: String(r.organisation_id),
        role: r.role as Role,
        email: String(r.email),
        displayName: String(r.display_name),
        status: (r.status || "ACTIVE") as AuthUserProfile["status"],
        emailVerifiedAt: toIsoOrNull(r.email_verified_at),
        createdAt: toIso(r.created_at),
      },
      passwordHash: r.password_hash ? String(r.password_hash) : null,
    };
  }

  async getUserAuthProfile(userId: string): Promise<AuthUserProfile | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE id = $1`, [userId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      organisationId: String(r.organisation_id),
      role: r.role as Role,
      email: String(r.email),
      displayName: String(r.display_name),
      status: (r.status || "ACTIVE") as AuthUserProfile["status"],
      emailVerifiedAt: toIsoOrNull(r.email_verified_at),
      createdAt: toIso(r.created_at),
    };
  }

  async listAllUsersForAdmin(): Promise<AuthUserProfile[]> {
    const res = await this.pool.query(`SELECT * FROM users ORDER BY created_at DESC`);
    return res.rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      role: r.role as Role,
      email: String(r.email),
      displayName: String(r.display_name),
      status: (r.status || "ACTIVE") as AuthUserProfile["status"],
      emailVerifiedAt: toIsoOrNull(r.email_verified_at),
      createdAt: toIso(r.created_at),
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
    await withPostgresTx(this.pool, async (client) => {
      if (input.createNewOrg) {
        const slug = input.organisationName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");
        await client.query(
          `INSERT INTO organisations (
            id, name, slug, kind, description, service_capabilities_json, is_demo_workspace, created_at
          ) VALUES ($1, $2, $3, $4, '', $5::jsonb, FALSE, $6)`,
          [
            input.organisationId,
            input.organisationName,
            `${slug}-${input.organisationId.slice(-4)}`,
            input.organisationKind,
            JSON.stringify(input.serviceCapabilities),
            ts,
          ]
        );
      }

      await client.query(
        `INSERT INTO users (
          id, organisation_id, role, email, display_name, password_hash, status, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7)`,
        [
          input.userId,
          input.organisationId,
          input.role,
          input.email.trim().toLowerCase(),
          input.displayName,
          input.passwordHash,
          ts,
        ]
      );

      await client.query(
        `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
         VALUES ($1, $2, $3, $4, TRUE, $5)`,
        [newId("om"), input.organisationId, input.userId, input.role, ts]
      );

      await client.query(
        `INSERT INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
         VALUES ($1, TRUE, TRUE, FALSE, $2) ON CONFLICT (user_id) DO NOTHING`,
        [input.userId, ts]
      );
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
    await this.pool.query(
      `INSERT INTO user_sessions (
        id, user_id, active_organisation_id, token_hash, user_agent, ip_address, expires_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.userId,
        input.activeOrganisationId,
        input.tokenHash,
        input.userAgent,
        input.ipAddress,
        input.expiresAt,
        nowIso(),
      ]
    );
    return id;
  }

  async resolveActiveSessionByTokenHash(tokenHash: string): Promise<{
    sessionId: string;
    user: AuthUserProfile;
    activeOrganisation: OrganisationProfile;
    memberRole: Role;
  } | null> {
    const sesRes = await this.pool.query(
      `SELECT * FROM user_sessions WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
    const s = sesRes.rows[0];
    if (!s) return null;
    if (Date.parse(toIso(s.expires_at)) < Date.now()) return null;

    const user = await this.getUserAuthProfile(String(s.user_id));
    if (!user || user.status !== "ACTIVE") return null;

    const org = await this.getOrganisationProfile(String(s.active_organisation_id));
    if (!org || org.isSuspended) return null;

    const mbrRes = await this.pool.query<{ role: Role; is_active: boolean }>(
      `SELECT role, is_active FROM organisation_members WHERE organisation_id = $1 AND user_id = $2`,
      [org.id, user.id]
    );
    const mbr = mbrRes.rows[0];
    if (!mbr || !mbr.is_active) return null;

    return {
      sessionId: String(s.id),
      user,
      activeOrganisation: org,
      memberRole: mbr.role,
    };
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.pool.query(
      `UPDATE user_sessions SET revoked_at = $1 WHERE token_hash = $2`,
      [nowIso(), tokenHash]
    );
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
      [nowIso(), userId]
    );
  }

  async switchSessionOrganisation(sessionId: string, organisationId: string): Promise<void> {
    await this.pool.query(
      `UPDATE user_sessions SET active_organisation_id = $1 WHERE id = $2`,
      [organisationId, sessionId]
    );
  }

  async createAuthToken(input: {
    userId: string;
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET";
    tokenHash: string;
    expiresAt: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [newId("tok"), input.userId, input.purpose, input.tokenHash, input.expiresAt, nowIso()]
    );
  }

  async consumeAuthToken(
    tokenHash: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<string | null> {
    return withPostgresTx(this.pool, async (client) => {
      const res = await client.query<{
        id: string;
        user_id: string;
        expires_at: unknown;
        used_at: unknown;
      }>(
        `SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = $1 AND purpose = $2 FOR UPDATE`,
        [tokenHash, purpose]
      );
      const row = res.rows[0];
      if (!row || row.used_at || Date.parse(toIso(row.expires_at)) < Date.now()) {
        return null;
      }
      await client.query(`UPDATE auth_tokens SET used_at = $1 WHERE id = $2`, [
        nowIso(),
        row.id,
      ]);
      return String(row.user_id);
    });
  }

  async invalidateUnusedAuthTokens(
    userId: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET"
  ): Promise<void> {
    await this.pool.query(
      `UPDATE auth_tokens SET used_at = $1 WHERE user_id = $2 AND purpose = $3 AND used_at IS NULL`,
      [nowIso(), userId, purpose]
    );
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.pool.query(`UPDATE users SET email_verified_at = $1 WHERE id = $2`, [
      nowIso(),
      userId,
    ]);
  }

  async updateUserPassword(userId: string, passwordHash: string): Promise<void> {
    await withPostgresTx(this.pool, async (client) => {
      await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
        passwordHash,
        userId,
      ]);
      await client.query(
        `UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
        [nowIso(), userId]
      );
    });
  }

  async updateUserProfile(userId: string, displayName: string): Promise<AuthUserProfile> {
    await this.pool.query(`UPDATE users SET display_name = $1 WHERE id = $2`, [
      displayName,
      userId,
    ]);
    return (await this.getUserAuthProfile(userId))!;
  }

  async setUserStatus(userId: string, status: AuthUserProfile["status"]): Promise<void> {
    await withPostgresTx(this.pool, async (client) => {
      await client.query(
        `UPDATE users SET status = $1, deleted_at = CASE WHEN $1 = 'DELETED' THEN $2 ELSE deleted_at END WHERE id = $3`,
        [status, nowIso(), userId]
      );
      if (status !== "ACTIVE") {
        await client.query(
          `UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
          [nowIso(), userId]
        );
      }
    });
  }

  async listUserMemberships(userId: string): Promise<OrganisationMembership[]> {
    const res = await this.pool.query(
      `SELECT om.*, o.name AS org_name, o.kind AS org_kind
       FROM organisation_members om
       JOIN organisations o ON o.id = om.organisation_id
       WHERE om.user_id = $1 AND om.is_active = TRUE`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      organisationName: String(r.org_name),
      organisationKind: String(r.org_kind),
      userId: String(r.user_id),
      role: r.role as Role,
      isActive: Boolean(r.is_active),
      createdAt: toIso(r.created_at),
    }));
  }

  async listOrgMembers(
    organisationId: string
  ): Promise<
    Array<OrganisationMembership & { email: string; displayName: string; userStatus: string }>
  > {
    const res = await this.pool.query(
      `SELECT om.*, o.name AS org_name, o.kind AS org_kind, u.email, u.display_name, u.status AS user_status
       FROM organisation_members om
       JOIN organisations o ON o.id = om.organisation_id
       JOIN users u ON u.id = om.user_id
       WHERE om.organisation_id = $1`,
      [organisationId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      organisationName: String(r.org_name),
      organisationKind: String(r.org_kind),
      userId: String(r.user_id),
      role: r.role as Role,
      isActive: Boolean(r.is_active),
      createdAt: toIso(r.created_at),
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
    await this.pool.query(
      `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
       VALUES ($1, $2, $3, $4, TRUE, $5)
       ON CONFLICT (organisation_id, user_id) DO UPDATE SET role = EXCLUDED.role, is_active = TRUE`,
      [newId("om"), input.organisationId, input.userId, input.role, nowIso()]
    );
  }

  async updateOrgMemberRoleAndStatus(input: {
    organisationId: string;
    userId: string;
    role: Role;
    isActive: boolean;
  }): Promise<void> {
    await withPostgresTx(this.pool, async (client) => {
      await client.query(
        `UPDATE organisation_members SET role = $1, is_active = $2 WHERE organisation_id = $3 AND user_id = $4`,
        [input.role, input.isActive, input.organisationId, input.userId]
      );
      await client.query(
        `UPDATE users SET role = $1 WHERE id = $2 AND organisation_id = $3`,
        [input.role, input.userId, input.organisationId]
      );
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
    const email = input.email.trim().toLowerCase();
    await this.pool.query(
      `INSERT INTO organisation_invitations (
        id, organisation_id, email, role, invited_by, token_hash, status, expires_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8)`,
      [id, input.organisationId, email, input.role, input.invitedBy, input.tokenHash, input.expiresAt, ts]
    );
    return {
      id,
      organisationId: input.organisationId,
      email,
      role: input.role,
      invitedBy: input.invitedBy,
      status: "PENDING",
      expiresAt: input.expiresAt,
      createdAt: ts,
    };
  }

  async listOrgInvitations(organisationId: string): Promise<OrganisationInvitation[]> {
    const res = await this.pool.query(
      `SELECT * FROM organisation_invitations WHERE organisation_id = $1 ORDER BY created_at DESC`,
      [organisationId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      organisationId: String(r.organisation_id),
      email: String(r.email),
      role: r.role as Role,
      invitedBy: String(r.invited_by),
      status: r.status as OrganisationInvitation["status"],
      expiresAt: toIso(r.expires_at),
      createdAt: toIso(r.created_at),
    }));
  }

  async acceptOrgInvitation(
    tokenHash: string,
    userId: string,
    userEmail: string
  ): Promise<OrganisationInvitation | null> {
    return withPostgresTx(this.pool, async (client) => {
      const res = await client.query(
        `SELECT * FROM organisation_invitations WHERE token_hash = $1 AND status = 'PENDING' FOR UPDATE`,
        [tokenHash]
      );
      const r = res.rows[0];
      if (!r || Date.parse(toIso(r.expires_at)) < Date.now()) return null;
      if (String(r.email).toLowerCase() !== userEmail.trim().toLowerCase()) return null;

      await client.query(
        `UPDATE organisation_invitations SET status = 'ACCEPTED' WHERE id = $1`,
        [String(r.id)]
      );
      await client.query(
        `INSERT INTO organisation_members (id, organisation_id, user_id, role, is_active, created_at)
         VALUES ($1, $2, $3, $4, TRUE, $5)
         ON CONFLICT (organisation_id, user_id) DO UPDATE SET role = EXCLUDED.role, is_active = TRUE`,
        [newId("om"), String(r.organisation_id), userId, String(r.role), nowIso()]
      );

      return {
        id: String(r.id),
        organisationId: String(r.organisation_id),
        email: String(r.email),
        role: r.role as Role,
        invitedBy: String(r.invited_by),
        status: "ACCEPTED",
        expiresAt: toIso(r.expires_at),
        createdAt: toIso(r.created_at),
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
    await this.pool.query(
      `INSERT INTO security_events (id, user_id, organisation_id, event_type, severity, details_json, ip_address, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [
        ev.id,
        ev.userId,
        ev.organisationId,
        ev.eventType,
        ev.severity,
        JSON.stringify(ev.details),
        ev.ipAddress,
        ev.createdAt,
      ]
    );
    return ev;
  }

  async listSecurityEvents(limit = 50): Promise<SecurityEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM security_events ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: r.user_id ? String(r.user_id) : null,
      organisationId: r.organisation_id ? String(r.organisation_id) : null,
      eventType: String(r.event_type),
      severity: r.severity as SecurityEventRecord["severity"],
      details: parseJsonVal<Record<string, unknown>>(r.details_json, {}),
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      createdAt: toIso(r.created_at),
    }));
  }

  async upsertContractV2Metadata(meta: ContractV2Metadata): Promise<ContractV2Metadata> {
    await this.pool.query(
      `INSERT INTO contract_v2_metadata (
        contract_id, pricing_model, billing_cadence, negotiation_status, adapter_type,
        platform_fee_bps, buyer_accepted_at, vendor_accepted_at,
        stripe_customer_id, stripe_product_id, stripe_price_id, stripe_meter_id,
        stripe_meter_event_name, stripe_subscription_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (contract_id) DO UPDATE SET
        pricing_model = EXCLUDED.pricing_model,
        billing_cadence = EXCLUDED.billing_cadence,
        negotiation_status = EXCLUDED.negotiation_status,
        adapter_type = EXCLUDED.adapter_type,
        platform_fee_bps = EXCLUDED.platform_fee_bps,
        buyer_accepted_at = EXCLUDED.buyer_accepted_at,
        vendor_accepted_at = EXCLUDED.vendor_accepted_at,
        stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, contract_v2_metadata.stripe_customer_id),
        stripe_product_id = COALESCE(EXCLUDED.stripe_product_id, contract_v2_metadata.stripe_product_id),
        stripe_price_id = COALESCE(EXCLUDED.stripe_price_id, contract_v2_metadata.stripe_price_id),
        stripe_meter_id = COALESCE(EXCLUDED.stripe_meter_id, contract_v2_metadata.stripe_meter_id),
        stripe_meter_event_name = COALESCE(EXCLUDED.stripe_meter_event_name, contract_v2_metadata.stripe_meter_event_name),
        stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, contract_v2_metadata.stripe_subscription_id)`,
      [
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
        meta.stripeSubscriptionId,
      ]
    );
    return (await this.getContractV2Metadata(meta.contractId))!;
  }

  async getContractV2Metadata(contractId: string): Promise<ContractV2Metadata | null> {
    const res = await this.pool.query(
      `SELECT * FROM contract_v2_metadata WHERE contract_id = $1`,
      [contractId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      contractId: String(r.contract_id),
      pricingModel: r.pricing_model as ContractV2Metadata["pricingModel"],
      billingCadence: r.billing_cadence as ContractV2Metadata["billingCadence"],
      negotiationStatus: r.negotiation_status as ContractV2Metadata["negotiationStatus"],
      adapterType: r.adapter_type as ContractV2Metadata["adapterType"],
      platformFeeBps: Number(r.platform_fee_bps),
      buyerAcceptedAt: toIsoOrNull(r.buyer_accepted_at),
      vendorAcceptedAt: toIsoOrNull(r.vendor_accepted_at),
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
    await this.pool.query(
      `INSERT INTO contract_negotiation_events (id, contract_id, actor_id, actor_role, action, proposed_terms_json, message, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [
        ev.id,
        ev.contractId,
        ev.actorId,
        ev.actorRole,
        ev.action,
        JSON.stringify(ev.proposedTerms),
        ev.message,
        ev.createdAt,
      ]
    );
    return ev;
  }

  async listNegotiationEvents(contractId: string): Promise<ContractNegotiationEvent[]> {
    const res = await this.pool.query(
      `SELECT * FROM contract_negotiation_events WHERE contract_id = $1 ORDER BY created_at ASC`,
      [contractId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      actorId: String(r.actor_id),
      actorRole: r.actor_role as ActorType,
      action: r.action as ContractNegotiationEvent["action"],
      proposedTerms: parseJsonVal<Record<string, unknown>>(r.proposed_terms_json, {}),
      message: String(r.message),
      createdAt: toIso(r.created_at),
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
    return withPostgresTx(this.pool, async (client) => {
      await client.query(`SELECT id FROM contracts WHERE id = $1 FOR UPDATE`, [
        input.contractId,
      ]);
      const seqRes = await client.query<{ max_seq: number }>(
        `SELECT COALESCE(MAX(sequence_no), 0)::int AS max_seq FROM contract_milestones WHERE contract_id = $1`,
        [input.contractId]
      );
      const sequenceNo = input.sequenceNo ?? Number(seqRes.rows[0]?.max_seq ?? 0) + 1;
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
      await client.query(
        `INSERT INTO contract_milestones (id, contract_id, sequence_no, title, target_quantity, amount_minor, status, due_date, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          m.id,
          m.contractId,
          m.sequenceNo,
          m.title,
          m.targetQuantity,
          m.amountMinor,
          m.status,
          m.dueDate,
          m.createdAt,
        ]
      );
      return m;
    });
  }

  async listMilestones(contractId: string): Promise<ContractMilestone[]> {
    const res = await this.pool.query(
      `SELECT * FROM contract_milestones WHERE contract_id = $1 ORDER BY sequence_no ASC`,
      [contractId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      sequenceNo: Number(r.sequence_no),
      title: String(r.title),
      targetQuantity: Number(r.target_quantity),
      amountMinor: Number(r.amount_minor),
      status: r.status as ContractMilestone["status"],
      dueDate: toIsoOrNull(r.due_date),
      createdAt: toIso(r.created_at),
    }));
  }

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
    await this.pool.query(
      `INSERT INTO disputes (
        id, contract_id, verification_receipt_id, deliverable_id, opened_by, opened_role,
        reason_code, description, evidence_json, status, assigned_reviewer_id,
        buyer_response, resolution_summary, resolved_by, resolved_at, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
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
        d.updatedAt,
      ]
    );
    return d;
  }

  async listDisputes(filter?: {
    contractId?: string;
    reviewerId?: string;
  }): Promise<DisputeRecord[]> {
    let res;
    if (filter?.contractId) {
      res = await this.pool.query(
        `SELECT * FROM disputes WHERE contract_id = $1 ORDER BY updated_at DESC`,
        [filter.contractId]
      );
    } else if (filter?.reviewerId) {
      res = await this.pool.query(
        `SELECT * FROM disputes WHERE assigned_reviewer_id = $1 ORDER BY updated_at DESC`,
        [filter.reviewerId]
      );
    } else {
      res = await this.pool.query(`SELECT * FROM disputes ORDER BY updated_at DESC`);
    }
    return res.rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      verificationReceiptId: String(r.verification_receipt_id),
      deliverableId: String(r.deliverable_id),
      openedBy: String(r.opened_by),
      openedRole: r.opened_role as Role,
      reasonCode: String(r.reason_code),
      description: String(r.description),
      evidence: parseJsonVal<Record<string, unknown>>(r.evidence_json, {}),
      status: r.status as DisputeStatus,
      assignedReviewerId: r.assigned_reviewer_id ? String(r.assigned_reviewer_id) : null,
      buyerResponse: r.buyer_response ? String(r.buyer_response) : null,
      resolutionSummary: r.resolution_summary ? String(r.resolution_summary) : null,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
      resolvedAt: toIsoOrNull(r.resolved_at),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));
  }

  async getDisputeById(disputeId: string): Promise<DisputeRecord | null> {
    const res = await this.pool.query(`SELECT * FROM disputes WHERE id = $1`, [disputeId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      contractId: String(r.contract_id),
      verificationReceiptId: String(r.verification_receipt_id),
      deliverableId: String(r.deliverable_id),
      openedBy: String(r.opened_by),
      openedRole: r.opened_role as Role,
      reasonCode: String(r.reason_code),
      description: String(r.description),
      evidence: parseJsonVal<Record<string, unknown>>(r.evidence_json, {}),
      status: r.status as DisputeStatus,
      assignedReviewerId: r.assigned_reviewer_id ? String(r.assigned_reviewer_id) : null,
      buyerResponse: r.buyer_response ? String(r.buyer_response) : null,
      resolutionSummary: r.resolution_summary ? String(r.resolution_summary) : null,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
      resolvedAt: toIsoOrNull(r.resolved_at),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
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
    await this.pool.query(
      `UPDATE disputes SET
        status = $1,
        buyer_response = COALESCE($2, buyer_response),
        assigned_reviewer_id = COALESCE($3, assigned_reviewer_id),
        resolution_summary = COALESCE($4, resolution_summary),
        resolved_by = COALESCE($5, resolved_by),
        resolved_at = COALESCE($6, resolved_at),
        updated_at = $7
       WHERE id = $8`,
      [
        input.status,
        input.buyerResponse ?? null,
        input.assignedReviewerId ?? null,
        input.resolutionSummary ?? null,
        input.resolvedBy ?? null,
        input.resolvedAt ?? null,
        nowIso(),
        input.disputeId,
      ]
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
    await this.pool.query(
      `INSERT INTO dispute_messages (id, dispute_id, author_id, author_role, body, attachments_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        m.id,
        m.disputeId,
        m.authorId,
        m.authorRole,
        m.body,
        JSON.stringify(m.attachments),
        m.createdAt,
      ]
    );
    return m;
  }

  async listDisputeMessages(disputeId: string): Promise<DisputeMessageRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM dispute_messages WHERE dispute_id = $1 ORDER BY created_at ASC`,
      [disputeId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      disputeId: String(r.dispute_id),
      authorId: String(r.author_id),
      authorRole: r.author_role as ActorType,
      body: String(r.body),
      attachments: parseJsonVal<string[]>(r.attachments_json, []),
      createdAt: toIso(r.created_at),
    }));
  }

  async recordBillingUsageReport(
    input: Omit<BillingUsageReportRecord, "id" | "createdAt">
  ): Promise<BillingUsageReportRecord> {
    const rec: BillingUsageReportRecord = {
      ...input,
      id: newId("usg"),
      createdAt: nowIso(),
    };
    await this.pool.query(
      `INSERT INTO billing_usage_reports (
        id, contract_id, settlement_id, verification_receipt_id, billable_identity,
        stripe_meter_event_id, quantity, unit_price_minor, status, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        rec.id,
        rec.contractId,
        rec.settlementId,
        rec.verificationReceiptId,
        rec.billableIdentity,
        rec.stripeMeterEventId,
        rec.quantity,
        rec.unitPriceMinor,
        rec.status,
        rec.createdAt,
      ]
    );
    return rec;
  }

  async listBillingUsageReports(contractId?: string): Promise<BillingUsageReportRecord[]> {
    const res = contractId
      ? await this.pool.query(
          `SELECT * FROM billing_usage_reports WHERE contract_id = $1 ORDER BY created_at DESC`,
          [contractId]
        )
      : await this.pool.query(
          `SELECT * FROM billing_usage_reports ORDER BY created_at DESC`
        );
    return res.rows.map((r) => ({
      id: String(r.id),
      contractId: String(r.contract_id),
      settlementId: r.settlement_id ? String(r.settlement_id) : null,
      verificationReceiptId: String(r.verification_receipt_id),
      billableIdentity: String(r.billable_identity),
      stripeMeterEventId: String(r.stripe_meter_event_id),
      quantity: Number(r.quantity),
      unitPriceMinor: Number(r.unit_price_minor),
      status: r.status as BillingUsageReportRecord["status"],
      createdAt: toIso(r.created_at),
    }));
  }

  async markBillingUsageReportsInvoiced(reportIds: string[]): Promise<void> {
    if (reportIds.length === 0) return;
    await this.pool.query(
      `UPDATE billing_usage_reports SET status = 'INVOICED' WHERE id = ANY($1::text[])`,
      [reportIds]
    );
  }

  async upsertStripeInvoice(
    input: Omit<StripeInvoiceRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StripeInvoiceRecord> {
    const ts = nowIso();
    const id = newId("inv");
    await this.pool.query(
      `INSERT INTO stripe_invoices (
        id, contract_id, settlement_id, stripe_invoice_id, stripe_customer_id,
        amount_due_minor, amount_paid_minor, currency, status, hosted_invoice_url,
        invoice_pdf_url, period_start, period_end, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      ON CONFLICT (stripe_invoice_id) DO UPDATE SET
        amount_due_minor = EXCLUDED.amount_due_minor,
        amount_paid_minor = EXCLUDED.amount_paid_minor,
        status = EXCLUDED.status,
        hosted_invoice_url = COALESCE(EXCLUDED.hosted_invoice_url, stripe_invoices.hosted_invoice_url),
        invoice_pdf_url = COALESCE(EXCLUDED.invoice_pdf_url, stripe_invoices.invoice_pdf_url),
        updated_at = EXCLUDED.updated_at`,
      [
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
        ts,
      ]
    );
    const list = await this.listStripeInvoices(input.contractId);
    return list.find((x) => x.stripeInvoiceId === input.stripeInvoiceId)!;
  }

  async listStripeInvoices(contractId?: string): Promise<StripeInvoiceRecord[]> {
    const res = contractId
      ? await this.pool.query(
          `SELECT * FROM stripe_invoices WHERE contract_id = $1 ORDER BY created_at DESC`,
          [contractId]
        )
      : await this.pool.query(`SELECT * FROM stripe_invoices ORDER BY created_at DESC`);
    return res.rows.map((r) => ({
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
      periodStart: toIsoOrNull(r.period_start),
      periodEnd: toIsoOrNull(r.period_end),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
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
    await this.pool.query(
      `INSERT INTO refunds_and_adjustments (
        id, contract_id, settlement_id, kind, amount_minor, currency, reason,
        stripe_refund_id, stripe_payment_intent_id, status, created_by, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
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
        rec.updatedAt,
      ]
    );
    return rec;
  }

  async listRefundsAndAdjustments(
    contractId?: string
  ): Promise<RefundOrAdjustmentRecord[]> {
    const res = contractId
      ? await this.pool.query(
          `SELECT * FROM refunds_and_adjustments WHERE contract_id = $1 ORDER BY created_at DESC`,
          [contractId]
        )
      : await this.pool.query(
          `SELECT * FROM refunds_and_adjustments ORDER BY created_at DESC`
        );
    return res.rows.map((r) => ({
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
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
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
    await this.pool.query(
      `INSERT INTO connect_transfers_and_payouts (
        id, contract_id, settlement_id, vendor_org_id, stripe_connect_account_id,
        stripe_transfer_id, stripe_payout_id, gross_amount_minor, platform_fee_minor,
        net_amount_minor, currency, status, error_message, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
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
        rec.updatedAt,
      ]
    );
    return rec;
  }

  async listConnectTransfersAndPayouts(
    vendorOrgId?: string
  ): Promise<ConnectTransferPayoutRecord[]> {
    const res = vendorOrgId
      ? await this.pool.query(
          `SELECT * FROM connect_transfers_and_payouts WHERE vendor_org_id = $1 ORDER BY created_at DESC`,
          [vendorOrgId]
        )
      : await this.pool.query(
          `SELECT * FROM connect_transfers_and_payouts ORDER BY created_at DESC`
        );
    return res.rows.map((r) => ({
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
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));
  }

  async getNotificationPreferences(
    userId: string
  ): Promise<NotificationPreferenceRecord> {
    const res = await this.pool.query(
      `SELECT * FROM notification_preferences WHERE user_id = $1`,
      [userId]
    );
    const r = res.rows[0];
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
      updatedAt: toIso(r.updated_at),
    };
  }

  async updateNotificationPreferences(
    input: NotificationPreferenceRecord
  ): Promise<NotificationPreferenceRecord> {
    const ts = nowIso();
    await this.pool.query(
      `INSERT INTO notification_preferences (user_id, email_enabled, in_app_enabled, marketing_enabled, updated_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         email_enabled = EXCLUDED.email_enabled,
         in_app_enabled = EXCLUDED.in_app_enabled,
         marketing_enabled = EXCLUDED.marketing_enabled,
         updated_at = EXCLUDED.updated_at`,
      [input.userId, input.emailEnabled, input.inAppEnabled, input.marketingEnabled, ts]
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
    const res = await this.pool.query(
      `INSERT INTO email_outbox (
        id, user_id, recipient_email, template_key, subject, body_text, dedupe_key, status, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8)
      ON CONFLICT (dedupe_key) DO NOTHING`,
      [
        id,
        input.userId,
        input.recipientEmail,
        input.templateKey,
        input.subject,
        input.bodyText,
        input.dedupeKey,
        ts,
      ]
    );
    if ((res.rowCount ?? 0) === 0) return null;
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
    await this.pool.query(
      `UPDATE email_outbox SET
        status = $1,
        provider = $2,
        provider_message_id = $3,
        attempts = attempts + 1,
        last_error = $4,
        sent_at = CASE WHEN $1 = 'SENT' THEN $5 ELSE sent_at END
       WHERE id = $6`,
      [
        input.status,
        input.provider,
        input.providerMessageId,
        input.error,
        nowIso(),
        input.id,
      ]
    );
  }

  async listEmailOutbox(userId?: string, limit = 50): Promise<EmailOutboxRecord[]> {
    const res = userId
      ? await this.pool.query(
          `SELECT * FROM email_outbox WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [userId, limit]
        )
      : await this.pool.query(
          `SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT $1`,
          [limit]
        );
    return res.rows.map((r) => ({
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
      createdAt: toIso(r.created_at),
      sentAt: toIsoOrNull(r.sent_at),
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
    await this.pool.query(
      `INSERT INTO background_jobs (id, job_type, contract_id, payload_json, status, progress_pct, attempts, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, 'QUEUED', 0, 0, $5, $6)`,
      [job.id, job.jobType, job.contractId, JSON.stringify(job.payload), ts, ts]
    );
    return job;
  }

  async updateBackgroundJob(input: {
    id: string;
    status: BackgroundJobRecord["status"];
    progressPct: number;
    result?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }): Promise<BackgroundJobRecord> {
    await this.pool.query(
      `UPDATE background_jobs SET
        status = $1,
        progress_pct = $2,
        attempts = CASE WHEN $1 = 'RUNNING' THEN attempts + 1 ELSE attempts END,
        result_json = COALESCE($3::jsonb, result_json),
        error_message = $4,
        updated_at = $5
       WHERE id = $6`,
      [
        input.status,
        input.progressPct,
        input.result ? JSON.stringify(input.result) : null,
        input.errorMessage ?? null,
        nowIso(),
        input.id,
      ]
    );
    const res = await this.pool.query(`SELECT * FROM background_jobs WHERE id = $1`, [
      input.id,
    ]);
    const r = res.rows[0];
    return {
      id: String(r.id),
      jobType: String(r.job_type),
      contractId: r.contract_id ? String(r.contract_id) : null,
      payload: parseJsonVal<Record<string, unknown>>(r.payload_json, {}),
      status: r.status as BackgroundJobRecord["status"],
      progressPct: Number(r.progress_pct),
      attempts: Number(r.attempts),
      result: r.result_json
        ? parseJsonVal<Record<string, unknown>>(r.result_json, {})
        : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    };
  }

  async listBackgroundJobs(contractId?: string): Promise<BackgroundJobRecord[]> {
    const res = contractId
      ? await this.pool.query(
          `SELECT * FROM background_jobs WHERE contract_id = $1 ORDER BY created_at DESC LIMIT 30`,
          [contractId]
        )
      : await this.pool.query(
          `SELECT * FROM background_jobs ORDER BY created_at DESC LIMIT 50`
        );
    return res.rows.map((r) => ({
      id: String(r.id),
      jobType: String(r.job_type),
      contractId: r.contract_id ? String(r.contract_id) : null,
      payload: parseJsonVal<Record<string, unknown>>(r.payload_json, {}),
      status: r.status as BackgroundJobRecord["status"],
      progressPct: Number(r.progress_pct),
      attempts: Number(r.attempts),
      result: r.result_json
        ? parseJsonVal<Record<string, unknown>>(r.result_json, {})
        : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));
  }

  async listSystemConfig(): Promise<
    Array<{ key: string; value: unknown; updatedBy: string | null; updatedAt: string }>
  > {
    const res = await this.pool.query(`SELECT * FROM system_config ORDER BY key ASC`);
    return res.rows.map((r) => ({
      key: String(r.key),
      value: parseJsonVal<unknown>(r.value_json, {}),
      updatedBy: r.updated_by ? String(r.updated_by) : null,
      updatedAt: toIso(r.updated_at),
    }));
  }

  async getSystemConfigValue<T>(key: string): Promise<T | null> {
    const res = await this.pool.query<{ value_json: unknown }>(
      `SELECT value_json FROM system_config WHERE key = $1`,
      [key]
    );
    const r = res.rows[0];
    if (!r) return null;
    return parseJsonVal<T | null>(r.value_json, null);
  }

  async upsertSystemConfig(key: string, value: unknown, updatedBy: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO system_config (key, value_json, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(value), updatedBy, nowIso()]
    );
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
    await this.pool.query(
      `INSERT INTO platform_alerts
       (id, recipient_user_id, recipient_role, event_type, title, message, destination_path, dedupe_key, is_read, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)
       ON CONFLICT (recipient_user_id, dedupe_key) DO NOTHING`,
      [
        newId("alt"),
        input.recipientUserId,
        input.recipientRole,
        input.eventType,
        input.title,
        input.message,
        input.destinationPath,
        input.dedupeKey,
        nowIso(),
      ]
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
    const res = await this.pool.query(
      `SELECT * FROM platform_alerts WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      contractId: null,
      recipientUserId: String(r.recipient_user_id),
      recipientRole: r.recipient_role as Role,
      eventType: String(r.event_type),
      title: String(r.title),
      message: String(r.message),
      destinationPath: String(r.destination_path),
      isRead: Boolean(r.is_read),
      createdAt: toIso(r.created_at),
    }));
  }

  async markPlatformAlertsRead(userId: string, alertIds?: string[]): Promise<number> {
    if (!alertIds || alertIds.length === 0) {
      const res = await this.pool.query(
        `UPDATE platform_alerts SET is_read = TRUE WHERE recipient_user_id = $1`,
        [userId]
      );
      return res.rowCount ?? 0;
    }
    const res = await this.pool.query(
      `UPDATE platform_alerts SET is_read = TRUE WHERE recipient_user_id = $1 AND id = ANY($2::text[])`,
      [userId, alertIds]
    );
    return res.rowCount ?? 0;
  }
}
