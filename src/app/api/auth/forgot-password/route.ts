import { NextResponse } from "next/server";
import { requestPasswordResetService } from "@/lib/auth/auth-service";
import { assertSameOriginIfBrowser } from "@/lib/auth/session";
import { getAppRuntimeContext, jsonError } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const clientIp = getRequestClientKey(request);
    enforceRateLimit({
      scope: "auth-forgot-password",
      key: clientIp,
      maxRequests: 8,
      windowMs: 60_000,
    });
    const body = await request.json();
    const { v2 } = await getAppRuntimeContext();
    const res = await requestPasswordResetService(v2, body, clientIp);
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}
