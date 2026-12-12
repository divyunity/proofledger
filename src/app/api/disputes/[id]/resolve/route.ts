import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { resolveDisputeService } from "@/lib/disputes/dispute-service";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json();
    const result = await resolveDisputeService(repo, v2, actor, id, body);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
