import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  getVendorConnectReadinessService,
  startOrRefreshConnectOnboardingService,
} from "@/lib/stripe/connect-onboarding";

export async function GET(request: Request) {
  try {
    const { v2, stripeFirst, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const vendorOrgId = url.searchParams.get("vendorOrgId") || undefined;
    const readiness = await getVendorConnectReadinessService(
      v2,
      stripeFirst,
      actor,
      vendorOrgId
    );
    return NextResponse.json(readiness);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const body = await request.json().catch(() => ({}));
    const result = await startOrRefreshConnectOnboardingService(
      repo,
      v2,
      stripeFirst,
      actor,
      body
    );
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
