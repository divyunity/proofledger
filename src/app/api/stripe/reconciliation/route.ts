import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { syncStripeReconciliationService } from "@/lib/stripe/reconciliation";

const postSchema = z
  .object({
    planId: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .optional()
  .default({});

export async function GET(request: Request) {
  try {
    const { repo, stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const planId = url.searchParams.get("planId") || undefined;
    const summary = await syncStripeReconciliationService(repo, stripeFirst, actor, {
      planId,
      limit: 20,
    });
    return NextResponse.json(summary);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const body = postSchema.parse(await request.json().catch(() => ({})));
    const summary = await syncStripeReconciliationService(repo, stripeFirst, actor, body);
    return NextResponse.json(summary);
  } catch (err) {
    return jsonError(err);
  }
}
