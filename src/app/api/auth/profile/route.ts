import { NextResponse } from "next/server";
import { z } from "zod";
import { DEMO_SESSION_COOKIE, REAL_SESSION_COOKIE } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  notificationPreferences: z
    .object({
      emailEnabled: z.boolean(),
      inAppEnabled: z.boolean(),
      marketingEnabled: z.boolean(),
    })
    .optional(),
});

export async function GET(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, false);
    const [profile, memberships, notificationPreferences, organisation] =
      await Promise.all([
        v2.getUserAuthProfile(actor.userId),
        v2.listUserMemberships(actor.userId),
        v2.getNotificationPreferences(actor.userId),
        v2.getOrganisationProfile(actor.organisationId),
      ]);
    return NextResponse.json({
      actor,
      profile,
      organisation,
      memberships,
      notificationPreferences,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const parsed = updateProfileSchema.safeParse(body);
    if (!parsed.success) {
      throw new DomainError("INVALID_PROFILE", 400, "Invalid profile payload.");
    }
    if (actor.isDemoWorkspace && parsed.data.displayName) {
      throw new DomainError(
        "DEMO_ACCOUNT_PROTECTED",
        403,
        "Seeded synthetic demo profile names cannot be renamed."
      );
    }

    const profile = parsed.data.displayName
      ? await v2.updateUserProfile(actor.userId, parsed.data.displayName)
      : await v2.getUserAuthProfile(actor.userId);

    const notificationPreferences = parsed.data.notificationPreferences
      ? await v2.updateNotificationPreferences({
          userId: actor.userId,
          ...parsed.data.notificationPreferences,
          updatedAt: new Date().toISOString(),
        })
      : await v2.getNotificationPreferences(actor.userId);

    return NextResponse.json({ profile, notificationPreferences });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    if (actor.isDemoWorkspace) {
      throw new DomainError(
        "DEMO_ACCOUNT_PROTECTED",
        403,
        "Seeded synthetic demo accounts cannot be deleted."
      );
    }
    await v2.updateUserProfile(actor.userId, "Deleted User");
    await v2.setUserStatus(actor.userId, "DELETED");
    await v2.revokeAllUserSessions(actor.userId);
    await v2.recordSecurityEvent({
      userId: actor.userId,
      organisationId: actor.organisationId,
      eventType: "ACCOUNT_DELETED",
      severity: "WARN",
    });
    const res = NextResponse.json({ deleted: true });
    res.cookies.delete(REAL_SESSION_COOKIE);
    res.cookies.delete(DEMO_SESSION_COOKIE);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
