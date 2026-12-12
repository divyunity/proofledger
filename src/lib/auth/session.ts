import { cookies } from "next/headers";
import { hashOpaqueToken } from "@/lib/auth/password";
import { getSessionSecret, isDemoRoleSwitchAllowed } from "@/lib/config/env";
import { signHmacSha256, verifyHmacSha256 } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import { getDefaultV2Store, type V2EcosystemStore } from "@/lib/db/v2-store";
import {
  DomainError,
  type ContractMemberRecord,
  type ContractRecord,
  type Role,
  type SessionActor,
  type UserRecord,
} from "@/lib/types/domain";

export const DEMO_SESSION_COOKIE = "proofledger_demo_session";
export const REAL_SESSION_COOKIE = "proofledger_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

interface SessionTokenPayload {
  uid: string;
  iat: number;
  exp: number;
}

export function createSignedSessionToken(
  userId: string,
  secret: string = getSessionSecret(),
  nowMs: number = Date.now()
): string {
  const payload: SessionTokenPayload = {
    uid: userId,
    iat: nowMs,
    exp: nowMs + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signHmacSha256(secret, encoded);
  return `${encoded}.${sig}`;
}

export function verifySignedSessionToken(
  token: string,
  secret: string = getSessionSecret(),
  nowMs: number = Date.now()
): SessionTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  if (!verifyHmacSha256(secret, encoded, sig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as SessionTokenPayload;
    if (!parsed.uid || typeof parsed.exp !== "number" || parsed.exp < nowMs) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function resolveActorFromToken(
  repo: ProofLedgerRepository,
  token: string | undefined | null
): Promise<SessionActor | null> {
  if (!token) return null;
  const verified = verifySignedSessionToken(token);
  if (!verified) return null;
  const user = await repo.getUserById(verified.uid);
  if (!user) return null;
  const org = await repo.getOrganisationById(user.organisationId);
  if (!org) return null;
  return {
    userId: user.id,
    organisationId: user.organisationId,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
    isDemoWorkspace: org.isDemoWorkspace,
  };
}

export async function getSessionActor(
  repo: ProofLedgerRepository,
  v2Override?: V2EcosystemStore
): Promise<SessionActor | null> {
  const store = await cookies();

  // 1. Real authenticated session cookie MUST NOT silently fall back to demo cookie
  // if invalid, expired, revoked, or suspended.
  const realToken = store.get(REAL_SESSION_COOKIE)?.value;
  if (realToken) {
    const verified = verifySignedSessionToken(realToken);
    if (!verified || !verified.uid.includes(":")) {
      return null;
    }
    const [userId, rawOpaque] = verified.uid.split(":");
    if (!userId || !rawOpaque) {
      return null;
    }
    const v2 = v2Override ?? (await getDefaultV2Store());
    const active = await v2.resolveActiveSessionByTokenHash(hashOpaqueToken(rawOpaque));
    if (!active || active.user.id !== userId) {
      return null;
    }
    return {
      userId: active.user.id,
      organisationId: active.activeOrganisation.id,
      role: active.memberRole,
      email: active.user.email,
      displayName: active.user.displayName,
      isDemoWorkspace: active.activeOrganisation.isDemoWorkspace,
      authMode: "REAL_SESSION",
      emailVerified: Boolean(active.user.emailVerifiedAt),
      sessionId: active.sessionId,
    };
  }

  // 2. Isolated Demo Identity Mode fallback when no real session cookie is present
  if (!isDemoRoleSwitchAllowed()) {
    return null;
  }
  const demoToken = store.get(DEMO_SESSION_COOKIE)?.value;
  const demoActor = await resolveActorFromToken(repo, demoToken);
  if (demoActor && demoActor.isDemoWorkspace) {
    const v2 = v2Override ?? (await getDefaultV2Store());
    const profile = await v2.getUserAuthProfile(demoActor.userId);
    if (profile && profile.status !== "ACTIVE") {
      return null;
    }
    return {
      ...demoActor,
      authMode: "DEMO_SESSION",
      emailVerified: true,
    };
  }
  return null;
}

export async function requireSessionActor(
  repo: ProofLedgerRepository,
  v2Override?: V2EcosystemStore
): Promise<SessionActor> {
  const actor = await getSessionActor(repo, v2Override);
  if (!actor) {
    throw new DomainError(
      "UNAUTHENTICATED",
      401,
      "Authentication required. Select a Demo Workspace role or provide a valid signed session."
    );
  }
  return actor;
}

export async function switchDemoSession(
  repo: ProofLedgerRepository,
  requestedUserId: string
): Promise<{ actor: SessionActor; token: string }> {
  if (!isDemoRoleSwitchAllowed()) {
    throw new DomainError(
      "DEMO_SWITCH_DISABLED",
      403,
      "Demo role switching is disabled in this environment."
    );
  }
  const user = await repo.getUserById(requestedUserId);
  if (!user) {
    throw new DomainError("DEMO_USER_NOT_FOUND", 404, "Requested demo user does not exist.");
  }
  const org = await repo.getOrganisationById(user.organisationId);
  if (!org || !org.isDemoWorkspace) {
    throw new DomainError(
      "DEMO_WORKSPACE_ONLY",
      403,
      "Role switching is strictly restricted to isolated synthetic demo workspace accounts."
    );
  }
  const token = createSignedSessionToken(user.id);
  return {
    actor: {
      userId: user.id,
      organisationId: user.organisationId,
      role: user.role,
      email: user.email,
      displayName: user.displayName,
      isDemoWorkspace: true,
    },
    token,
  };
}

export function assertSameOriginIfBrowser(request: Request): void {
  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new DomainError(
      "CSRF_CROSS_SITE_BLOCKED",
      403,
      "Cross-site state-changing request blocked."
    );
  }
  const origin = request.headers.get("origin");
  if (!origin) return;
  const host = request.headers.get("host");
  if (!host) return;
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host !== host) {
      throw new DomainError(
        "CSRF_ORIGIN_MISMATCH",
        403,
        "Cross-origin state-changing request blocked."
      );
    }
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw new DomainError("INVALID_ORIGIN", 403, "Invalid request Origin header.");
  }
}

