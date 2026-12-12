import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashPasswordAsync,
  verifyPasswordAsync,
} from "@/lib/auth/password";
import { createSignedSessionToken } from "@/lib/auth/session";
import { dispatchOutboxEmail } from "@/lib/comms/email-outbox";
import { newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { DomainError, type Role, type SessionActor } from "@/lib/types/domain";
import type { OrganisationProfile } from "@/lib/types/v2";

export const registerSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  displayName: z.string().trim().min(2).max(120),
  role: z.enum(["BUYER", "VENDOR", "REVIEWER"]),
  organisationName: z.string().trim().min(2).max(120).optional(),
  serviceCapabilities: z.array(z.string().trim().min(1)).optional().default([]),
  inviteToken: z.string().trim().optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const resetPasswordRequestSchema = z.object({
  email: z.string().trim().email(),
});

export const resetPasswordConfirmSchema = z.object({
  token: z.string().trim().min(10),
  newPassword: z.string().min(8).max(128),
});

export const inviteMemberSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["BUYER", "VENDOR", "REVIEWER", "ADMIN"]),
});

function roleToOrgKind(role: Role): OrganisationProfile["kind"] {
  if (role === "BUYER") return "BUYER";
  if (role === "VENDOR") return "VENDOR";
  if (role === "REVIEWER") return "QA";
  return "PLATFORM";
}

async function syncSupabaseAuthIfConfigured(
  email: string,
  password: string,
  displayName: string
): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return;
  try {
    const supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
      user_metadata: { displayName },
    });
  } catch {
    // Non-fatal mirror sync if Supabase already holds user or isn't reachable
  }
}

