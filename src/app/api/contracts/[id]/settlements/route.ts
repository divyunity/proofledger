import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { createSettlementSnapshotService } from "@/lib/payments/settlement";
import { DomainError, type SettlementMode } from "@/lib/types/domain";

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

    const settlements = await repo.listSettlements(contract.id);
    const enriched = await Promise.all(
      settlements.map(async (s) => ({
        ...s,
        items: await repo.listSettlementItems(s.id),
      }))
    );

    return NextResponse.json({ settlements: enriched });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      settlementMode?: SettlementMode;
    };

    const settlement = await createSettlementSnapshotService(
      repo,
      storage,
      actor,
      id,
      body.settlementMode
    );
    const items = await repo.listSettlementItems(settlement.id);

    return NextResponse.json({ settlement, items }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
