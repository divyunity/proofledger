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

    const verdictFilter = request.nextUrl.searchParams.get("verdict")?.toUpperCase() || "ALL";
    const includeHistory = request.nextUrl.searchParams.get("history") === "true";

    const [allReceipts, deliverables] = await Promise.all([
      repo.listVerificationReceipts(contract.id, includeHistory),
      repo.listDeliverables(contract.id),
    ]);
    const deliverableMap = new Map(deliverables.map((d) => [d.id, d]));

    const currentNonDup = allReceipts.filter((r) => r.isCurrent);
    const accepted = currentNonDup.filter((r) => r.verdict === "ACCEPTED").length;
    const rejected = currentNonDup.filter((r) => r.verdict === "REJECTED").length;
    const reviewRequired = currentNonDup.filter(
      (r) => r.verdict === "REVIEW_REQUIRED"
    ).length;
    const duplicate = allReceipts.filter((r) => r.verdict === "DUPLICATE").length;
    const totalActiveOrDup = accepted + rejected + reviewRequired + duplicate;

    const filteredReceipts =
      verdictFilter === "ALL"
        ? allReceipts
        : allReceipts.filter((r) => r.verdict === verdictFilter);

    const enriched = filteredReceipts.map((r) => {
      const d = deliverableMap.get(r.deliverableId);
      return {
        ...r,
        deliverableVersion: d?.version ?? 1,
        deliverableContentHash: d?.contentHash ?? null,
        deliverablePayload: d?.payload ?? null,
      };
    });

    return NextResponse.json({
      contractId: contract.id,
      summary: {
        totalRecords: totalActiveOrDup,
        accepted,
        rejected,
        duplicate,
        reviewRequired,
        eligibleSettlementMinor: accepted * contract.unitPriceMinor,
        acceptanceRate:
          totalActiveOrDup > 0
            ? Math.round((accepted / totalActiveOrDup) * 10000) / 100
            : 0,
      },
      receipts: enriched,
    });
  } catch (err) {
    return jsonError(err);
  }
}
