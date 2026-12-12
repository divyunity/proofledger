import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  createSettlementPlanService,
  provisionThreeVendorBenchmarkService,
} from "@/lib/stripe/settlement-plan";
import { DomainError } from "@/lib/types/domain";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("PROVISION_BENCHMARK"),
    preset: z.enum(["USD_10K_BENCHMARK", "USD_10_SANDBOX"]).default("USD_10K_BENCHMARK"),
  }),
  z.object({
    action: z.literal("CREATE_PLAN"),
    title: z.string().trim().min(3).max(160),
    contractIds: z.array(z.string().trim().min(1)).min(1),
    currency: z.string().trim().min(3).max(3).optional(),
    feeFundingPolicy: z
      .enum(["BUYER_ABSORBS_FEES", "DEDUCT_PLATFORM_FEE_FROM_GROSS"])
      .optional(),
    platformFeeBps: z.number().int().min(0).max(3000).optional(),
    authorisedAmountMinor: z.number().int().positive().optional(),
  }),
]);

export async function GET(request: Request) {
  try {
    const { stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const plans = await stripeFirst.listSettlementPlans(
      actor.role === "ADMIN"
        ? actor.isDemoWorkspace
          ? { workspaceScope: "DEMO" }
          : undefined
        : actor.role === "BUYER"
          ? { buyerOrgId: actor.organisationId }
          : actor.isDemoWorkspace
            ? { workspaceScope: "DEMO" }
            : { workspaceScope: "SANDBOX" }
    );

    const visiblePlans = [];
    for (const p of plans) {
      const allocs = await stripeFirst.listPlanAllocations(p.id);
      if (actor.role === "VENDOR" && !allocs.some((a) => a.vendorOrgId === actor.organisationId)) {
        continue;
      }
      if (
        actor.role === "REVIEWER" &&
        actor.isDemoWorkspace !== (p.workspaceScope === "DEMO")
      ) {
        continue;
      }
      visiblePlans.push({
        plan: p,
        allocations:
          actor.role === "VENDOR"
            ? allocs.filter((a) => a.vendorOrgId === actor.organisationId)
            : allocs,
      });
    }

    return NextResponse.json({ plans: visiblePlans });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const raw = await request.json().catch(() => ({}));
    const payload = raw && typeof raw === "object" && !("action" in raw) ? { action: "CREATE_PLAN", ...raw } : raw;
    const parsed = postSchema.safeParse(payload);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_PLAN_INPUT",
        400,
        parsed.error.issues.map((i) => i.message).join("; ")
      );
    }

    if (parsed.data.action === "PROVISION_BENCHMARK") {
      const detail = await provisionThreeVendorBenchmarkService(
        repo,
        v2,
        stripeFirst,
        actor,
        parsed.data.preset
      );
      return NextResponse.json(detail, { status: 201 });
    }

    const detail = await createSettlementPlanService(repo, v2, stripeFirst, actor, parsed.data);
    return NextResponse.json(detail, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
