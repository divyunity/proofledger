# Stripe Capability Discovery Matrix

Live probe executed against configured Stripe test account `acct_1UlhfxAkKQP10hJp` (`US`, `usd`, Stripe Node SDK `23.3.0`, API `2026-11-18.endive`):

| Capability | Status | Live Probe Evidence | Notes / Blocker |
|---|---|---|---|
| Platform Account (`accounts.retrieveCurrent`) | **VERIFIED** | `acct_1UlhfxAkKQP10hJp`, `US`, `usd`, `charges_enabled`, `payouts_enabled` | Active test sandbox |
| Customers & SetupIntents (`customers`, `setupIntents`) | **VERIFIED** | `seti_...` created with `automatic_payment_methods: { enabled: true }` | `payment_method_types` deprecated in API `2026-11-18.endive` |
| PaymentIntents Manual & Partial Capture | **VERIFIED** | Live sandbox PaymentIntent `$20.00` authorised, `$17.00` captured (`$3.00` uncaptured) | Active |
| Balance & BalanceTransactions | **VERIFIED** | Live balance & `txn_...` retrieved with actual `fee` and `net` minor units | Active |
| Billing Meters & Subscriptions | **VERIFIED** | `2` live Billing Meters probed (`stripe.billing.meters.list`) | Active |
| Customer Billing Portal SDK | **AVAILABLE** | `stripe.billingPortal.sessions` available | Requires Portal configuration in Stripe Dashboard for hosted URL |
| Refunds & Disputes API (`refunds`, `disputes`) | **VERIFIED** | `stripe.disputes.list()` responded (`0` open disputes); refunds verified (`$1.00` of `$3.00`) | Active |
| Signed Webhooks (`webhooks.constructEvent`) | **CONFIGURED** | Raw-body HMAC verification with `STRIPE_WEBHOOK_SECRET` | Active |
| **Stripe Connect (Separate Charges & Transfers)** | **UNSUPPORTED / BLOCKED_EXTERNAL_DEPENDENCY** | `stripe.accounts.create({ type: "express" })` returned `400`: `"You can only create new accounts if you've signed up for Connect, which you can do at https://dashboard.stripe.com/connect."` | Enable Connect on Stripe test account or obtain Connect-enabled mentor sandbox |
| **Stripe FX Quotes API** | **UNSUPPORTED** | `stripe.fxQuotes` undefined on Stripe SDK `23.3.0` | Cross-border corridors use presentment currency or post-settlement `BalanceTransaction.exchange_rate` |
