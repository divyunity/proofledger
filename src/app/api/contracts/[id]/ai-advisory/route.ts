import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { DomainError } from "@/lib/types/domain";
import { runOpenAiAdvisoryCheck } from "@/lib/verification/adapters";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    enforceRateLimit({
      scope: "ai-advisory",
      key: `${actor.userId}:${getRequestClientKey(request)}`,
      maxRequests: 20,
      windowMs: 60_000,
    });
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, ["BUYER", "REVIEWER"], members);

    const policy = contract.activePolicyId
      ? await repo.getAcceptancePolicyById(contract.activePolicyId)
      : null;
    if (!policy) {
      throw new DomainError("POLICY_MISSING", 500, "Acceptance policy missing.");
    }

    const body = (await request.json().catch(() => ({}))) as { deliverableId?: string };
    const deliverables = await repo.listDeliverables(contract.id);
    const target = body.deliverableId
      ? deliverables.find((d) => d.id === body.deliverableId)
      : deliverables.find((d) => d.status === "REVIEW_REQUIRED") || deliverables[0];

    if (!target) {
      throw new DomainError("DELIVERABLE_NOT_FOUND", 404, "No deliverable found for advisory review.");
    }

    const advisory = await runOpenAiAdvisoryCheck({
      deliverable: target.payload,
      permittedLabels: policy.rules.permittedLabels,
    });

    await repo.appendAuditEvent({
      contractId: contract.id,
      actorId: actor.userId,
      actorRole: actor.role,
      eventType: "AI_ADVISORY_EVALUATED",
      payload: {
        deliverableId: target.id,
        billableIdentity: target.billableIdentity,
        model: advisory.model,
        status: advisory.status,
        advisoryVerdict: advisory.advisoryVerdict,
        financialAuthority: false,
      },
    });

    return NextResponse.json({
      deliverableId: target.id,
      billableIdentity: target.billableIdentity,
      advisory,
      financialAuthority: false,
    });
  } catch (err) {
    return jsonError(err);
  }
}
