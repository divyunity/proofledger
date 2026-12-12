import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { respondToDisputeService } from "@/lib/disputes/dispute-service";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json();
    const dispute = await respondToDisputeService(repo, v2, actor, id, body);
    return NextResponse.json({ dispute });
  } catch (err) {
    return jsonError(err);
  }
}
