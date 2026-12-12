import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { overrideRiskHoldService } from "@/lib/stripe/dual-risk";
import {
  approveSettlementPlanService,
  authorizeSettlementPlanService,
  getSettlementPlanDetailService,
} from "@/lib/stripe/settlement-plan";
import { DomainError } from "@/lib/types/domain";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("AUTHORIZE"),
    confirmTestCard: z.boolean().optional(),
    paymentMethodId: z.string().min(3).optional(),
  }),
  z.object({
    action: z.literal("APPROVE"),
  }),
  z.object({
    action: z.literal("OVERRIDE_RISK"),
    reason: z.string().trim().min(10).max(500),
  }),
]);

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const detail = await getSettlementPlanDetailService(stripeFirst, actor, id);
    return NextResponse.json(detail);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const parsed = postSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_PLAN_ACTION",
        400,
        parsed.error.issues.map((i) => i.message).join("; ")
      );
    }

    if (parsed.data.action === "AUTHORIZE") {
      const auth = await authorizeSettlementPlanService(repo, v2, stripeFirst, actor, id, {
        confirmTestCard: parsed.data.confirmTestCard,
        paymentMethodId: parsed.data.paymentMethodId,
      });
      return NextResponse.json(auth);
    }

    if (parsed.data.action === "OVERRIDE_RISK") {
      const risk = await overrideRiskHoldService(repo, stripeFirst, actor, {
        planId: id,
        reason: parsed.data.reason,
      });
      const detail = await getSettlementPlanDetailService(stripeFirst, actor, id);
      return NextResponse.json({ ...detail, latestRiskAssessment: risk });
    }

    const detail = await approveSettlementPlanService(repo, stripeFirst, actor, id);
    return NextResponse.json(detail);
  } catch (err) {
    return jsonError(err);
  }
}
