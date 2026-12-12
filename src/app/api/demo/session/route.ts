import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertSameOriginIfBrowser,
  DEMO_SESSION_COOKIE,
  getSessionActor,
  REAL_SESSION_COOKIE,
  switchDemoSession,
} from "@/lib/auth/session";
import { isDemoRoleSwitchAllowed } from "@/lib/config/env";
import {
  getAppRuntimeContext,
  getPublicEnvironmentSummary,
  jsonError,
} from "@/lib/http/api-helpers";

const switchSessionSchema = z.object({
  userId: z.string().trim().min(1),
});

export async function GET() {
  try {
    const { repo } = await getAppRuntimeContext();
    const actor = await getSessionActor(repo);
    const demoUsers = await repo.listDemoUsers();
    const envSummary = getPublicEnvironmentSummary();

    return NextResponse.json({
      actor,
      demoIdentityMode: actor ? actor.authMode === "DEMO_SESSION" : false,
      demoRoleSwitchAllowed: isDemoRoleSwitchAllowed(),
      demoUsers,
      ...envSummary,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const body = await request.json();
    const parsed = switchSessionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_INPUT", message: "userId is required." } },
        { status: 400 }
      );
    }

    const { repo } = await getAppRuntimeContext();
    const { actor, token } = await switchDemoSession(repo, parsed.data.userId);

    const response = NextResponse.json({
      actor,
      demoIdentityMode: true,
      ...getPublicEnvironmentSummary(),
    });

    const isHttps =
      request.url.startsWith("https://") ||
      request.headers.get("x-forwarded-proto") === "https";

    response.cookies.delete(REAL_SESSION_COOKIE);
    response.cookies.set(DEMO_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/",
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const response = NextResponse.json({ actor: null });
    response.cookies.delete(DEMO_SESSION_COOKIE);
    return response;
  } catch (err) {
    return jsonError(err);
  }
}
