import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, undefined, members);

    const [
      policy,
      referenceItems,
      submissions,
      allReceipts,
      settlements,
      paymentAttempts,
      allocations,
    ] = await Promise.all([
      contract.activePolicyId
        ? repo.getAcceptancePolicyById(contract.activePolicyId)
        : Promise.resolve(null),
      repo.getReferenceItems(contract.id, contract.policyVersion),
      repo.listSubmissions(contract.id),
      repo.listVerificationReceipts(contract.id, false),
      repo.listSettlements(contract.id),
      repo.listPaymentAttempts(contract.id),
      repo.listActiveAllocations(contract.id),
    ]);
    const currentReceipts = allReceipts.filter((r) => r.isCurrent);
    const settlementItems = (
      await Promise.all(settlements.map((s) => repo.listSettlementItems(s.id)))
    ).flat();

    const acceptedCount = currentReceipts.filter((r) => r.verdict === "ACCEPTED").length;
    const rejectedCount = currentReceipts.filter((r) => r.verdict === "REJECTED").length;
    const reviewRequiredCount = currentReceipts.filter(
      (r) => r.verdict === "REVIEW_REQUIRED"
    ).length;
    const duplicateCount = allReceipts.filter((r) => r.verdict === "DUPLICATE").length;

    // Ground-truth answers (referenceItems.expectedLabel) are NEVER included in API responses!
    return NextResponse.json({
      contract,
      policy,
      manifestStats: {
        totalManifestItems: referenceItems.length,
        referenceCoverageCount: referenceItems.filter((r) => r.expectedLabel !== null).length,
        blindSpotCheckCount: referenceItems.filter((r) => r.expectedLabel === null).length,
      },
      summary: {
        acceptedCount,
        rejectedCount,
        duplicateCount,
        reviewRequiredCount,
        verifiedValueMinor: acceptedCount * contract.unitPriceMinor,
      },
      submissions,
      settlements,
      settlementItems,
      allocations,
      paymentAttempts,
    });
  } catch (err) {
    return jsonError(err);
  }
}
