import { expect, test } from "@playwright/test";

test.describe("Stripe-First Programmable Settlement & Stripe Hub UI", () => {
  test("buyer provisions $10k -> $8k 3-vendor settlement plan, executes capture & transfers, and inspects Stripe Hub", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Enter Demo Workspace as Buyer
    await page.goto("/");
    await page.getByRole("button", { name: /Apex AI Labs/i }).click();
    await expect(page.getByText(/Benchmark A/i)).toBeVisible();

    // Navigate to Settlement Plans
    await page.goto("/settlement-plans");
    await expect(
      page.getByRole("heading", { name: /Verified Multi-Vendor Settlement Plans/i })
    ).toBeVisible();

    // Provision $10,000 -> $8,000 3-vendor benchmark
    await page
      .getByRole("button", { name: /Provision \$10,000 → \$8,000 3-Vendor Plan/i })
      .click();
    await expect(page.getByText(/Vendor A — US Precision AI/i)).toBeVisible();
    await expect(page.getByText(/Vendor B — UK Thames Annotations/i)).toBeVisible();
    await expect(page.getByText(/Vendor C — Canada Maple Labels/i)).toBeVisible();
    await expect(page.getByText("$10,000.00", { exact: true })).toBeVisible();
    await expect(page.getByText("$8,000.00", { exact: true })).toBeVisible();
    await expect(page.getByText("$2,000.00", { exact: true })).toBeVisible();

    // Authorise -> Approve -> Capture & Distribute
    await page.getByRole("button", { name: /1\. Authorise PaymentIntent/i }).click();
    await expect(page.getByText(/Plan authorize completed/i)).toBeVisible();

    await page.getByRole("button", { name: /2\. Approve & Freeze Snapshot/i }).click();
    await expect(page.getByText(/Plan approve completed/i)).toBeVisible();

    await page
      .getByRole("button", { name: /3\. Capture & Distribute Vendor Transfers/i })
      .click();
    await expect(page.getByText(/Execution finished in state SETTLED/i)).toBeVisible();

    // Visit Stripe Hub and inspect all 5 tabs
    await page.goto("/stripe");
    await expect(
      page.getByRole("heading", { name: /Stripe Hub & Provider Reconciliation/i })
    ).toBeVisible();
    await expect(page.getByText("Local Sandbox Simulator", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /Buyer Customers & PMs/i }).click();
    await expect(page.getByText(/Saved Payment Methods/i)).toBeVisible();

    await page.getByRole("button", { name: /Connect & Cross-Border/i }).click();
    await expect(page.getByText(/Cross-Border Transfer Corridor/i)).toBeVisible();

    await page.getByRole("button", { name: /Balance & Fees/i }).click();
    await expect(page.getByText(/Sync Live BalanceTransactions/i)).toBeVisible();

    await page.getByRole("button", { name: /Disputes & SaaS Metering/i }).click();
    await expect(
      page.getByText(/ProofLedger Platform SaaS Billing/i)
    ).toBeVisible();

    expect(errors).toEqual([]);
  });
});
