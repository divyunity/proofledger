import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { captureSettlementService } from "@/lib/payments/settlement";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const gateway = resolvePaymentGateway(repo);

    const result = await captureSettlementService(
      repo,
      storage,
      gateway,
      actor,
      id,
      body
    );

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
