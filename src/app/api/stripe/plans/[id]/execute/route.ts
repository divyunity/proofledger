import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { executeSettlementPlanService } from "@/lib/stripe/settlement-plan";

const bodySchema = z
  .object({
    retryOnlyFailed: z.boolean().optional(),
    simulateFailureVendorOrgId: z.string().min(1).optional(),
  })
  .optional()
  .default({});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = bodySchema.parse(await request.json().catch(() => ({})));
    const detail = await executeSettlementPlanService(repo, v2, stripeFirst, actor, id, body);
    return NextResponse.json(detail);
  } catch (err) {
    return jsonError(err);
  }
}
