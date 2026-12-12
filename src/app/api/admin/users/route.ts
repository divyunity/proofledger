import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { DomainError } from "@/lib/types/domain";

const adminActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["suspend_user", "reactivate_user"]),
    userId: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.enum(["suspend_org", "reactivate_org"]),
    organisationId: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.literal("update_config"),
    key: z.string().trim().min(1).max(80),
    value: z.union([
      z.string().max(500),
      z.number().finite(),
      z.boolean(),
      z.record(z.string(), z.unknown()),
    ]),
  }),
]);

function redactTokensInText(text: string): string {
  return text
    .replace(/([?&](?:token|invite|reset|code)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\b(?:tok|inv)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_TOKEN]");
}

export async function GET(request: Request) {
  try {
    const { actor, repo, v2 } = await requireAuthenticatedContext(request, false);
    if (actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN_ADMIN", 403, "Admin role required.");
    }

    const [
      allUsers,
      allOrgs,
      allSecurityEvents,
      allOutbox,
      systemConfig,
      allInvoices,
      allAdjustments,
      allConnectTransfers,
      allDisputes,
    ] = await Promise.all([
      v2.listAllUsersForAdmin(),
      v2.listOrganisations(),
      v2.listSecurityEvents(50),
      v2.listEmailOutbox(undefined, 50),
      v2.listSystemConfig(),
      v2.listStripeInvoices(),
      v2.listRefundsAndAdjustments(),
      v2.listConnectTransfersAndPayouts(),
      v2.listDisputes(),
    ]);

    const emailOutboxRaw = allOutbox.map((item) => ({
      ...item,
      bodyText: redactTokensInText(item.bodyText),
    }));

    if (!actor.isDemoWorkspace) {
      return NextResponse.json({
        users: allUsers,
        organisations: allOrgs,
        securityEvents: allSecurityEvents,
        emailOutbox: emailOutboxRaw,
        systemConfig,
        invoices: allInvoices,
        refundsAndAdjustments: allAdjustments,
        connectTransfers: allConnectTransfers,
        disputes: allDisputes,
      });
    }

    const demoContracts = (await repo.listAllContractsForAdmin()).filter(
      (c) => c.workspaceScope === "DEMO"
    );
    const demoContractIds = new Set(demoContracts.map((c) => c.id));
    const demoOrgs = allOrgs.filter((o) => o.isDemoWorkspace);
    const demoOrgIds = new Set(demoOrgs.map((o) => o.id));
    const demoUsers = allUsers.filter(
      (u) => demoOrgIds.has(u.organisationId) || u.id.endsWith("-demo")
    );
    const demoUserIds = new Set(demoUsers.map((u) => u.id));
    const demoEmails = new Set(demoUsers.map((u) => u.email.toLowerCase()));

    return NextResponse.json({
      users: demoUsers,
      organisations: demoOrgs,
      securityEvents: allSecurityEvents.filter(
        (e) =>
          (e.userId && demoUserIds.has(e.userId)) ||
          (e.organisationId && demoOrgIds.has(e.organisationId))
      ),
      emailOutbox: emailOutboxRaw.filter((m) =>
        demoEmails.has(m.recipientEmail.toLowerCase())
      ),
      systemConfig,
      invoices: allInvoices.filter((inv) => demoContractIds.has(inv.contractId)),
      refundsAndAdjustments: allAdjustments.filter((r) =>
        demoContractIds.has(r.contractId)
      ),
      connectTransfers: allConnectTransfers.filter(
        (t) => demoContractIds.has(t.contractId) || demoOrgIds.has(t.vendorOrgId)
      ),
      disputes: allDisputes.filter((d) => demoContractIds.has(d.contractId)),
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    if (actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN_ADMIN", 403, "Admin role required.");
    }
    enforceRateLimit({
      scope: "admin-users-mut",
      key: `${actor.userId}:${getRequestClientKey(request)}`,
      maxRequests: 30,
      windowMs: 60_000,
    });

    const parsed = adminActionSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError("INVALID_ADMIN_ACTION", 400, "Unsupported or malformed admin action.");
    }
    const body = parsed.data;

    if (body.action === "suspend_user") {
      if (body.userId === actor.userId) {
        throw new DomainError("CANNOT_SUSPEND_SELF", 400, "Admin cannot suspend self.");
      }
      const targetUser = await v2.getUserAuthProfile(body.userId);
      if (!targetUser) {
        throw new DomainError("USER_NOT_FOUND", 404, "User not found.");
      }
      if (actor.isDemoWorkspace) {
        const targetOrg = await v2.getOrganisationProfile(targetUser.organisationId);
        if (!targetOrg?.isDemoWorkspace && !targetUser.id.endsWith("-demo")) {
          throw new DomainError(
            "DEMO_WORKSPACE_ISOLATION",
            403,
            "Demo Admin cannot suspend registered platform users."
          );
        }
      }
      await v2.setUserStatus(body.userId, "SUSPENDED");
      await v2.revokeAllUserSessions(body.userId);
      await v2.recordSecurityEvent({
        userId: body.userId,
        organisationId: null,
        eventType: "ADMIN_SUSPENDED_USER",
        severity: "HIGH",
        details: { byAdmin: actor.userId },
      });
      return NextResponse.json({ updated: true, status: "SUSPENDED" });
    }

    if (body.action === "reactivate_user") {
      const targetUser = await v2.getUserAuthProfile(body.userId);
      if (!targetUser) {
        throw new DomainError("USER_NOT_FOUND", 404, "User not found.");
      }
      if (actor.isDemoWorkspace) {
        const targetOrg = await v2.getOrganisationProfile(targetUser.organisationId);
        if (!targetOrg?.isDemoWorkspace && !targetUser.id.endsWith("-demo")) {
          throw new DomainError(
            "DEMO_WORKSPACE_ISOLATION",
            403,
            "Demo Admin cannot reactivate registered platform users."
          );
        }
      }
      await v2.setUserStatus(body.userId, "ACTIVE");
      await v2.recordSecurityEvent({
        userId: body.userId,
        organisationId: null,
        eventType: "ADMIN_REACTIVATED_USER",
        severity: "INFO",
        details: { byAdmin: actor.userId },
      });
      return NextResponse.json({ updated: true, status: "ACTIVE" });
    }

    if (body.action === "suspend_org") {
      const targetOrg = await v2.getOrganisationProfile(body.organisationId);
      if (!targetOrg) {
        throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
      }
      if (actor.isDemoWorkspace && !targetOrg.isDemoWorkspace) {
        throw new DomainError(
          "DEMO_WORKSPACE_ISOLATION",
          403,
          "Demo Admin cannot suspend non-demo organisations."
        );
      }
      await v2.updateOrganisationProfile({
        organisationId: body.organisationId,
        isSuspended: true,
      });
      await v2.recordSecurityEvent({
        userId: actor.userId,
        organisationId: body.organisationId,
        eventType: "ADMIN_SUSPENDED_ORG",
        severity: "HIGH",
        details: { byAdmin: actor.userId },
      });
      return NextResponse.json({ updated: true });
    }

    if (body.action === "reactivate_org") {
      const targetOrg = await v2.getOrganisationProfile(body.organisationId);
      if (!targetOrg) {
        throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
      }
      if (actor.isDemoWorkspace && !targetOrg.isDemoWorkspace) {
        throw new DomainError(
          "DEMO_WORKSPACE_ISOLATION",
          403,
          "Demo Admin cannot reactivate non-demo organisations."
        );
      }
      await v2.updateOrganisationProfile({
        organisationId: body.organisationId,
        isSuspended: false,
      });
      await v2.recordSecurityEvent({
        userId: actor.userId,
        organisationId: body.organisationId,
        eventType: "ADMIN_REACTIVATED_ORG",
        severity: "INFO",
        details: { byAdmin: actor.userId },
      });
      return NextResponse.json({ updated: true });
    }

    if (body.action === "update_config") {
      if (actor.isDemoWorkspace) {
        throw new DomainError(
          "DEMO_WORKSPACE_ISOLATION",
          403,
          "Demo Admin cannot alter global platform system configuration."
        );
      }
      await v2.upsertSystemConfig(body.key, body.value, actor.userId);
      await v2.recordSecurityEvent({
        userId: actor.userId,
        organisationId: actor.organisationId,
        eventType: "SYSTEM_CONFIG_UPDATED",
        severity: "WARN",
        details: { key: body.key },
      });
      return NextResponse.json({ updated: true });
    }

    throw new DomainError("INVALID_ADMIN_ACTION", 400, "Unsupported admin action.");
  } catch (err) {
    return jsonError(err);
  }
}
