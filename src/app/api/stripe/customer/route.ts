import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  getBuyerBillingOverviewService,
  handleBuyerBillingActionService,
} from "@/lib/stripe/buyer-onboarding";

export async function GET(request: Request) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const overview = await getBuyerBillingOverviewService(repo, v2, stripeFirst, actor);
    return NextResponse.json(overview);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const result = await handleBuyerBillingActionService(repo, v2, stripeFirst, actor, body);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
