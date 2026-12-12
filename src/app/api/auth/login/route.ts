import { NextResponse } from "next/server";
import { loginUserService } from "@/lib/auth/auth-service";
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
      scope: "auth-login",
      key: clientIp,
      maxRequests: 15,
      windowMs: 60_000,
    });
    const body = await request.json();
    const { v2 } = await getAppRuntimeContext();

    const { actor, sessionToken } = await loginUserService(v2, body, {
      userAgent: request.headers.get("user-agent"),
      ipAddress: clientIp,
    });

    const isHttps =
      request.url.startsWith("https://") ||
      request.headers.get("x-forwarded-proto") === "https";

    const response = NextResponse.json({ actor });
    response.cookies.delete(DEMO_SESSION_COOKIE);
    response.cookies.set(REAL_SESSION_COOKIE, sessionToken, {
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
