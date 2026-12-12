import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { approveSettlementService } from "@/lib/payments/settlement";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));

    const settlement = await approveSettlementService(repo, storage, actor, id, body);
    return NextResponse.json({ settlement });
  } catch (err) {
    return jsonError(err);
  }
}
