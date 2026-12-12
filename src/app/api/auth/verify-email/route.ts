import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyEmailService } from "@/lib/auth/auth-service";
import { generateOpaqueToken } from "@/lib/auth/password";
import { assertSameOriginIfBrowser } from "@/lib/auth/session";
import { dispatchOutboxEmail } from "@/lib/comms/email-outbox";
import {
  getAppRuntimeContext,
  jsonError,
  requireAuthenticatedContext,
} from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { DomainError } from "@/lib/types/domain";

const schema = z.object({ token: z.string().trim().min(10) });

export async function POST(request: Request) {
  try {
    assertSameOriginIfBrowser(request);
    const clientIp = getRequestClientKey(request);
    enforceRateLimit({
      scope: "auth-verify-email",
      key: clientIp,
      maxRequests: 15,
      windowMs: 60_000,
    });
    const body = await request.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_TOKEN", message: "Verification token is required." } },
        { status: 400 }
      );
    }
    const { v2 } = await getAppRuntimeContext();
    const res = await verifyEmailService(v2, parsed.data.token, clientIp);
    return NextResponse.json(res);
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { actor, v2 } = await requireAuthenticatedContext(request, true);
    if (actor.isDemoWorkspace) {
      throw new DomainError(
        "DEMO_ACCOUNT_PROTECTED",
        403,
        "Demo workspace accounts do not use email verification."
      );
    }
    enforceRateLimit({
      scope: "auth-resend-verify-email",
      key: `${actor.userId}:${getRequestClientKey(request)}`,
      maxRequests: 5,
      windowMs: 300_000,
    });
    const profile = await v2.getUserAuthProfile(actor.userId);
    if (!profile) {
      throw new DomainError("USER_NOT_FOUND", 404, "User profile not found.");
    }
    if (profile.emailVerifiedAt) {
      return NextResponse.json({ alreadyVerified: true });
    }
    await v2.invalidateUnusedAuthTokens(actor.userId, "EMAIL_VERIFY");
    const { rawToken, tokenHash } = generateOpaqueToken();
    await v2.createAuthToken({
      userId: actor.userId,
      purpose: "EMAIL_VERIFY",
      tokenHash,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
    const outbox = await v2.enqueueEmailOutbox({
      userId: actor.userId,
      recipientEmail: profile.email,
      templateKey: "EMAIL_VERIFICATION_RESEND",
      subject: "Verify your ProofLedger email address",
      bodyText: `Welcome back ${profile.displayName}. Verify your email at ${baseUrl}/verify-email?token=${encodeURIComponent(rawToken)}`,
      dedupeKey: `verify-resend:${actor.userId}:${tokenHash.slice(0, 12)}`,
    });
    let outboxStatus = "PENDING";
    if (outbox) {
      const res = await dispatchOutboxEmail(outbox);
      await v2.updateEmailOutboxStatus({
        id: outbox.id,
        status: res.status,
        provider: res.provider,
        providerMessageId: res.providerMessageId,
        error: res.error,
      });
      outboxStatus = res.status;
    }
    return NextResponse.json({
      sent: true,
      outboxStatus,
    });
  } catch (err) {
    return jsonError(err);
  }
}
