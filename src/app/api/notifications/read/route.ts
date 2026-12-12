import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = (await request.json().catch(() => ({}))) as { ids?: string[] };
    const updated =
      (await repo.markNotificationsRead(actor.userId, body.ids)) +
      (await v2.markPlatformAlertsRead(actor.userId, body.ids));
    return NextResponse.json({ markedRead: updated });
  } catch (err) {
    return jsonError(err);
  }
}
