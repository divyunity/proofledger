# ProofLedger — Architecture Decisions

## 1. Local SQLite Runtime + Strict Repository Abstraction + Supabase Migrations
- **Decision:** Run locally on `better-sqlite3` (WAL mode + `PRAGMA foreign_keys = ON`) behind `ProofLedgerRepository` (`src/lib/db/repository.ts`), with aligned PostgreSQL DDL in `supabase/migrations/001_initial_schema.sql`.
- **Rationale:** Guarantees deterministic zero-setup local execution and fast isolated integration tests while preserving a production migration target.
- **Deployment Boundary:** Persistent SQLite **must not** be deployed on ephemeral serverless storage (e.g. Vercel). `assertPersistentRuntimeSafe()` throws `UNSUPPORTED_EPHEMERAL_SQLITE_DEPLOYMENT` if `VERCEL=1` with file-backed SQLite and no `DATABASE_URL`. PostgreSQL runtime adapter has **not** been tested live yet.

## 2. Fail-Closed PaymentGateway Abstraction
- **Decision:** `PaymentGateway` interface (`src/lib/payments/gateway.ts`) cleanly separates `StripeSandboxGateway` from `LocalSandboxSimulatorGateway`.
- **Fail-Closed Rules:**
  - Live-mode Stripe credentials (`sk_live_`, `rk_live_`, `pk_live_`) are rejected immediately.
  - Partial or malformed Stripe credentials produce `CONFIGURATION_ERROR` and **never** fall back silently to simulation.
  - `LocalSandboxSimulatorGateway` activates **only** when zero Stripe keys exist, `NODE_ENV !== 'production'`, and `ENABLE_LOCAL_PAYMENT_SIMULATOR=true`.
  - Cross-gateway operations (simulator modifying `STRIPE_SANDBOX` records or vice versa) are strictly blocked.

## 3. Private Ground-Truth Provisioning
- **Decision:** Buyer-supplied reference labels and valid source identities live in `reference_items` (`expected_label` nullable for blind spot-check items).
- **Security Guarantee:** `expected_label` is omitted from all API DTOs, rejection summaries, vendor manifests, client bundles, and exports.

## 4. Settlement vs. Pending Reviews & Sub-Minimum Policy
- **Decision:** `REVIEW_REQUIRED` is a record-level state; buyers may settle currently `ACCEPTED` records after explicitly acknowledging `excludedUnresolvedCount`.
- **USD Minimum Threshold:** Conservative `50` minor units (`$0.50` USD):
  - `$0.00`: cancels authorisation (`AT-18`).
  - `$0.01–$0.49`: blocks capture with actionable explanation (`SUB_MINIMUM_SETTLEMENT`).
  - `$0.50+`: eligible for partial capture.

## 5. Signed HttpOnly Demo Sessions
- **Decision:** Demo role switching (`POST /api/demo/session`) sets an HMAC-SHA256 signed `HttpOnly`, `SameSite=Lax` cookie (`proofledger_demo_session`) restricted strictly to `is_demo_workspace = 1` organisations, plus Origin/Host CSRF validation on state-changing requests.
