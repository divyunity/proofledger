import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignedSessionToken } from "@/lib/auth/session";
import { getDefaultRepository } from "@/lib/db/sqlite-repository";

// Mock next/headers cookies() so Route Handlers can be tested cleanly in Vitest
const mockCookieMap = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mockCookieMap.get(name);
      return value ? { name, value } : undefined;
    },
  }),
}));

import { GET as getAdminOverview } from "@/app/api/admin/overview/route";
import { GET as getContracts } from "@/app/api/contracts/route";
import { POST as switchDemoRole } from "@/app/api/demo/session/route";
import { POST as postStripeWebhook } from "@/app/api/webhooks/stripe/route";

describe("HTTP Route Handlers, RBAC & Raw-Body Webhook Verification", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "proofledger-http-"));
    process.env.PROOFLEDGER_DB_PATH = path.join(tmpDir, "http.sqlite");
    process.env.PROOFLEDGER_STORAGE_DIR = path.join(tmpDir, "storage");
    process.env.ENABLE_LOCAL_PAYMENT_SIMULATOR = "true";
    process.env.PROOFLEDGER_SIMULATOR_WEBHOOK_SECRET = "whsec_http_test_secret";
    process.env.ALLOW_DEMO_MODE = "true";
    mockCookieMap.clear();
    // Ensure global cached sqlite resets for new dbPath
    (globalThis as Record<string, unknown>).__proofledgerSqliteDb = undefined;
    (globalThis as Record<string, unknown>).__proofledgerSqlitePath = undefined;
  });

  afterEach(() => {
    mockCookieMap.clear();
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
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects unauthenticated requests with 401 and blocks cross-origin CSRF POSTs with 403", async () => {
    const res = await getContracts(new Request("http://localhost:3000/api/contracts"));
    expect(res.status).toBe(401);

    const csrfRes = await switchDemoRole(
      new Request("http://localhost:3000/api/demo/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Origin: "https://evil.example.com",
        },
        body: JSON.stringify({ userId: "usr-buyer-demo" }),
      })
    );
    expect(csrfRes.status).toBe(403);
  });

  it("enforces role permissions on Admin endpoint via signed HttpOnly session", async () => {
    await getDefaultRepository();
    mockCookieMap.set(
      "proofledger_demo_session",
      createSignedSessionToken("usr-vendor-demo")
    );
    const vendorAdminRes = await getAdminOverview(
      new Request("http://localhost:3000/api/admin/overview")
    );
    expect(vendorAdminRes.status).toBe(403);

    mockCookieMap.set(
      "proofledger_demo_session",
      createSignedSessionToken("usr-admin-demo")
    );
    const adminRes = await getAdminOverview(
      new Request("http://localhost:3000/api/admin/overview")
    );
    expect(adminRes.status).toBe(200);
    const body = await adminRes.json();
    expect(body.readOnly).toBe(true);
  });

  it("verifies Stripe raw-body HMAC signatures on /api/webhooks/stripe", async () => {
    await getDefaultRepository();
    const badReq = new Request("http://localhost:3000/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=bad" },
      body: JSON.stringify({ id: "evt_bad", type: "payment_intent.succeeded" }),
    });
    const badRes = await postStripeWebhook(badReq);
    expect(badRes.status).toBe(400);

    const stripe = new Stripe("sk_test_route_check");
    const rawBody = JSON.stringify({
      id: "evt_http_valid_1",
      object: "event",
      type: "payment_intent.amount_capturable_updated",
      livemode: false,
      data: { object: { id: "pi_unmatched_1", currency: "usd", amount_capturable: 2000 } },
    });
    const sig = stripe.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret: "whsec_http_test_secret",
    });

    const okReq = new Request("http://localhost:3000/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": sig },
      body: rawBody,
    });
    const okRes = await postStripeWebhook(okReq);
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.eventId).toBe("evt_http_valid_1");
  });
});
