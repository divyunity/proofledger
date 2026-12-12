import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  getPublicEnvironmentSummary,
  jsonError,
  requireAuthenticatedContext,
} from "@/lib/http/api-helpers";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { reauthorizeContractService } from "@/lib/payments/settlement";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const gateway = resolvePaymentGateway(repo);
    const result = await reauthorizeContractService(repo, gateway, actor, id, body);

    return NextResponse.json({
      ...result,
      ...getPublicEnvironmentSummary(),
    });
  } catch (err) {
    return jsonError(err);
  }
}
