import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inviteOrgMemberService,
  loginUserService,
  registerUserService,
} from "@/lib/auth/auth-service";
import { hashOpaqueToken } from "@/lib/auth/password";
import {
  createSignedSessionToken,
  getSessionActor,
} from "@/lib/auth/session";
import { getDefaultRepository } from "@/lib/db/sqlite-repository";
import { getDefaultV2Store } from "@/lib/db/v2-store";
import { createContractService } from "@/lib/domain/contracts";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import {
  createFinancialAdjustmentService,
  issueSettlementRefundService,
} from "@/lib/payments/refunds-and-connect";
import {
  approveSettlementService,
  authorizeContractService,
  captureSettlementService,
  createSettlementSnapshotService,
} from "@/lib/payments/settlement";
import {
  LocalPrivateStorage,
  resolvePrivateStorage,
  sanitizeStorageKey,
} from "@/lib/storage/private-storage";
import { DomainError } from "@/lib/types/domain";
import { escapeCsvCell } from "@/lib/utils";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";
import { createTestHarness, type TestHarness } from "./test-helpers";

const mockCookieMap = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mockCookieMap.get(name);
      return value ? { name, value } : undefined;
    },
  }),
}));

import { GET as getAdminUsers } from "@/app/api/admin/users/route";
import { GET as getAnalytics } from "@/app/api/analytics/route";
import { GET as getConnect } from "@/app/api/connect/route";
import { GET as downloadDataset } from "@/app/api/contracts/[id]/download/route";
import { PATCH as patchOrgMembers } from "@/app/api/orgs/members/route";

