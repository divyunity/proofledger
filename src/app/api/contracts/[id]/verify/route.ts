import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { runVerificationService } from "@/lib/verification/engine";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { submissionId?: string };

    const summary = await runVerificationService(repo, actor, id, body.submissionId);
    return NextResponse.json({ summary });
  } catch (err) {
    return jsonError(err);
  }
}
