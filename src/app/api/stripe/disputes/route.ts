import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  submitStripeDisputeEvidenceService,
  syncStripeDisputesService,
} from "@/lib/stripe/disputes-and-reversals";
import { DomainError } from "@/lib/types/domain";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("SYNC_FROM_STRIPE"),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  z.object({
    action: z.literal("SUBMIT_EVIDENCE"),
    stripeDisputeId: z.string().trim().min(3),
    submitToStripe: z.boolean().optional().default(false),
    narrative: z.string().trim().max(2000).optional(),
    seedContractIdForLocalDemo: z.string().trim().optional(),
    seedPlanIdForLocalDemo: z.string().trim().optional(),
  }),
]);

export async function GET(request: Request) {
  try {
    const { repo, stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const disputes = await syncStripeDisputesService(repo, stripeFirst, actor, 20);
    return NextResponse.json({ disputes });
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
        "INVALID_DISPUTE_ACTION",
        400,
        parsed.error.issues.map((i) => i.message).join("; ")
      );
    }
    if (parsed.data.action === "SYNC_FROM_STRIPE") {
      const disputes = await syncStripeDisputesService(
        repo,
        stripeFirst,
        actor,
        parsed.data.limit ?? 20
      );
      return NextResponse.json({ disputes });
    }
    const dispute = await submitStripeDisputeEvidenceService(
      repo,
      stripeFirst,
      actor,
      parsed.data
    );
    return NextResponse.json({ dispute });
  } catch (err) {
    return jsonError(err);
  }
}
