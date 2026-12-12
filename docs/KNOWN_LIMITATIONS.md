# ProofLedger — Known Limitations & External Dependencies

## 1. Externally Blocked Dependencies (Missing Account Enablement / Credentials)

| Dependency | Current Status | Observed Blocker / Missing Env |
|---|---|---|
| **Stripe Connect (Separate Charges & Transfers / AccountLinks / Payouts)** | `BLOCKED_EXTERNAL_DEPENDENCY` (`UNSUPPORTED`) | Live probe on `acct_1UlhfxAkKQP10hJp` returned `400`: `"You can only create new accounts if you've signed up for Connect, which you can do at https://dashboard.stripe.com/connect."` Domain logic, partial-failure retry recovery, transfer reversals, and simulator/mocked paths are verified; live Connect account creation & transfers require a Connect-enabled test account. |
| **Stripe FX Quotes API** | `UNSUPPORTED` | `stripe.fxQuotes` is unavailable on installed Stripe SDK `23.3.0` (`2026-11-18.endive`). Multi-currency amounts use deterministic integer `BigInt` rational conversion and post-settlement `BalanceTransaction.exchange_rate` reconciliation. |
| **PostgreSQL Runtime (`DATABASE_URL`)** | `BLOCKED_EXTERNAL_DEPENDENCY` | Migrations `001`–`005` and `PostgresRepository` / `PostgresV2Store` / `PostgresStripeFirstStore` are implemented and verified with mocked query-shape tests; live PostgreSQL execution awaits `DATABASE_URL`. |
| **Supabase Private Storage** | `BLOCKED_EXTERNAL_DEPENDENCY` | `SupabasePrivateStorage` is implemented and unit-tested with mocks; live upload/signed-download verification awaits `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`. |
| **Transactional Email Delivery** | `BLOCKED_EXTERNAL_DEPENDENCY` | Outbox persistence & Resend/SMTP adapters are implemented and tested; live inbox delivery awaits `RESEND_API_KEY` or `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`. |

## 2. Architecture & Environment Notes

- **Persistent SQLite vs Serverless:** Local runtime defaults to SQLite (`WAL` mode + `PRAGMA foreign_keys = ON` + `BEGIN IMMEDIATE`). Do not deploy persistent SQLite onto ephemeral serverless storage without configuring `DATABASE_URL` + Supabase Storage.
- **Evidence Ledger:** Cryptographic SHA-256 hash chaining (`audit_events.previous_hash` -> `event_hash`) makes the ledger **tamper-evident**, not physically immutable.
- **Stripe Customer Portal:** Hosted portal sessions require default Customer Portal settings saved in the Stripe Dashboard.
