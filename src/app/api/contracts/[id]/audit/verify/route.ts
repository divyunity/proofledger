import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { verifyContractIntegrityService } from "@/lib/integrity/verify";
import { DomainError } from "@/lib/types/domain";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, undefined, members);

    const report = await verifyContractIntegrityService(repo, storage, contract.id);
    return NextResponse.json({
      ...report,
      tamperEvidentDisclosure:
        "Cryptographic SHA-256 verification detects application-level modifications to stored evidence, snapshots, and hash-chained audit logs.",
    });
  } catch (err) {
    return jsonError(err);
  }
}
