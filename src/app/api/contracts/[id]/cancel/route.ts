import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { cancelContractService } from "@/lib/payments/settlement";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { reason?: string };

    const contract = await repo.getContractById(id);
    const gateway = contract?.stripePaymentIntentId ? resolvePaymentGateway(repo) : null;
    const updated = await cancelContractService(
      repo,
      gateway,
      actor,
      id,
      body.reason || "Cancelled by buyer"
    );

    return NextResponse.json({ contract: updated });
  } catch (err) {
    return jsonError(err);
  }
}
