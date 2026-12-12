import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

const updateMemberSchema = z.object({
  userId: z.string().trim().min(1),
  role: z.enum(["BUYER", "VENDOR", "REVIEWER", "ADMIN"]),
  isActive: z.boolean().optional().default(true),
});

export async function GET(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, false);
    const members = await v2.listOrgMembers(actor.organisationId);
    const invitations =
      actor.role === "REVIEWER"
        ? []
        : await v2.listOrgInvitations(actor.organisationId);
    return NextResponse.json({ members, invitations });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const parsed = updateMemberSchema.safeParse(body);
    if (!parsed.success) {
      throw new DomainError("INVALID_MEMBER_UPDATE", 400, "Valid userId and role required.");
    }
    const input = parsed.data;

    if (actor.role === "REVIEWER") {
      throw new DomainError(
        "FORBIDDEN_MEMBER_MANAGEMENT",
        403,
        "Reviewers cannot modify organisation memberships."
      );
    }
    if (input.role === "ADMIN" && actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_ADMIN_GRANT",
        403,
        "Only platform Administrators may assign the ADMIN role."
      );
    }

    const members = await v2.listOrgMembers(actor.organisationId);
    const target = members.find((m) => m.userId === input.userId);
    if (!target) {
      throw new DomainError(
        "MEMBER_NOT_FOUND",
        404,
        "User is not a member of the active organisation."
      );
    }

    if (target.role === "ADMIN" && actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_ADMIN_TARGET",
        403,
        "Only platform Administrators may alter an Administrator membership."
      );
    }

    if (input.userId === actor.userId && input.role !== target.role && actor.role !== "ADMIN") {
      throw new DomainError(
        "CANNOT_ALTER_OWN_ROLE",
        403,
        "Non-admin users cannot alter their own organisation role."
      );
    }

    if (input.userId === actor.userId && !input.isActive) {
      throw new DomainError(
        "CANNOT_DEACTIVATE_SELF",
        400,
        "You cannot deactivate your own active membership."
      );
    }

    await v2.updateOrgMemberRoleAndStatus({
      organisationId: actor.organisationId,
      userId: input.userId,
      role: input.role,
      isActive: input.isActive,
    });

    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: actor.organisationId,
      eventType: "ORG_MEMBER_ROLE_UPDATED",
      details: {
        organisationId: actor.organisationId,
        targetUserId: input.userId,
        role: input.role,
        isActive: input.isActive,
      },
    });

    const updatedMembers = await v2.listOrgMembers(actor.organisationId);
    return NextResponse.json({ members: updatedMembers });
  } catch (err) {
    return jsonError(err);
  }
}
