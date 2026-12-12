import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { evaluateDualLayerRiskService } from "@/lib/stripe/dual-risk";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const assessment = await evaluateDualLayerRiskService(repo, stripeFirst, actor, {
      entityType: "SETTLEMENT_PLAN",
      entityId: id,
    });
    return NextResponse.json({ assessment });
  } catch (err) {
    return jsonError(err);
  }
}
