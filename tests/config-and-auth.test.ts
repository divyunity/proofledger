import { afterEach, describe, expect, it } from "vitest";
import {
  assertContractAccess,
  createSignedSessionToken,
  resolveActorFromToken,
  switchDemoSession,
  verifySignedSessionToken,
} from "@/lib/auth/session";
import {
  assertPersistentRuntimeSafe,
  resolvePaymentRuntimeConfig,
} from "@/lib/config/env";
import { createContractService } from "@/lib/domain/contracts";
import { buildBenchmarkAFixture } from "@/lib/fixtures/datasets";
import { DomainError } from "@/lib/types/domain";
import { createTestHarness, type TestHarness } from "./test-helpers";

describe("Configuration fail-closed guarantees & signed demo sessions", () => {
  let harness: TestHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("rejects partial Stripe configuration and never falls back silently to simulator", () => {
    const cfg1 = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_test_12345",
      ENABLE_LOCAL_PAYMENT_SIMULATOR: "true",
    });
    expect(cfg1.mode).toBe("CONFIGURATION_ERROR");
    expect(cfg1.configurationError).toContain("Partial Stripe configuration");

    const cfg2 = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_test_12345",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_12345",
      ENABLE_LOCAL_PAYMENT_SIMULATOR: "true",
    });
    expect(cfg2.mode).toBe("CONFIGURATION_ERROR");
    expect(cfg2.configurationError).toContain("STRIPE_WEBHOOK_SECRET");
  });

  it("rejects live-mode Stripe credentials and invalid key formats", () => {
    const liveCfg = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_live_secret",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_pub",
      STRIPE_WEBHOOK_SECRET: "whsec_123",
    });
    expect(liveCfg.mode).toBe("CONFIGURATION_ERROR");
    expect(liveCfg.configurationError).toContain("Live-mode Stripe credentials");

    const badFormat = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "invalid_key",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_123",
      STRIPE_WEBHOOK_SECRET: "whsec_123",
    });
    expect(badFormat.mode).toBe("CONFIGURATION_ERROR");
  });

  it("activates STRIPE_TEST_SANDBOX when all three test-mode keys are valid", () => {
    const valid = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      STRIPE_SECRET_KEY: "sk_test_abc",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_abc",
      STRIPE_WEBHOOK_SECRET: "whsec_abc",
    });
    expect(valid.mode).toBe("STRIPE_TEST_SANDBOX");
    expect(valid.configurationError).toBeNull();
  });

  it("enables LOCAL_SANDBOX_SIMULATOR only in explicitly enabled non-production env", () => {
    const prodBlocked = resolvePaymentRuntimeConfig({
      NODE_ENV: "production",
      ENABLE_LOCAL_PAYMENT_SIMULATOR: "true",
    });
    expect(prodBlocked.mode).toBe("CONFIGURATION_ERROR");

    const devEnabled = resolvePaymentRuntimeConfig({
      NODE_ENV: "development",
      ENABLE_LOCAL_PAYMENT_SIMULATOR: "true",
    });
    expect(devEnabled.mode).toBe("LOCAL_SANDBOX_SIMULATOR");
  });

  it("blocks deploying persistent SQLite on ephemeral Vercel serverless storage", () => {
    expect(() =>
      assertPersistentRuntimeSafe({
        VERCEL: "1",
        PROOFLEDGER_DB_PATH: ".data/proofledger.sqlite",
      })
    ).toThrowError(DomainError);
  });

  it("creates HMAC-signed demo session tokens and rejects tampered tokens", async () => {
    harness = await createTestHarness();
    const token = createSignedSessionToken("usr-buyer-demo", "test-secret-1234567890");
    const verified = verifySignedSessionToken(token, "test-secret-1234567890");
    expect(verified?.uid).toBe("usr-buyer-demo");

    const tampered = `${token.slice(0, -4)}dead`;
    expect(verifySignedSessionToken(tampered, "test-secret-1234567890")).toBeNull();

    const resolved = await resolveActorFromToken(
      harness.repo,
      createSignedSessionToken("usr-vendor-demo")
    );
    expect(resolved?.role).toBe("VENDOR");
  });

  it("restricts demo role switching strictly to isolated synthetic demo workspace accounts", async () => {
    harness = await createTestHarness();
    const ok = await switchDemoSession(harness.repo, "usr-reviewer-demo");
    expect(ok.actor.role).toBe("REVIEWER");

    // Non-demo org user cannot be assumed via demo switcher
    await expect(switchDemoSession(harness!.repo, "usr-other-buyer")).rejects.toThrowError(
      /isolated synthetic demo workspace/
    );
  });

  it("enforces cross-workspace and cross-organisation access boundaries", async () => {
    harness = await createTestHarness();
    const fixtureA = buildBenchmarkAFixture();
    const { contract } = await createContractService(
      harness.repo,
      harness.buyer,
      fixtureA.contractInput
    );

    // Outsider buyer org must not see or access demo buyer contract
    const outsiderContracts = await harness.repo.listContractsForUser({
      id: harness.outsiderBuyer.userId,
      organisationId: harness.outsiderBuyer.organisationId,
      role: "BUYER",
      email: harness.outsiderBuyer.email,
      displayName: harness.outsiderBuyer.displayName,
      createdAt: "",
    });
    expect(outsiderContracts.length).toBe(0);

    expect(() => assertContractAccess(harness!.outsiderBuyer, contract)).toThrowError(
      DomainError
    );
  });
});
