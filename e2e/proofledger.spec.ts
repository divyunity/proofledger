import { expect, test, type Page } from "@playwright/test";

function attachRuntimeGuards(page: Page) {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  const stageshowWarnings: string[] = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("console", (msg) => {
    if (msg.text().includes("[stageshow]")) {
      stageshowWarnings.push(msg.text());
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    assertClean: () => {
      expect(pageErrors, `Uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
      expect(serverErrors, `HTTP 5xx responses: ${serverErrors.join("; ")}`).toEqual([]);
      expect(
        stageshowWarnings,
        `Stageshow warnings: ${stageshowWarnings.join("; ")}`
      ).toEqual([]);
    },
  };
}

test.describe("ProofLedger v2 Full Browser End-to-End Verification", () => {
  test("real user registration, login, settings persistence, portals, and draft contract creation", async ({
    page,
  }) => {
    const guards = attachRuntimeGuards(page);
    const uniqueSuffix = Date.now();
    const buyerEmail = `e2e-buyer-${uniqueSuffix}@acme-ai.test`;

    // 1. Register a real Buyer organisation
    await page.goto("/register");
    await expect(page.getByRole("heading", { name: "Create ProofLedger Account" })).toBeVisible();
    await page.locator("#reg-name").fill("Maya Procurement");
    await page.locator("#reg-role").selectOption("BUYER");
    await page.locator("#reg-org").fill(`Acme E2E Org ${uniqueSuffix}`);
    await page.locator("#reg-email").fill(buyerEmail);
    await page.locator("#reg-password").fill("StrongPass!123");
    await page.getByRole("button", { name: "Create Account & Workspace" }).click();

    await expect(page).toHaveURL(/\/buyer/);
    await expect(page.getByRole("heading", { name: "Buyer Procurement Portal" })).toBeVisible();
    await expect(page.getByText("Authenticated Session")).toBeVisible();

    // 2. Navigate Buyer Vendor Directory & Reports
    await page.getByRole("link", { name: "Vendor Directory" }).first().click();
    await expect(page).toHaveURL(/\/buyer\/vendors/);
    await expect(page.getByRole("heading", { name: "Vendor Directory" })).toBeVisible();

    await page.getByRole("link", { name: "Reports & Analytics" }).first().click();
    await expect(page).toHaveURL(/\/buyer\/reports/);
    await expect(
      page.getByRole("heading", { name: "Financial & Quality Analytics" })
    ).toBeVisible();

    // 3. Settings & persistence check
    await page.getByRole("link", { name: "Settings & Team" }).first().click();
    await expect(page).toHaveURL(/\/settings/);
    const displayNameInput = page.locator("form").first().locator("input").first();
    await displayNameInput.fill("Maya Procurement Updated");
    await page.getByRole("button", { name: "Save Profile" }).click();
    await expect(page.getByText("Profile and notification preferences updated.")).toBeVisible();

    // 4. Sign out and sign back in via /login
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByText("Welcome to ProofLedger")).toBeVisible();

    await page.goto("/login");
    await page.locator("#login-email").fill(buyerEmail);
    await page.locator("#login-password").fill("StrongPass!123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/buyer/);
    await expect(page.getByText("Maya Procurement Updated")).toBeVisible();

    // 5. Register a real Sandbox Vendor org (strict SANDBOX vendor boundary) and create a Draft contract
    const vendorEmail = `vendor.${Date.now()}@example.com`;
    const regVendor = await page.request.post("/api/auth/register", {
      data: {
        email: vendorEmail,
        password: "StrongPass!123",
        displayName: "E2E Vendor Lead",
        role: "VENDOR",
        organisationName: "E2E Annotation Vendor Co",
        serviceCapabilities: ["DATA_ANNOTATION"],
      },
    });
    expect(regVendor.ok()).toBeTruthy();

    // Sign back in as Buyer (register switched cookie to vendor)
    await page.goto("/login");
    await page.locator("#login-email").fill(buyerEmail);
    await page.locator("#login-password").fill("StrongPass!123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/buyer/);

    await page.goto("/contracts/new");
    await page.getByLabel(/Start as DRAFT proposal/i).check();
    await page.getByRole("button", { name: /Save Draft/i }).click();
    await expect(page).toHaveURL(/\/contracts\/ctr_/);
    await expect(page.getByText(/Contract in DRAFT Negotiation/i)).toBeVisible();

    guards.assertClean();
  });

  test("complete multi-role demo lifecycle: Benchmark A, dispute resolution, settlement capture, evidence verification, and admin console", async ({
    page,
  }) => {
    const guards = attachRuntimeGuards(page);

    // Ensure fresh signed-out browser session at /
    await page.goto("/");
    await expect(page.getByText("Isolated Synthetic Demo Workspace")).toBeVisible();

    // Enter Demo as Buyer
    await page.getByRole("button", { name: /Apex AI Labs/i }).click();
    await expect(page.getByText(/Benchmark A/i)).toBeVisible();

    // Clean any old demo fixtures then load Benchmark A
    await page.getByRole("button", { name: "Reset Demo Fixtures" }).click();
    await expect(page.getByText(/Reset \d+ demo contract/i)).toBeVisible();
    await page.getByRole("button", { name: /Benchmark A/i }).click();
    await expect(page.getByText(/85 accepted, 8 rejected/i)).toBeVisible();

    // Open created Benchmark A contract from table
    await page.getByRole("link", { name: "Open" }).first().click();
    await expect(page).toHaveURL(/\/contracts\/ctr_/);
    const contractUrl = page.url();
    const contractId = contractUrl.split("/contracts/")[1]!.split("/")[0]!;

    // Verification Workspace checks
    await page.goto(`/contracts/${contractId}/verification`);
    await expect(page.getByText("Verification Workspace")).toBeVisible();
    await expect(page.getByText("$17.00").first()).toBeVisible();

    // Switch role to Demo Vendor -> test Vendor portal & privacy boundary (no gold labels leaked)
    await page.getByLabel("Switch demo workspace role").selectOption("usr-vendor-demo");
    await page.goto("/vendor");
    await expect(page.getByRole("heading", { name: "Vendor Portal" })).toBeVisible();
    await page.goto("/vendor/earnings");
    await expect(
      page.getByRole("heading", { name: "Vendor Earnings & Invoices" })
    ).toBeVisible();
    await page.goto("/vendor/payouts");
    await expect(
      page.getByRole("heading", { name: "Vendor Payouts & Stripe Connect" })
    ).toBeVisible();

    // Ensure expected ground-truth field never appears in vendor HTML
    await page.goto(`/contracts/${contractId}/verification`);
    const vendorHtml = await page.content();
    expect(vendorHtml).not.toContain("expectedLabel");

    // Open a dispute from Verification V2 Panel on one receipt
    await page
      .getByPlaceholder(/Detailed evidence description/i)
      .fill("Annotation label matches updated guidelines — requesting QA recheck.");
    await page.getByRole("button", { name: "Open Dispute" }).click();
    await expect(page.getByText(/Opened dispute/i)).toBeVisible();

    // Switch role to Demo Reviewer -> visit Reviewer Queue & Disputes Console
    await page.getByLabel("Switch demo workspace role").selectOption("usr-reviewer-demo");
    await page.goto("/reviewer");
    await expect(page.getByRole("heading", { name: "Quality Reviewer Queue" })).toBeVisible();
    await page.goto("/reviewer/disputes");
    await expect(
      page.getByRole("heading", { name: "Disputes & Adjudication Console" })
    ).toBeVisible();
    await page
      .getByPlaceholder(/Reviewer resolution summary/i)
      .first()
      .fill("Rejected per confirmed ground-truth evidence audit.");
    await page.getByRole("button", { name: "Reject Claim" }).first().click();
    await expect(page.getByText(/resolved as RESOLVED_REJECTED/i)).toBeVisible();

    // Switch back to Demo Buyer -> create, approve, and capture $17.00 settlement
    await page.getByLabel("Switch demo workspace role").selectOption("usr-buyer-demo");
    await page.goto(`/contracts/${contractId}/settlement`);
    await page
      .getByRole("button", { name: /Create Frozen Settlement Snapshot/i })
      .click();
    await expect(page.getByText(/Frozen snapshot/i)).toBeVisible();

    await page
      .getByLabel(/remain unresolved and contribute \$0\.00/i)
      .check();
    await page.getByRole("button", { name: /Approve Settlement Snapshot/i }).click();
    await expect(page.getByText(/APPROVED/i).first()).toBeVisible();

    await page.getByRole("button", { name: /Capture \$17\.00/i }).click();
    await expect(page.getByText(/Verified dataset download is unlocked/i)).toBeVisible();

    // Evidence Integrity Verification
    await page.goto(`/contracts/${contractId}/evidence`);
    await page.getByRole("button", { name: "Verify Full Integrity" }).click();
    await expect(
      page.getByText(/All \d+ cryptographic evidence layers verified/i)
    ).toBeVisible();

    // Switch to Demo Admin -> inspect Admin Console & all operational tabs
    await page.getByLabel("Switch demo workspace role").selectOption("usr-admin-demo");
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "Admin Operations & Risk Console" })
    ).toBeVisible();
    await page.getByRole("button", { name: /Security/i }).click();
    await page.getByRole("button", { name: /Email Outbox/i }).click();
    await page.getByRole("button", { name: /System Config/i }).click();

    guards.assertClean();
  });

  test("renders Stageshow interactive product showcase at wide desktop and 390px mobile widths cleanly", async ({
    page,
  }) => {
    const guards = attachRuntimeGuards(page);

    await page.goto("/showcase");
    await expect(page.getByRole("heading", { name: "Every charge has proof." })).toBeVisible();
    await expect(page.locator(".ss-stage").first()).toBeVisible();
    await expect(page.getByText("Verify every deliverable.")).toBeVisible();
    await expect(page.getByText("Tamper-evident ledger.")).toBeVisible();

    // Let hero choreography run and verify Replay button functions
    await page.waitForTimeout(1600);
    await page.getByRole("button", { name: "Replay" }).click();
    await page.waitForTimeout(1400);

    // Scroll Bento showcase tiles completely into view so IntersectionObserver triggers play="once" animations
    await page.locator(".plb-tile--verify").scrollIntoViewIfNeeded();
    await page.locator(".plb-tile--privacy").scrollIntoViewIfNeeded();
    await page.locator(".plb-tile--ledger").scrollIntoViewIfNeeded();
    await page.waitForTimeout(1400);
    await expect(page.locator(".plb-stat__num .ss-count")).toHaveAttribute("aria-label", "85");
    await expect(page.getByText("REDACT_GOLD")).toBeVisible();
    await expect(page.getByText("Snapshot Locked")).toBeVisible();
    await expect(page.getByText("6/6 Verified")).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.screenshot({
      path: "test-results/stageshow-desktop.png",
      fullPage: true,
    });

    // Responsive 390px compact check per stageshow verification discipline
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1200);
    await expect(page.locator('.ss-stage[data-layout="compact"]').first()).toBeVisible();
    await page.getByText("Tamper-evident ledger.").scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.screenshot({
      path: "test-results/stageshow-mobile.png",
      fullPage: true,
    });

    guards.assertClean();
  });
});
