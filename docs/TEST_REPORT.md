# ProofLedger — Test & Verification Report (v2.0)

## Scope & Honesty Statement
All automated checks below were executed against the repository in `d:\new apps\app`.
- **Unit & Integration Tests:** Executed offline against temporary SQLite databases (`better-sqlite3` WAL + FK), `LocalSandboxSimulatorGateway`, and Stripe SDK webhook HMAC verification (`stripe.webhooks.constructEvent`).
- **Browser E2E Tests:** Executed in headless Chromium via Playwright (`e2e/proofledger.spec.ts`) against an isolated local Next.js server (`http://127.0.0.1:3100`) with simulator configuration (`LOCAL_SANDBOX_SIMULATOR`).
- **Live Stripe Sandbox APIs:** Executed directly against Stripe test account `acct_1UlhfxAkKQP10hJp` using `.env.local` sandbox keys for manual-capture PaymentIntents, Stripe CLI signed webhook delivery, Stripe Billing Meters + Subscriptions + Usage Invoices, and Stripe Refunds.
- **Unverified External Runtime Paths (Genuinely Blocked Without Credentials/Eligibility):** Live PostgreSQL/Supabase runtime execution (`DATABASE_URL`), OpenAI advisory completions (`OPENAI_API_KEY`), SMTP/Resend transactional delivery (`RESEND_API_KEY` / `SMTP_*`), and Stripe Connect Express payouts (Connect disabled on test account).

## Executed Verification Commands
- `npm test` (`vitest run`) — **8 test files, 31 tests passed** (`0` failed, `0` skipped)
  - `tests/config-and-auth.test.ts` (8 tests)
  - `tests/verification-and-corrections.test.ts` (5 tests)
  - `tests/settlement-and-stripe.test.ts` (7 tests)
  - `tests/http-routes.test.ts` (3 tests)
  - `tests/integrity-and-audit.test.ts` (2 tests)
  - `tests/v2-auth-and-orgs.test.ts` (2 tests)
  - `tests/v2-negotiation-disputes-refunds.test.ts` (2 tests)
  - `tests/v2-analytics-security.test.ts` (2 tests)
- `npm run typecheck` (`tsc --noEmit`) — **0 errors**
- `npm run lint` (`eslint`) — **0 errors, 0 warnings**
- `npm run build` (`next build`) — **Succeeded cleanly across all 44 static targets / 68 App Router page & API routes**
- `playwright test --reporter=list` — **3 / 3 Chromium E2E tests passed** (`0` uncaught `pageerror`, `0` HTTP `>= 500` responses, `0` `[stageshow]` console warnings):
  1. Real user registration (`/register`), Buyer portal navigation (`/buyer`, `/buyer/vendors`, `/buyer/reports`), `/settings` profile persistence, sign out, re-login (`/login`), and Draft contract creation (`/contracts/new` → `/contracts/[id]`).
  2. Multi-role demo lifecycle (`BUYER` → Benchmark A load `85/8/4/3` → `VENDOR` portal/privacy boundary & dispute opening → `REVIEWER` queue & dispute resolution → `BUYER` settlement snapshot, approval, `$17.00` capture & 6-layer integrity verification → `ADMIN` operational tabs).
  3. Interactive Stageshow product showcase (`/showcase`): animated cursor choreography, `Replay` trigger, 5-tile enterprise Bento Grid (`85%` verified settlement ratio, sealed `expected_label` vault, duplicate lock snapshot, tamper-evident hash-chain connector), and responsive `390px` compact mobile layout verification.
- **Live Stripe Test Sandbox Evidence (`acct_1UlhfxAkKQP10hJp`):**
  - Benchmark A E2E manual capture: `PaymentIntent` `pi_3Ulis8AkKQP10hJp0nKRsbXU` (`$20.00` → `$17.00` capture, `SETTLED`) + Stripe CLI signed webhooks (`evt_3Ulis8AkKQP10hJp0Qn0bY3g`, `evt_3Ulis8AkKQP10hJp0IzvLAb2`).
  - Stripe Billing Meters & Usage Invoices: Customer `cus_VnJs7YQ6ct3YP7`, Meter `mtr_test_61Vv7CSIz2EAtP8bd41AkKQP10hJpSUC` (deactivated after test), Product `prod_VnJsEesF2Qprj0`, Price `price_1UljF7AkKQP10hJpSboC4qMS`, Subscription `sub_1UljF8AkKQP10hJpEMAL07Mr` (cancelled after test), Meter Event (`85` units), Finalized & Paid Invoice `in_1UljF9AkKQP10hJpYgsyJBxM` (`1700` cents USD, `status: paid`).
  - Partial Capture + Real Partial Refund: `PaymentIntent` `pi_3UljFCAkKQP10hJp1Uzt11mt` (`500` cents hold → `300` cents capture) + Refund `re_3UljFCAkKQP10hJp1u9XFph1` (`100` cents, `status: SUCCEEDED`).
  - Stripe Connect Probe: `UNSUPPORTED` (`You can only create new accounts if you've signed up for Connect, which you can do at https://dashboard.stripe.com/connect`).
