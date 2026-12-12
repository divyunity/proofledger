# ProofLedger — Stripe Integration Guide (v2.0)

## Integration Modes
ProofLedger resolves payment runtime mode via `resolvePaymentRuntimeConfig()` in [env.ts](file:///d:/new%20apps/app/src/lib/config/env.ts):

1. **`STRIPE_TEST_SANDBOX` (Real Stripe Test-Mode API)**
   - Activated only when **all three** test credentials are configured:
     - `STRIPE_SECRET_KEY=sk_test_...` (or `rk_test_...`)
     - `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_...`
     - `STRIPE_WEBHOOK_SECRET=whsec_...`
   - Capabilities integrated via [gateway.ts](file:///d:/new%20apps/app/src/lib/payments/gateway.ts), [billing.ts](file:///d:/new%20apps/app/src/lib/payments/billing.ts), and [refunds-and-connect.ts](file:///d:/new%20apps/app/src/lib/payments/refunds-and-connect.ts):
     - **PaymentIntents:** Manual-capture holds (`capture_method: "manual"`), Elements collection (`@stripe/react-stripe-js`), server-side partial capture (`amount_to_capture`), cancellation, replacement reauthorisation, and deterministic `idempotencyKey`.
     - **Stripe Billing:** Customer provisioning, Billing Meters, Products, metered recurring Prices, Subscriptions (`send_invoice`), idempotent meter event batches, explicit finalized Invoices, and billing-mode mutual exclusivity.
     - **Refunds & Webhooks:** Partial/full Stripe refunds capped at captured minus refunded balance; raw-body signature verification via `stripe.webhooks.constructEvent()` rejecting `livemode: true` events and handling `payment_intent.*`, `invoice.paid`, `invoice.payment_failed`, and `charge.refunded`.
     - **Stripe Connect (Capability-Gated):** Express onboarding probe & platform-fee transfer creation, failing safely as `BLOCKED_NOT_ELIGIBLE` / `UNSUPPORTED` when Connect is disabled on the Stripe account.

2. **`LOCAL_SANDBOX_SIMULATOR` (Explicitly Isolated Simulator)**
   - Activated **only** when zero Stripe keys exist, `NODE_ENV !== "production"`, and `ENABLE_LOCAL_PAYMENT_SIMULATOR=true`.
   - Displays persistent global warning banner: `LOCAL SANDBOX SIMULATOR — NO REAL STRIPE TRANSACTION`.
   - Uses separate `simulated_payment_intents` storage; never modifies `STRIPE_SANDBOX` settlements.

3. **`CONFIGURATION_ERROR` (Fail Closed)**
   - Triggered on partial Stripe keys, malformed prefixes, live keys (`sk_live_`/`pk_live_`), or missing simulator opt-in in non-sandbox setups. Never falls back silently to simulation.

## Current Environment Verification Evidence (Stripe Test Account `acct_1UlhfxAkKQP10hJp`)
- **Manual Capture & Signed Webhooks (Verified Live):**
  - Benchmark A contract `ctr_7a798e33ad654a8c8d04749eb3ea7c68`: `PaymentIntent` `pi_3Ulis8AkKQP10hJp0nKRsbXU` (`$20.00` hold → `$17.00` capture, `status: SETTLED`), verified via signed Stripe CLI `v1.56.3` webhook events `evt_3Ulis8AkKQP10hJp0Qn0bY3g` & `evt_3Ulis8AkKQP10hJp0IzvLAb2`.
- **Stripe Billing Meters, Subscriptions & Usage Invoices (Verified Live):**
  - Customer `cus_VnJs7YQ6ct3YP7`, Billing Meter `mtr_test_61Vv7CSIz2EAtP8bd41AkKQP10hJpSUC` (`deactivated` cleanly post-check), Product `prod_VnJsEesF2Qprj0`, Price `price_1UljF7AkKQP10hJpSboC4qMS`, Subscription `sub_1UljF8AkKQP10hJpEMAL07Mr` (`cancelled` cleanly post-check), Meter Event `pbw_meter_ctr_4eefa027e67a4d45a47a963b3198919c_rcp_07e069bd909844569135a8cae62273a3` (`85` units), Finalized & Paid Invoice `in_1UljF9AkKQP10hJpYgsyJBxM` (`1700` minor units USD, `status: paid`).
- **Partial Capture + Real Refund (Verified Live):**
  - `PaymentIntent` `pi_3UljFCAkKQP10hJp1Uzt11mt` (`500` cents hold → `300` cents captured) followed by real partial Stripe Refund `re_3UljFCAkKQP10hJp1u9XFph1` (`100` cents, `status: SUCCEEDED`).
- **Stripe Connect Probe (Honest Gate):**
  - Probed Express onboarding against `acct_1UlhfxAkKQP10hJp`; Stripe rejected account creation because Connect is not enabled (`You can only create new accounts if you've signed up for Connect`). Code paths remain cleanly gated (`UNSUPPORTED` / `BLOCKED_NOT_ELIGIBLE`).
