import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { reconcileSettlementService } from "@/lib/payments/settlement";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const gateway = resolvePaymentGateway(repo);
    const result = await reconcileSettlementService(repo, gateway, actor, id);

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
