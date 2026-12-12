import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

const updateOrgSchema = z.object({
  organisationId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(1000).optional(),
  serviceCapabilities: z.array(z.string().trim().min(1)).optional(),
});

export async function GET(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") || undefined;

    const currentOrganisation = await v2.getOrganisationProfile(actor.organisationId);
    const myMemberships = await v2.listUserMemberships(actor.userId);
    const directory = (await v2.listOrganisations(kind))
      .filter((o) => !o.isSuspended && (actor.isDemoWorkspace || !o.isDemoWorkspace))
      .map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        kind: o.kind,
        description: o.description,
        serviceCapabilities: o.serviceCapabilities,
        connectStatus: o.connectStatus,
        isDemoWorkspace: o.isDemoWorkspace,
      }));

    return NextResponse.json({
      currentOrganisation,
      myMemberships,
      directory,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    if (actor.role === "REVIEWER") {
      throw new DomainError(
        "FORBIDDEN_ORG_UPDATE",
        403,
        "Reviewers cannot modify organisation settings."
      );
    }

    const body = await request.json();
    const parsed = updateOrgSchema.safeParse(body);
    if (!parsed.success) {
      throw new DomainError("INVALID_ORG_INPUT", 400, "Invalid organisation update payload.");
    }
    const targetOrgId = parsed.data.organisationId || actor.organisationId;
    if (targetOrgId !== actor.organisationId && actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_ORG_UPDATE",
        403,
        "Cannot update another organisation profile."
      );
    }

    const existing = await v2.getOrganisationProfile(targetOrgId);
    if (!existing) {
      throw new DomainError("ORG_NOT_FOUND", 404, "Organisation not found.");
    }
    if (actor.isDemoWorkspace && !existing.isDemoWorkspace) {
      throw new DomainError(
        "DEMO_WORKSPACE_ISOLATION",
        403,
        "Demo workspace actor cannot alter registered organisations."
      );
    }

    const updated = await v2.updateOrganisationProfile({
      organisationId: targetOrgId,
      name: parsed.data.name,
      description: parsed.data.description,
      serviceCapabilities: parsed.data.serviceCapabilities,
    });
    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: targetOrgId,
      eventType: "ORG_PROFILE_UPDATED",
      details: { targetOrgId },
    });
    return NextResponse.json({ organisation: updated });
  } catch (err) {
    return jsonError(err);
  }
}
