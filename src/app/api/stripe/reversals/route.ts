import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { reverseAllocationTransferService } from "@/lib/stripe/disputes-and-reversals";
import { DomainError } from "@/lib/types/domain";

const postSchema = z.object({
  allocationId: z.string().trim().min(1),
  amountMinor: z.number().int().positive().optional(),
  reason: z.string().trim().min(5).max(500),
});

export async function GET(request: Request) {
  try {
    const { stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const planId = url.searchParams.get("planId") || undefined;
    const all = await stripeFirst.listTransferReversals(planId);
    if (actor.role === "ADMIN" && !actor.isDemoWorkspace) {
      return NextResponse.json({ reversals: all });
    }
    const orgPlans = new Set(
      (await stripeFirst.listSettlementPlans({ buyerOrgId: actor.organisationId })).map(
        (p) => p.id
      )
    );
    const scoped = all.filter(
      (r) => orgPlans.has(r.planId) || r.vendorOrgId === actor.organisationId
    );
    return NextResponse.json({ reversals: scoped });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const parsed = postSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_REVERSAL_INPUT",
        400,
        parsed.error.issues.map((i) => i.message).join("; ")
      );
    }
    const reversal = await reverseAllocationTransferService(
      repo,
      stripeFirst,
      actor,
      parsed.data
    );
    return NextResponse.json({ reversal }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