export function assertContractAccess(
  actor: SessionActor | UserRecord,
  contract: ContractRecord,
  allowedRoles?: Role[],
  contractMembers?: ContractMemberRecord[]
): void {
  const userId = "userId" in actor ? actor.userId : actor.id;
  const orgId = actor.organisationId;
  const role = actor.role;
  const isDemoActor =
    "isDemoWorkspace" in actor ? Boolean(actor.isDemoWorkspace) : false;

  // Enforce strict Demo vs real Sandbox tenant isolation, even for Demo Admin
  if (isDemoActor && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo Identity accounts cannot access non-demo sandbox contracts."
    );
  }

  if (allowedRoles && !allowedRoles.includes(role)) {
    throw new DomainError(
      "FORBIDDEN_ROLE",
      403,
      `Role ${role} is not authorised to perform this action.`
    );
  }

  if (role === "ADMIN") {
    return;
  }

  const isExplicitMember = Boolean(
    contractMembers?.some((m) => m.userId === userId && m.role === role)
  );
  const isBuyerMatch =
    role === "BUYER" &&
    (contract.buyerId === userId || contract.buyerOrgId === orgId || isExplicitMember);
  const isVendorMatch =
    role === "VENDOR" &&
    (contract.vendorId === userId || contract.vendorOrgId === orgId || isExplicitMember);
  const isReviewerMatch =
    role === "REVIEWER" && (contract.reviewerId === userId || isExplicitMember);

  if (!isBuyerMatch && !isVendorMatch && !isReviewerMatch) {
    throw new DomainError(
      "FORBIDDEN_CONTRACT_ACCESS",
      403,
      "User organisation or role is not assigned to this contract."
    );
  }
}
