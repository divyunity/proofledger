import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import {
  ensureContractV2Metadata,
  negotiateContractService,
} from "@/lib/domain/negotiation";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, undefined, members);

    const [metadata, events] = await Promise.all([
      ensureContractV2Metadata(v2, contract.id),
      v2.listNegotiationEvents(contract.id),
    ]);
    return NextResponse.json({ metadata, events });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json();
    const result = await negotiateContractService(repo, v2, actor, id, body);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
