import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  ensurePlatformSaasSubscriptionService,
  getPlatformBillingDashboardService,
  reportPlatformUsageService,
} from "@/lib/stripe/platform-billing";
import { DomainError } from "@/lib/types/domain";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("SUBSCRIBE"),
    planTier: z.enum(["STARTER", "GROWTH", "ENTERPRISE"]).default("GROWTH"),
    attachDefaultCardInTestMode: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("REPORT_USAGE"),
    metricType: z.enum(["VERIFIED_TASK", "AUDITED_INVOICE", "SETTLEMENT_PLAN_RUN"]),
    referenceEntityId: z.string().trim().min(1).max(120),
    quantity: z.number().int().positive().max(100000),
  }),
]);

export async function GET(request: Request) {
  try {
    const { stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const dashboard = await getPlatformBillingDashboardService(stripeFirst, actor);
    return NextResponse.json(dashboard);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const parsed = postSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_PLATFORM_BILLING_ACTION",
        400,
        parsed.error.issues.map((i) => i.message).join("; ")
      );
    }

    if (parsed.data.action === "SUBSCRIBE") {
      const subscription = await ensurePlatformSaasSubscriptionService(
        v2,
        stripeFirst,
        actor,
        parsed.data
      );
      return NextResponse.json({ subscription });
    }

    const usageEvent = await reportPlatformUsageService(stripeFirst, actor, parsed.data);
    return NextResponse.json({ usageEvent }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