export async function registerUserService(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  rawInput: unknown,
  meta: { userAgent: string | null; ipAddress: string | null }
): Promise<{
  actor: SessionActor;
  sessionToken: string;
  verificationPending: boolean;
  outboxStatus: string;
}> {
  const parsed = registerSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_REGISTRATION", 400, "Invalid registration details.", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;
  const email = input.email.toLowerCase();

  const existing = await v2.getUserAuthRowByEmail(email);
  if (existing) {
    throw new DomainError(
      "EMAIL_ALREADY_REGISTERED",
      409,
      "An account with this email already exists."
    );
  }

  const userId = newId("usr");
  const orgId = newId("org");
  const passwordHash = await hashPasswordAsync(input.password);
  const orgName =
    input.organisationName || `${input.displayName}'s ${input.role} Workspace`;

  const user = await v2.createUserAndOrganisation({
    userId,
    email,
    displayName: input.displayName,
    passwordHash,
    role: input.role,
    organisationId: orgId,
    organisationName: orgName,
    organisationKind: roleToOrgKind(input.role),
    serviceCapabilities: input.serviceCapabilities,
    createNewOrg: true,
  });

  let activeOrgId = user.organisationId;
  let activeRole = user.role;
  if (input.inviteToken) {
    const acceptedInvite = await v2.acceptOrgInvitation(
      hashOpaqueToken(input.inviteToken),
      user.id,
      email
    );
    if (!acceptedInvite) {
      throw new DomainError(
        "INVALID_OR_EXPIRED_INVITE",
        400,
        "The organisation invitation token is invalid, expired, or belongs to a different email."
      );
    }
    activeOrgId = acceptedInvite.organisationId;
    activeRole = acceptedInvite.role;
  }

  await syncSupabaseAuthIfConfigured(email, input.password, input.displayName);

  const { rawToken, tokenHash } = generateOpaqueToken();
  const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await v2.createAuthToken({
    userId: user.id,
    purpose: "EMAIL_VERIFY",
    tokenHash,
    expiresAt: verifyExpires,
  });

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
  const outbox = await v2.enqueueEmailOutbox({
    userId: user.id,
    recipientEmail: email,
    templateKey: "EMAIL_VERIFICATION",
    subject: "Verify your ProofLedger email address",
    bodyText: `Verify your ProofLedger account using this link: ${baseUrl}/verify-email?token=${rawToken}`,
    dedupeKey: `verify_email:${user.id}:${tokenHash.slice(0, 12)}`,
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

  const sessionOpaque = generateOpaqueToken();
  const sessionExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await v2.createUserSession({
    userId: user.id,
    activeOrganisationId: activeOrgId,
    tokenHash: sessionOpaque.tokenHash,
    expiresAt: sessionExpires,
    userAgent: meta.userAgent,
    ipAddress: meta.ipAddress,
  });

  await v2.recordSecurityEvent({
    userId: user.id,
    organisationId: activeOrgId,
    eventType: "USER_REGISTERED",
    severity: "INFO",
    details: { role: activeRole, outboxStatus, joinedViaInvite: Boolean(input.inviteToken) },
    ipAddress: meta.ipAddress,
  });

  const signedSessionToken = createSignedSessionToken(
    `${user.id}:${sessionOpaque.rawToken}`
  );
  const activeOrg = await v2.getOrganisationProfile(activeOrgId);

  return {
    actor: {
      userId: user.id,
      organisationId: activeOrgId,
      role: activeRole,
      email: user.email,
      displayName: user.displayName,
      isDemoWorkspace: Boolean(activeOrg?.isDemoWorkspace),
      authMode: "REAL_SESSION",
      emailVerified: false,
    },
    sessionToken: signedSessionToken,
    verificationPending: true,
    outboxStatus,
  };
}

export async function verifyEmailService(
  v2: V2EcosystemStore,
  rawToken: string,
  ipAddress: string | null = null
): Promise<{ verified: boolean; userId: string }> {
  const tokenHash = hashOpaqueToken(rawToken);
  const userId = await v2.consumeAuthToken(tokenHash, "EMAIL_VERIFY");
  if (!userId) {
    throw new DomainError(
      "INVALID_OR_EXPIRED_TOKEN",
      400,
      "Verification token is invalid or expired."
    );
  }
  await v2.markEmailVerified(userId);
  const user = await v2.getUserAuthProfile(userId);
  await v2.recordSecurityEvent({
    userId,
    organisationId: user?.organisationId ?? null,
    eventType: "EMAIL_VERIFIED",
    severity: "INFO",
    ipAddress,
  });
  return { verified: true, userId };
}

export async function loginUserService(
  v2: V2EcosystemStore,
  rawInput: unknown,
  meta: { userAgent: string | null; ipAddress: string | null }
): Promise<{ actor: SessionActor; sessionToken: string }> {
  const parsed = loginSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_CREDENTIALS", 400, "Valid email and password are required.");
  }
  const { email, password } = parsed.data;
  const authRow = await v2.getUserAuthRowByEmail(email);

  const validPw = await verifyPasswordAsync(password, authRow?.passwordHash ?? null);
  if (!authRow || !validPw) {
    await v2.recordSecurityEvent({
      userId: authRow?.user.id ?? null,
      organisationId: authRow?.user.organisationId ?? null,
      eventType: "LOGIN_FAILED",
      severity: "WARN",
      details: { email },
      ipAddress: meta.ipAddress,
    });
    throw new DomainError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
  }

  if (authRow.user.status === "SUSPENDED") {
    throw new DomainError(
      "ACCOUNT_SUSPENDED",
      403,
      "This account has been suspended by an administrator."
    );
  }
  if (authRow.user.status === "DELETED") {
    throw new DomainError("ACCOUNT_DELETED", 403, "This account has been deleted.");
  }

  const org = await v2.getOrganisationProfile(authRow.user.organisationId);
  if (!org || org.isSuspended) {
    throw new DomainError(
      "ORGANISATION_SUSPENDED",
      403,
      "Organisation workspace is suspended."
    );
  }

  const sessionOpaque = generateOpaqueToken();
  const sessionExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await v2.createUserSession({
    userId: authRow.user.id,
    activeOrganisationId: authRow.user.organisationId,
    tokenHash: sessionOpaque.tokenHash,
    expiresAt: sessionExpires,
    userAgent: meta.userAgent,
    ipAddress: meta.ipAddress,
  });

  await v2.recordSecurityEvent({
    userId: authRow.user.id,
    organisationId: authRow.user.organisationId,
    eventType: "LOGIN_SUCCEEDED",
    severity: "INFO",
    ipAddress: meta.ipAddress,
  });

  return {
    actor: {
      userId: authRow.user.id,
      organisationId: authRow.user.organisationId,
      role: authRow.user.role,
      email: authRow.user.email,
      displayName: authRow.user.displayName,
      isDemoWorkspace: org.isDemoWorkspace,
      authMode: "REAL_SESSION",
      emailVerified: Boolean(authRow.user.emailVerifiedAt),
    },
    sessionToken: createSignedSessionToken(
      `${authRow.user.id}:${sessionOpaque.rawToken}`
    ),
  };
}

export async function requestPasswordResetService(
  v2: V2EcosystemStore,
  rawInput: unknown,
  ipAddress: string | null = null
): Promise<{ requested: true; outboxStatus: string }> {
  const parsed = resetPasswordRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_EMAIL", 400, "Valid email required.");
  }
  const authRow = await v2.getUserAuthRowByEmail(parsed.data.email);
  if (!authRow || authRow.user.status !== "ACTIVE") {
    return { requested: true, outboxStatus: "IGNORED_UNKNOWN" };
  }

  await v2.invalidateUnusedAuthTokens(authRow.user.id, "PASSWORD_RESET");
  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await v2.createAuthToken({
    userId: authRow.user.id,
    purpose: "PASSWORD_RESET",
    tokenHash,
    expiresAt,
  });

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
  const outbox = await v2.enqueueEmailOutbox({
    userId: authRow.user.id,
    recipientEmail: authRow.user.email,
    templateKey: "PASSWORD_RESET",
    subject: "Reset your ProofLedger password",
    bodyText: `Reset your ProofLedger password: ${baseUrl}/reset-password?token=${rawToken}`,
    dedupeKey: `pwd_reset:${authRow.user.id}:${tokenHash.slice(0, 12)}`,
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

  await v2.recordSecurityEvent({
    userId: authRow.user.id,
    organisationId: authRow.user.organisationId,
    eventType: "PASSWORD_RESET_REQUESTED",
    severity: "INFO",
    ipAddress,
  });

  return { requested: true, outboxStatus };
}

export async function confirmPasswordResetService(
  v2: V2EcosystemStore,
  rawInput: unknown,
  ipAddress: string | null = null
): Promise<{ reset: true }> {
  const parsed = resetPasswordConfirmSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_RESET_INPUT", 400, "Valid token and new password required.");
  }
  const userId = await v2.consumeAuthToken(
    hashOpaqueToken(parsed.data.token),
    "PASSWORD_RESET"
  );
  if (!userId) {
    throw new DomainError(
      "INVALID_OR_EXPIRED_TOKEN",
      400,
      "Password reset token invalid or expired."
    );
  }
  const user = await v2.getUserAuthProfile(userId);
  if (!user || user.status !== "ACTIVE") {
    throw new DomainError(
      "ACCOUNT_NOT_ACTIVE",
      403,
      "Account is suspended or deleted and cannot reset password."
    );
  }
  await v2.updateUserPassword(userId, await hashPasswordAsync(parsed.data.newPassword));
  await v2.recordSecurityEvent({
    userId,
    organisationId: user.organisationId,
    eventType: "PASSWORD_RESET_COMPLETED",
    severity: "WARN",
    ipAddress,
  });
  return { reset: true };
}

export async function inviteOrgMemberService(
  v2: V2EcosystemStore,
  actor: SessionActor,
  organisationId: string,
  rawInput: unknown
) {
  if (actor.organisationId !== organisationId && (actor.role !== "ADMIN" || actor.isDemoWorkspace)) {
    throw new DomainError(
      "FORBIDDEN_ORG_INVITE",
      403,
      "Cannot invite members to another organisation."
    );
  }
  if (actor.role === "REVIEWER") {
    throw new DomainError(
      "FORBIDDEN_INVITE_ROLE",
      403,
      "Reviewers cannot invite organisation members."
    );
  }
  const parsed = inviteMemberSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_INVITE", 400, "Valid email and role required.");
  }

  // Prevent privilege escalation to ADMIN by non-ADMIN or Demo actors
  if (parsed.data.role === "ADMIN" && (actor.role !== "ADMIN" || actor.isDemoWorkspace)) {
    throw new DomainError(
      "FORBIDDEN_ADMIN_INVITE",
      403,
      "Only real platform administrators may invite ADMIN accounts."
    );
  }

  if (
    parsed.data.email.trim().toLowerCase() === actor.email.toLowerCase() &&
    parsed.data.role !== actor.role
  ) {
    throw new DomainError(
      "FORBIDDEN_SELF_ROLE_CHANGE",
      403,
      "Cannot alter your own role via organisation invitations."
    );
  }

  const org = await v2.getOrganisationProfile(organisationId);
  if (!org) {
    throw new DomainError("ORGANISATION_NOT_FOUND", 404, "Organisation not found.");
  }
  if (actor.isDemoWorkspace && !org.isDemoWorkspace) {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo users cannot invite members into non-demo organisations."
    );
  }

  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const invitation = await v2.createOrgInvitation({
    organisationId,
    email: parsed.data.email,
    role: parsed.data.role,
    invitedBy: actor.userId,
    tokenHash,
    expiresAt,
  });

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
  const outbox = await v2.enqueueEmailOutbox({
    userId: null,
    recipientEmail: parsed.data.email.toLowerCase(),
    templateKey: "ORG_INVITATION",
    subject: `Invitation to join ${org.name || "ProofLedger Workspace"}`,
    bodyText: `You were invited as ${parsed.data.role}. Accept at: ${baseUrl}/register?invite=${rawToken}`,
    dedupeKey: `org_invite:${invitation.id}`,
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

  await v2.recordSecurityEvent({
    userId: actor.userId,
    organisationId,
    eventType: "ORG_INVITATION_CREATED",
    severity: "INFO",
    details: { invitedEmail: parsed.data.email, role: parsed.data.role, outboxStatus },
  });

  return { invitation, outboxStatus };
}