describe("Security & Authorization Regression Suite", () => {
  let harness: TestHarness | null = null;
  let routeTmpDir: string | null = null;
  let prevSim: string | undefined;

  beforeEach(() => {
    prevSim = process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    mockCookieMap.clear();
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    if (routeTmpDir) {
      const db = (globalThis as Record<string, unknown>).__proofledgerSqliteDb as
        | import("better-sqlite3").Database
        | undefined;
      try {
        db?.close();
      } catch {
        // ignore
      }
      (globalThis as Record<string, unknown>).__proofledgerSqliteDb = undefined;
      (globalThis as Record<string, unknown>).__proofledgerSqlitePath = undefined;
      fs.rmSync(routeTmpDir, { recursive: true, force: true });
      routeTmpDir = null;
    }
    if (prevSim === undefined) {
      delete process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR;
    } else {
      process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = prevSim;
    }
    mockCookieMap.clear();
  });

  function setupIsolatedRouteDb() {
    routeTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "proofledger-sec-"));
    process.env.PROOFLEDGER_DB_PATH = path.join(routeTmpDir, "sec.sqlite");
    process.env.PROOFLEDGER_STORAGE_DIR = path.join(routeTmpDir, "storage");
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    process.env.PROOFLEDGER_SIMULATOR_WEBHOOK_SECRET = "whsec_sec_test_secret";
    process.env.ALLOW_DEMO_MODE = "true";
    (globalThis as Record<string, unknown>).__proofledgerSqliteDb = undefined;
    (globalThis as Record<string, unknown>).__proofledgerSqlitePath = undefined;
  }

  it("blocks ADMIN self-escalation via org invitations and blocks REVIEWER invites", async () => {
    harness = await createTestHarness();
    const { repo, v2 } = harness;
    const owner = await registerUserService(
      repo,
      v2,
      {
        email: "sec-buyer@org.test",
        password: "StrongPassword!123",
        displayName: "Sec Buyer",
        role: "BUYER",
        organisationName: "Sec Buyer Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    await expect(
      inviteOrgMemberService(v2, owner.actor, owner.actor.organisationId, {
        email: "evil-admin@org.test",
        role: "ADMIN",
      })
    ).rejects.toThrowError(DomainError);

    // Demo Admin cannot invite real/platform ADMIN on non-demo org either
    await expect(
      inviteOrgMemberService(v2, harness.admin, owner.actor.organisationId, {
        email: "cross-admin@org.test",
        role: "BUYER",
      })
    ).rejects.toThrowError(/another organisation|Demo Workspace/i);

    const reviewerUser = await registerUserService(
      repo,
      v2,
      {
        email: "sec-reviewer@org.test",
        password: "StrongPassword!123",
        displayName: "Sec Reviewer",
        role: "REVIEWER",
        organisationName: "Sec QA Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    await expect(
      inviteOrgMemberService(v2, reviewerUser.actor, reviewerUser.actor.organisationId, {
        email: "peer@org.test",
        role: "BUYER",
      })
    ).rejects.toThrowError(/Reviewers cannot invite/i);
  });

  it("prevents horizontal & self-role privilege escalation on PATCH /api/orgs/members", async () => {
    setupIsolatedRouteDb();
    const repo = await getDefaultRepository();
    const v2 = await getDefaultV2Store();

    const buyer = await registerUserService(
      repo,
      v2,
      {
        email: "member-buyer@org.test",
        password: "StrongPassword!123",
        displayName: "Member Buyer",
        role: "BUYER",
        organisationName: "Member Escalation Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    const second = await registerUserService(
      repo,
      v2,
      {
        email: "member-vendor@org.test",
        password: "StrongPassword!123",
        displayName: "Member Vendor",
        role: "VENDOR",
        organisationName: "Second Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    const login = await loginUserService(
      v2,
      { email: "member-buyer@org.test", password: "StrongPassword!123" },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    mockCookieMap.set("proofledger_session", login.sessionToken);

    // Self-role modification by non-admin denied
    const selfChangeRes = await patchOrgMembers(
      new Request("http://localhost:3000/api/orgs/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: buyer.actor.userId,
          role: "VENDOR",
          isActive: true,
        }),
      })
    );
    expect(selfChangeRes.status).toBe(403);

    // Granting ADMIN by non-admin denied
    const grantAdminRes = await patchOrgMembers(
      new Request("http://localhost:3000/api/orgs/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: second.actor.userId,
          role: "ADMIN",
          isActive: true,
        }),
      })
    );
    expect(grantAdminRes.status).toBe(403);
  });

  it("isolates Demo Admin from real users & redacts sensitive email outbox tokens", async () => {
    setupIsolatedRouteDb();
    const repo = await getDefaultRepository();
    const v2 = await getDefaultV2Store();

    await registerUserService(
      repo,
      v2,
      {
        email: "private-buyer@secretcorp.test",
        password: "StrongPassword!123",
        displayName: "Private Buyer",
        role: "BUYER",
        organisationName: "Secret Corp",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    mockCookieMap.set(
      "proofledger_demo_session",
      createSignedSessionToken("usr-admin-demo")
    );
    const adminRes = await getAdminUsers(
      new Request("http://localhost:3000/api/admin/users")
    );
    expect(adminRes.status).toBe(200);
    const json = await adminRes.json();
    const emailsReturned = (json.users as Array<{ email: string }>).map((u) => u.email);
    expect(emailsReturned).not.toContain("private-buyer@secretcorp.test");
    for (const msg of json.emailOutbox as Array<{ bodyText: string }>) {
      expect(msg.bodyText).not.toMatch(/token=tok_[A-Za-z0-9_-]{8,}/);
      expect(msg.bodyText).not.toMatch(/invite=inv_[A-Za-z0-9_-]{8,}/);
    }
  });

  it("blocks suspended real session without silently falling back to demo cookie", async () => {
    setupIsolatedRouteDb();
    const repo = await getDefaultRepository();
    const v2 = await getDefaultV2Store();

    const reg = await registerUserService(
      repo,
      v2,
      {
        email: "suspend-check@org.test",
        password: "StrongPassword!123",
        displayName: "Suspend Check",
        role: "BUYER",
        organisationName: "Suspend Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    await v2.setUserStatus(reg.actor.userId, "SUSPENDED");

    // Set BOTH real cookie and demo cookie
    mockCookieMap.set("proofledger_session", reg.sessionToken);
    mockCookieMap.set(
      "proofledger_demo_session",
      createSignedSessionToken("usr-buyer-demo")
    );

    const resolved = await getSessionActor(repo);
    expect(resolved).toBeNull();
  });

  it("enforces cross-tenant BOLA on GET /api/connect and POST /api/refunds adjustments", async () => {
    setupIsolatedRouteDb();
    const repo = await getDefaultRepository();
    const v2 = await getDefaultV2Store();
    const storage = resolvePrivateStorage();

    const realVendor1 = await registerUserService(
      repo,
      v2,
      {
        email: "v1@vendor.test",
        password: "StrongPassword!123",
        displayName: "Vendor One",
        role: "VENDOR",
        organisationName: "Vendor One Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    const outsiderBuyer = await registerUserService(
      repo,
      v2,
      {
        email: "outsider-connect@buyer.test",
        password: "StrongPassword!123",
        displayName: "Outsider Connect",
        role: "BUYER",
        organisationName: "Outsider Connect Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );

    const realBuyerOther = await registerUserService(
      repo,
      v2,
      {
        email: "b1@realorg.test",
        password: "StrongPassword!123",
        displayName: "Buyer One",
        role: "BUYER",
        organisationName: "Buyer One Org",
      },
      { userAgent: "vitest", ipAddress: "127.0.0.1" }
    );
    const benchBola = buildBenchmarkAFixture();
    const { contract: secretCtr } = await createContractService(
      repo,
      realBuyerOther.actor,
      {
        ...benchBola.contractInput,
        vendorId: realVendor1.actor.userId,
        reviewerId: undefined,
        workspaceScope: "SANDBOX",
      }
    );
    const { LocalSandboxSimulatorGateway } = await import("@/lib/payments/gateway");
    const gateway = new LocalSandboxSimulatorGateway(repo, "whsec_sec_test_secret");
    await authorizeContractService(repo, gateway, realBuyerOther.actor, secretCtr.id, {
      confirmInSimulator: true,
    });
    await submitDatasetService(repo, storage, realVendor1.actor, {
      contractId: secretCtr.id,
      fileName: benchBola.submissionFileName,
      content: benchBola.submissionJson,
    });
    await runVerificationService(repo, realBuyerOther.actor, secretCtr.id);
    const secretSnap = await createSettlementSnapshotService(
      repo,
      storage,
      realBuyerOther.actor,
      secretCtr.id
    );

    await v2.recordConnectTransferOrPayout({
      vendorOrgId: realVendor1.actor.organisationId,
      contractId: secretCtr.id,
      settlementId: secretSnap.id,
      stripeConnectAccountId: "acct_secret_vendor1",
      grossAmountMinor: 1000,
      platformFeeMinor: 25,
      netAmountMinor: 975,
      currency: "usd",
      status: "BLOCKED_NOT_ELIGIBLE",
      stripeTransferId: null,
      stripePayoutId: null,
      errorMessage: "Test isolation row",
    });

    mockCookieMap.set("proofledger_session", outsiderBuyer.sessionToken);
    const connectRes = await getConnect(
      new Request("http://localhost:3000/api/connect")
    );
    expect(connectRes.status).toBe(200);
    const connectJson = await connectRes.json();
    expect(connectJson.transfers).toEqual([]);

    // Now test adjustment/refund cross-org access directly
    const demoBuyerUser = (await repo.getUserById("usr-buyer-demo"))!;
    const demoVendorUser = (await repo.getUserById("usr-vendor-demo"))!;
    const buyerActor = {
      userId: demoBuyerUser.id,
      organisationId: demoBuyerUser.organisationId,
      role: "BUYER" as const,
      email: demoBuyerUser.email,
      displayName: demoBuyerUser.displayName,
      isDemoWorkspace: true,
    };
    const vendorActor = {
      userId: demoVendorUser.id,
      organisationId: demoVendorUser.organisationId,
      role: "VENDOR" as const,
      email: demoVendorUser.email,
      displayName: demoVendorUser.displayName,
      isDemoWorkspace: true,
    };
    const bench = buildBenchmarkAFixture();
    const { contract } = await createContractService(repo, buyerActor, bench.contractInput);
    await authorizeContractService(repo, gateway, buyerActor, contract.id, {
      confirmInSimulator: true,
    });
    await submitDatasetService(repo, storage, vendorActor, {
      contractId: contract.id,
      fileName: bench.submissionFileName,
      content: bench.submissionJson,
    });
    await runVerificationService(repo, buyerActor, contract.id);
    const snap = await createSettlementSnapshotService(repo, storage, buyerActor, contract.id);
    await approveSettlementService(repo, storage, buyerActor, snap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyerActor, snap.id);

    await expect(
      createFinancialAdjustmentService(repo, v2, outsiderBuyer.actor, {
        settlementId: snap.id,
        kind: "CREDIT_ADJUSTMENT",
        amountMinor: 50,
        reason: "Unauthorized cross-org adjustment attempt",
      })
    ).rejects.toThrowError(/does not own|outside|not permit/i);

    await expect(
      issueSettlementRefundService(repo, v2, outsiderBuyer.actor, {
        settlementId: snap.id,
        amountMinor: 100,
        reason: "Unauthorized cross-org refund attempt",
      })
    ).rejects.toThrowError(/does not own|outside|not permit/i);

    // Check CSV export sanitization across both /api/analytics?format=csv and /download?format=csv
    const maliciousFormula = escapeCsvCell("=CMD|' /C calc'!A0");
    expect(maliciousFormula).toBe('"\'=CMD|\' /C calc\'!A0"');
    expect(escapeCsvCell("+123")).toBe('"\'+123"');
    expect(escapeCsvCell("-456")).toBe('"\'-456"');
    expect(escapeCsvCell("@SUM(A1:A2)")).toBe('"\'@SUM(A1:A2)"');

    const formulaCtr = await createContractService(repo, buyerActor, {
      ...bench.contractInput,
      unitPriceMinor: 100,
      title: "=HYPERLINK(\"https://evil.example\",\"Click\")",
    });
    await authorizeContractService(repo, gateway, buyerActor, formulaCtr.contract.id, {
      confirmInSimulator: true,
    });
    await submitDatasetService(repo, storage, vendorActor, {
      contractId: formulaCtr.contract.id,
      fileName: "formula.json",
      content: JSON.stringify([
        {
          record_id: "+rec001",
          source_id: "item-001",
          label: "SENTIMENT_NEGATIVE",
          confidence: 0.99,
        },
      ]),
    });
    await runVerificationService(repo, buyerActor, formulaCtr.contract.id);
    const fSnap = await createSettlementSnapshotService(
      repo,
      storage,
      buyerActor,
      formulaCtr.contract.id
    );
    await approveSettlementService(repo, storage, buyerActor, fSnap.id, {
      acknowledgeUnresolved: true,
    });
    await captureSettlementService(repo, storage, gateway, buyerActor, fSnap.id);

    mockCookieMap.clear();
    mockCookieMap.set(
      "proofledger_demo_session",
      createSignedSessionToken("usr-buyer-demo")
    );
    const analyticsCsvRes = await getAnalytics(
      new Request("http://localhost:3000/api/analytics?format=csv")
    );
    expect(analyticsCsvRes.status).toBe(200);
    const analyticsCsvText = await analyticsCsvRes.text();
    expect(analyticsCsvText).toContain('"\'=HYPERLINK(');

    const downloadCsvRes = await downloadDataset(
      new NextRequest(
        `http://localhost:3000/api/contracts/${formulaCtr.contract.id}/download?format=csv`
      ),
      { params: Promise.resolve({ id: formulaCtr.contract.id }) }
    );
    expect(downloadCsvRes.status).toBe(200);
    const downloadCsvText = await downloadCsvRes.text();
    expect(downloadCsvText).toContain('"\'+rec001"');

    // Keep unused import check clean
    expect(typeof hashOpaqueToken).toBe("function");
  });

  it("blocks path traversal, root escape, null bytes, and fail-closed storage configuration", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proofledger-path-"));
    try {
      const storage = new LocalPrivateStorage(tmp);
      expect(() => sanitizeStorageKey("../etc/passwd")).toThrowError(/Invalid storage key/i);
      expect(() => sanitizeStorageKey(".")).toThrowError(/Invalid storage key/i);
      expect(() => sanitizeStorageKey("a\0b.json")).toThrowError(/Invalid storage key/);

      expect(() => storage.putObject("../escape.txt", Buffer.from("x"))).toThrowError(
        /Invalid storage key/i
      );
      expect(() => storage.getObject(".")).toThrowError(/Invalid storage key/i);

      // Fail closed on partial Supabase env
      expect(() =>
        resolvePrivateStorage({
          NODE_ENV: "development",
          NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        })
      ).toThrowError(/Partial Supabase storage configuration/);

      // Fail closed on Vercel without Supabase storage
      expect(() =>
        resolvePrivateStorage({
          NODE_ENV: "production",
          VERCEL: "1",
        })
      ).toThrowError(/Supabase private storage credentials are required/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
