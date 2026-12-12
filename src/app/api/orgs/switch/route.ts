import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

const switchOrgSchema = z.object({
  organisationId: z.string().trim().min(1),
});

export async function POST(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const parsed = switchOrgSchema.safeParse(body);
    if (!parsed.success) {
      throw new DomainError("INVALID_ORG_SWITCH", 400, "organisationId is required.");
    }
    if (!actor.sessionId) {
      throw new DomainError(
        "REAL_SESSION_REQUIRED",
        400,
        "Organisation workspace switching requires a real authenticated session."
      );
    }

    const memberships = await v2.listUserMemberships(actor.userId);
    const match = memberships.find((m) => m.organisationId === parsed.data.organisationId);
    if (!match) {
      throw new DomainError(
        "FORBIDDEN_ORG_SWITCH",
        403,
        "User does not hold active membership in the requested organisation."
      );
    }

    await v2.switchSessionOrganisation(actor.sessionId, match.organisationId);
    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: match.organisationId,
      eventType: "WORKSPACE_SWITCHED",
      severity: "INFO",
    });

    return NextResponse.json({
      switched: true,
      organisationId: match.organisationId,
      role: match.role,
    });
  } catch (err) {
    return jsonError(err);
  }
}
