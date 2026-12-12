import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  createBuyerSetupIntentService,
  recordBuyerPaymentMethodConsentService,
} from "@/lib/stripe/buyer-onboarding";

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = await request.json().catch(() => ({}));
    const orgId = typeof body?.organisationId === "string" ? body.organisationId : undefined;
    const setupIntent = await createBuyerSetupIntentService(repo, v2, actor, orgId);
    return NextResponse.json({ setupIntent }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { repo, v2, stripeFirst, actor } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const paymentMethod = await recordBuyerPaymentMethodConsentService(
      repo,
      v2,
      stripeFirst,
      actor,
      body
    );
    return NextResponse.json({ paymentMethod }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
