import { NextResponse } from "next/server";
import { registerUserService } from "@/lib/auth/auth-service";
import {
  assertSameOriginIfBrowser,
  DEMO_SESSION_COOKIE,
  REAL_SESSION_COOKIE,
} from "@/lib/auth/session";
import { getAppRuntimeContext, jsonError } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const clientIp = getRequestClientKey(request);
    enforceRateLimit({
      scope: "auth-register",
      key: clientIp,
      maxRequests: 10,
      windowMs: 60_000,
    });
    const body = await request.json();
    const { repo, v2 } = await getAppRuntimeContext();

    const result = await registerUserService(repo, v2, body, {
      userAgent: request.headers.get("user-agent"),
      ipAddress: clientIp,
    });

    const response = NextResponse.json(
      {
        actor: result.actor,
        verificationPending: result.verificationPending,
        outboxStatus: result.outboxStatus,
      },
      { status: 201 }
    );
    const isHttps =
      request.url.startsWith("https://") ||
      request.headers.get("x-forwarded-proto") === "https";

    response.cookies.delete(DEMO_SESSION_COOKIE);
    response.cookies.set(REAL_SESSION_COOKIE, result.sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return response;
  } catch (err) {
    return jsonError(err);
  }
}
