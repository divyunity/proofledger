import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { reviewReceiptService } from "@/lib/verification/review";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = await request.json();

    const receipt = await reviewReceiptService(repo, actor, id, body);
    return NextResponse.json({ receipt });
  } catch (err) {
    return jsonError(err);
  }
}
