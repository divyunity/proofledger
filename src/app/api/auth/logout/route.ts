import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { hashOpaqueToken } from "@/lib/auth/password";
import {
  assertSameOriginIfBrowser,
  DEMO_SESSION_COOKIE,
  REAL_SESSION_COOKIE,
  verifySignedSessionToken,
} from "@/lib/auth/session";
import { getAppRuntimeContext, jsonError } from "@/lib/http/api-helpers";

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const { v2 } = await getAppRuntimeContext();
    const store = await cookies();
    const realToken = store.get(REAL_SESSION_COOKIE)?.value;
    if (realToken) {
      const verified = verifySignedSessionToken(realToken);
      if (verified && verified.uid.includes(":")) {
        const [, rawOpaque] = verified.uid.split(":");
        if (rawOpaque) {
          await v2.revokeSessionByTokenHash(hashOpaqueToken(rawOpaque));
        }
      }
    }
    const response = NextResponse.json({ loggedOut: true });
    response.cookies.delete(REAL_SESSION_COOKIE);
    response.cookies.delete(DEMO_SESSION_COOKIE);
    return response;
  } catch (err) {
    return jsonError(err);
  }
}
