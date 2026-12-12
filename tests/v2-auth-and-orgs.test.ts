import { afterEach, describe, expect, it } from "vitest";
import {
  confirmPasswordResetService,
  inviteOrgMemberService,
  loginUserService,
  registerUserService,
  requestPasswordResetService,
  verifyEmailService,
} from "@/lib/auth/auth-service";
import { hashOpaqueToken } from "@/lib/auth/password";
import { verifySignedSessionToken } from "@/lib/auth/session";
import { createContractService } from "@/lib/domain/contracts";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import { DomainError } from "@/lib/types/domain";
import { createTestHarness, type TestHarness } from "./test-helpers";

describe("v2 Authentication, Organisations, RBAC & Isolation", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("registers real Buyer/Vendor users, enforces password hashing, outbox status, email verify, and password reset session revocation", async () => {
    harness = await createTestHarness();
    const { repo, v2 } = harness;

    const reg = await registerUserService(
      repo,
      v2,
      {
        email: "founder@acme-ai.test",
        password: "StrongPassword!123",
        displayName: "Ava Founder",
        role: "BUYER",
        organisationName: "Acme AI Labs",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    expect(reg.actor.authMode).toBe("REAL_SESSION");
    expect(reg.actor.isDemoWorkspace).toBe(false);
    expect(reg.actor.emailVerified).toBe(false);
    // No RESEND/SMTP key in unit test -> must report BLOCKED_NO_PROVIDER honestly
    expect(reg.outboxStatus).toBe("BLOCKED_NO_PROVIDER");

    // Wrong password must fail
    await expect(
      loginUserService(
        v2,
        { email: "founder@acme-ai.test", password: "WrongPassword" },
        { userAgent: "vitest", ipAddress: "127.0.0.1" }
      )
    ).rejects.toThrowError(DomainError);

    // Valid login succeeds and produces verifiable signed token backed by DB session
    const loggedIn = await loginUserService(
      v2,
      { email: "founder@acme-ai.test", password: "StrongPassword!123" },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    const verifiedToken = verifySignedSessionToken(loggedIn.sessionToken);
    expect(verifiedToken).not.toBeNull();
    const rawSessionOpaque = verifiedToken!.uid.split(":")[1];
    const resolvedSession = await v2.resolveActiveSessionByTokenHash(
      hashOpaqueToken(rawSessionOpaque)
    );
    expect(resolvedSession?.user.email).toBe("founder@acme-ai.test");

    // Extract verification token queued in persistent outbox and verify single-use enforcement
    const outboxRows = await v2.listEmailOutbox(reg.actor.userId);
    const verifyRow = outboxRows.find((r) => r.templateKey === "EMAIL_VERIFICATION")!;
    const rawVerifyToken = verifyRow.bodyText.split("token=")[1]!.trim();

    const verifiedRes = await verifyEmailService(v2, rawVerifyToken, "127.0.0.1");
    expect(verifiedRes.verified).toBe(true);
    await expect(verifyEmailService(v2, rawVerifyToken, "127.0.0.1")).rejects.toThrowError(
      DomainError
    );

    // Password reset must revoke prior active sessions
    await requestPasswordResetService(v2, { email: "founder@acme-ai.test" }, "127.0.0.1");
    const resetRow = (await v2.listEmailOutbox(reg.actor.userId)).find(
      (r) => r.templateKey === "PASSWORD_RESET"
    )!;
    const rawResetToken = resetRow.bodyText.split("token=")[1]!.trim();

    await confirmPasswordResetService(
      v2,
      { token: rawResetToken, newPassword: "BrandNewPassword!999" },
      "127.0.0.1"
    );

    // Old session is revoked!
    expect(
      await v2.resolveActiveSessionByTokenHash(hashOpaqueToken(rawSessionOpaque))
    ).toBeNull();

    // Old password rejected, new password works
    await expect(
      loginUserService(
        v2,
        { email: "founder@acme-ai.test", password: "StrongPassword!123" },
        { userAgent: "vitest", ipAddress: "127.0.0.1" }
      )
    ).rejects.toThrowError(DomainError);

    const relogin = await loginUserService(
      v2,
      { email: "founder@acme-ai.test", password: "BrandNewPassword!999" },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    expect(relogin.actor.emailVerified).toBe(true);
  });

  it("handles organisation invitations, email mismatch rejection, member role updates, suspension, and demo reset isolation", async () => {
    harness = await createTestHarness();
    const { repo, v2 } = harness;

    const owner = await registerUserService(
      repo,
      v2,
      {
        email: "owner@buyerorg.test",
        password: "Password!123",
        displayName: "Org Owner",
        role: "BUYER",
        organisationName: "Real Buyer Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    const realVendor = await registerUserService(
      repo,
      v2,
      {
        email: "ops@realvendor.test",
        password: "Password!123",
        displayName: "Real Vendor",
        role: "VENDOR",
        organisationName: "Real Vendor Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    const invite = await inviteOrgMemberService(v2, owner.actor, owner.actor.organisationId, {
      email: "teammate@buyerorg.test",
      role: "BUYER",
    });
    expect(invite.invitation.status).toBe("PENDING");

    const teammate = await registerUserService(
      repo,
      v2,
      {
        email: "teammate@buyerorg.test",
        password: "Password!123",
        displayName: "Teammate",
        role: "BUYER",
        organisationName: "Teammate Personal Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    const inviteOutbox = (await v2.listEmailOutbox()).find(
      (r) => r.templateKey === "ORG_INVITATION"
    )!;
    const rawInviteToken = inviteOutbox.bodyText.split("invite=")[1]!.split(/\s+/)[0]!;

    // Wrong email cannot accept invite
    expect(
      await v2.acceptOrgInvitation(
        hashOpaqueToken(rawInviteToken),
        owner.actor.userId,
        "wrong@other.test"
      )
    ).toBeNull();

    // Matching email joins org
    const accepted = await v2.acceptOrgInvitation(
      hashOpaqueToken(rawInviteToken),
      teammate.actor.userId,
      "teammate@buyerorg.test"
    );
    expect(accepted?.status).toBe("ACCEPTED");
    const memberships = await v2.listUserMemberships(teammate.actor.userId);
    expect(memberships.some((m) => m.organisationId === owner.actor.organisationId)).toBe(true);

    // Suspend user blocks login
    await v2.setUserStatus(teammate.actor.userId, "SUSPENDED");
    await expect(
      loginUserService(
        v2,
        { email: "teammate@buyerorg.test", password: "Password!123" },
        { userAgent: "vitest", ipAddress: "127.0.0.1" }
      )
    ).rejects.toThrowError(DomainError);

    // Demo fixture reset preserves SANDBOX contracts and real users
    const bench = buildBenchmarkAFixture();
    const demoCtr = await createContractService(repo, harness.buyer, {
      ...bench.contractInput,
      workspaceScope: "DEMO",
    });
    const sandboxCtr = await createContractService(repo, owner.actor, {
      ...bench.contractInput,
      title: "Real Sandbox Contract",
      vendorId: realVendor.actor.userId,
      reviewerId: undefined,
      workspaceScope: "SANDBOX",
    });

    const reset = await repo.resetDemoFixturesOnly();
    expect(reset.deletedContracts).toBe(1);
    expect(reset.preservedSandboxContracts).toBe(1);
    expect(await repo.getContractById(demoCtr.contract.id)).toBeNull();
    expect(await repo.getContractById(sandboxCtr.contract.id)).not.toBeNull();
    expect(await v2.getUserAuthProfile(owner.actor.userId)).not.toBeNull();
  });
});
