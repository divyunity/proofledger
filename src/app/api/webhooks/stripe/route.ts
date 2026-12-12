import { NextResponse } from "next/server";
import { getAppRuntimeContext, jsonError } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { processStripeWebhookService } from "@/lib/payments/settlement";

export async function POST(request: Request) {
  try {
    enforceRateLimit({
      scope: "stripe-webhook",
      key: getRequestClientKey(request),
      maxRequests: 120,
      windowMs: 60_000,
    });
    const rawBody = await request.text();
    const signature = request.headers.get("stripe-signature") || "";
    const { repo, v2, stripeFirst } = await getAppRuntimeContext();
    const gateway = resolvePaymentGateway(repo);

    const result = await processStripeWebhookService(
      repo,
      gateway,
      rawBody,
      signature,
      v2,
      stripeFirst
    );
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
