import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const [contractNotifs, platformAlerts] = await Promise.all([
      repo.listNotificationsForUser(actor.userId),
      v2.listPlatformAlertsForUser(actor.userId),
    ]);
    const notifications = [...contractNotifs, ...platformAlerts]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 60);
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    return NextResponse.json({ notifications, unreadCount });
  } catch (err) {
    return jsonError(err);
  }
}
