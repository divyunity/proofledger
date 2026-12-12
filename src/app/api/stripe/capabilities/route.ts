import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { discoverStripeCapabilitiesService } from "@/lib/stripe/capability-discovery";

export async function GET(request: Request) {
  try {
    const { stripeFirst } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const snapshot = await discoverStripeCapabilitiesService(stripeFirst, {
      forceRefresh,
    });
    return NextResponse.json({ snapshot });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { stripeFirst } = await requireAuthenticatedContext(request, true);
    const snapshot = await discoverStripeCapabilitiesService(stripeFirst, {
      forceRefresh: true,
    });
    return NextResponse.json({ snapshot });
  } catch (err) {
    return jsonError(err);
  }
}
