# ProofLedger v2.0 — Technical Specification

## 1. System Topology (Modular Monolith)
ProofLedger uses a modular monolithic Next.js 16 App Router architecture with strict port/adapter boundaries:

```text
Next.js App Router UI (Buyer / Vendor / Reviewer / Admin Portals)
  └── Authenticated API Routes + Webhook Handler + Outbox/Job Runner
        ├── Identity & RBAC Module (Supabase Auth / Real Session Auth + Org Invites + RBAC)
        ├── Contract & Negotiation Engine (Drafts, Amendments, Milestones, Policies, Manifests)
        ├── Deliverable Ingestion & Storage Module (Parsers, Chunked Uploads, Private Object Storage)
        ├── Modular Verification Engine (Adapter Registry + DataAnnotationAdapter + OpenAI Advisory + Jobs)
        ├── Dispute & Human Review Engine (Review Queue, Disputes, Escalation, Resolutions)
        ├── Evidence & Integrity Engine (Canonical JSON, SHA-256 Receipts, Hash-Chained Audit Ledger)
        ├── Financial & Billing Engine (Snapshots, Multi-Tranche Allocations, Refunds, Adjustments, Analytics)
        ├── Stripe Platform Gateway (PaymentIntents, Billing Meters/Invoices, Connect, Refunds, Webhooks)
        └── Notification & Outbox Engine (In-App + Persistent Email Outbox)
              └── Persistence Port (PostgreSQL Repository [Primary] / SQLite Repository [Isolated Local Test Adapter])
```

## 2. Technology Stack & Runtime Adapters
- **Framework:** Next.js 16 App Router, React 19, TypeScript (`strict: true`), Tailwind CSS, Lucide Icons.
- **Database:**
  - **Primary Target:** PostgreSQL via Supabase (`pg` / Supabase client) with versioned SQL migrations (`supabase/migrations/001_initial_schema.sql`, `002_v2_ecosystem.sql`) and Row-Level Security.
  - **Isolated Local Adapter:** SQLite (`better-sqlite3`, WAL mode, `PRAGMA foreign_keys = ON`, `BEGIN IMMEDIATE`) strictly labelled for local development/testing when `DATABASE_URL` is absent.
- **Authentication:** Supabase Auth integration when `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are configured, plus real PostgreSQL/SQLite scrypt password + email-verification + password-recovery session store (never relying on demo role switching as production auth).
- **Private Storage:** `PrivateStoragePort` backed by Supabase Private Storage (`proofledger-private` bucket) when configured, or local private filesystem outside `public/` when running locally.
- **Payments:** Official `stripe` Node SDK + `@stripe/react-stripe-js`:
  - `PaymentIntents` (manual & partial capture, reauth, cancellation)
  - `Stripe Billing` (`Customers`, `Products`, `Prices`, `billing.meters`, `billing.meterEvents`, `Subscriptions`, `Invoices`)
  - `Stripe Connect` (`accounts`, `accountLinks`, `transfers`, `payouts` — capability-probed; verified as `CONNECT_NOT_ENABLED` on current test account until Connect is activated at `https://dashboard.stripe.com/connect`)
  - `Refunds` (`stripe.refunds.create`)
- **AI Advisory:** `OpenAI` REST/SDK integration (`OPENAI_API_KEY`) strictly advisory (`AI_ADVISORY` flag/notes); never auto-accepts or triggers financial capture.
- **Background Processing & Outbox:** Persistent `background_jobs` and `email_outbox` tables with retry counters, idempotency keys, and crash recovery.

## 3. Existing Codebase Baseline (Inspected Before v2.0 Expansion)
Existing v1.0 files verified in workspace:
- Core types, hashing, config, and SQLite repository: `src/lib/types/domain.ts`, `src/lib/crypto/hash.ts`, `src/lib/config/env.ts`, `src/lib/db/*`, `supabase/migrations/001_initial_schema.sql`.
- Verification & integrity: `src/lib/domain/contracts.ts`, `src/lib/verification/{parser,engine,review}.ts`, `src/lib/integrity/verify.ts`, `src/lib/fixtures/datasets.ts`.
- Payments & routes: `src/lib/payments/{gateway,settlement}.ts`, `src/app/api/**` (22 route handlers).
- UI screens: `src/app/{page,admin/page,contracts/**}.tsx`, `src/components/**`.
- Tests: 5 Vitest files (25 tests passing), plus live Stripe Sandbox + Stripe CLI E2E verified for `PaymentIntents` (`pi_3Ulis8AkKQP10hJp0nKRsbXU`) and `Billing Meters` (`mtr_test_61Vv6qnRIqUHBaaFQ41AkKQP10hJpDoe` probe).
