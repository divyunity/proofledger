import { NextResponse } from "next/server";
import { confirmPasswordResetService } from "@/lib/auth/auth-service";
import { assertSameOriginIfBrowser } from "@/lib/auth/session";
import { getAppRuntimeContext, jsonError } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const clientIp = getRequestClientKey(request);
    enforceRateLimit({
      scope: "auth-reset-password",
      key: clientIp,
      maxRequests: 10,
      windowMs: 60_000,
    });
    const body = await request.json();
    const { v2 } = await getAppRuntimeContext();
    const res = await confirmPasswordResetService(v2, body, clientIp);
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}
