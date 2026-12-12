import { NextResponse } from "next/server";
import { z } from "zod";
import { inviteOrgMemberService } from "@/lib/auth/auth-service";
import { hashOpaqueToken } from "@/lib/auth/password";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { DomainError } from "@/lib/types/domain";

const acceptSchema = z.object({
  inviteToken: z.string().trim().min(10),
});

export async function GET(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, false);
    const invitations =
      actor.role === "REVIEWER"
        ? []
        : await v2.listOrgInvitations(actor.organisationId);
    const members = await v2.listOrgMembers(actor.organisationId);
    return NextResponse.json({ invitations, members });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    enforceRateLimit({
      scope: "org-invite",
      key: `${actor.userId}:${getRequestClientKey(request)}`,
      maxRequests: 20,
      windowMs: 60_000,
    });
    const body = await request.json();
    const result = await inviteOrgMemberService(
      v2,
      actor,
      actor.organisationId,
      body
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const parsed = acceptSchema.safeParse(body);
    if (!parsed.success) {
      throw new DomainError("INVALID_INVITE_TOKEN", 400, "inviteToken is required.");
    }
    const accepted = await v2.acceptOrgInvitation(
      hashOpaqueToken(parsed.data.inviteToken),
      actor.userId,
      actor.email
    );
    if (!accepted) {
      throw new DomainError(
        "INVITE_NOT_FOUND_OR_EMAIL_MISMATCH",
        400,
        "Invitation is invalid, expired, or issued for another email address."
      );
    }
    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: accepted.organisationId,
      eventType: "ORG_INVITE_ACCEPTED",
      details: { invitationId: accepted.id, role: accepted.role },
    });
    return NextResponse.json({ invitation: accepted });
  } catch (err) {
    return jsonError(err);
  }
}
