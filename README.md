# ProofLedger

**Every charge has proof.**  
ProofLedger converts verified digital deliverables into cryptographically traceable, Stripe-settled financial transactions (**Proof of Billable Work**).

## Implemented Ecosystem (v2.0)

- **Real Authentication & Multi-Org RBAC:** Salted `scrypt` password auth, email verification tokens, single-use password reset with session revocation, revocable DB sessions (`user_sessions`), multi-organisation memberships & invitations, and isolated Demo Identity Mode (`/login`, `/register`, `/verify-email`, `/reset-password`, `/settings`).
- **Role-Specific Portals:**
  - **Buyer Portal (`/buyer`, `/buyer/vendors`, `/buyer/reports`):** Procurement dashboard, vendor directory & invites, contract negotiation/drafting, manual/metered contracts, private ground-truth manifests, partial capture approval, payment-gated dataset downloads, live analytics & CSV exports.
  - **Vendor Portal (`/vendor`, `/vendor/earnings`, `/vendor/payouts`):** Assigned contract acceptance/countering, JSON/CSV uploads & versioned corrections, privacy-preserving rejection reasons (gold `expected_label` never exposed), disputes, earnings & invoices ledger, and capability-gated Stripe Connect payouts.
  - **Reviewer Portal (`/reviewer`, `/reviewer/disputes`):** QA queue for `REVIEW_REQUIRED` records, mandatory evidence-backed justifications, and dispute escalation resolution.
  - **Admin Console (`/admin`):** User/organisation suspension controls, `system_config` editor, security & email outbox inspection, Stripe webhook logs, reconciliation exceptions, and audit activity monitor.
- **Interactive Product Showcase (`/showcase` & Welcome Stage):** Built with Stageshow (`Stage`, `Window`, `Badge`, `Button`, `Count`, `Connector`, `States`), demonstrating automated verification, partial Stripe capture, private ground-truth isolation, duplicate billing locks, and tamper-evident audit chains at desktop and `390px` compact viewports.
- **Verification & Tamper-Evident Evidence:** 7-step deterministic verification precedence, SHA-256 content/receipt/policy hashing, transactionally serialized hash-chained `audit_events`, and 6-layer integrity verification (`/contracts/[id]/evidence`).
- **Complete Stripe Integration:**
  - **PaymentIntents:** Manual-capture holds (`capture_method: "manual"`), Stripe Elements checkout, server-side partial capture (`amount_to_capture`), conservative `$0.50 USD` (`50` minor units) minimum settlement policy, reauthorisation, cancellation, and signed raw-body webhooks.
  - **Stripe Billing:** Customer, Billing Meter, Product, metered Price, `send_invoice` Subscription provisioning, idempotent meter events, and finalized usage invoices with `(contract_id, billable_identity)` exclusivity across billing modes.
  - **Refunds & Connect:** Partial/full Stripe refunds capped at remaining refundable capture, post-settlement credit/debit adjustment ledger, and capability-gated Stripe Connect Express checks.

## Verification Commands

```bash
npm test         # Vitest unit & integration tests (31 tests across 8 files)
npm run typecheck
npm run lint
npm run build
npx playwright test --reporter=list
```

## Environment Variables & Guardrails

See [.env.example](file:///d:/new%20apps/app/.env.example) and [docs/KNOWN_LIMITATIONS.md](file:///d:/new%20apps/app/docs/KNOWN_LIMITATIONS.md).

- **Monetary Math:** Strictly integer minor units (`usd` cents).
- **Fail-Closed Payment Config:** Partial, malformed, or live-mode (`sk_live_` / `pk_live_`) Stripe keys trigger `CONFIGURATION_ERROR` rather than silently activating simulation.
- **Deployment Note:** Local SQLite runs with `WAL` + `PRAGMA foreign_keys = ON` + `BEGIN IMMEDIATE`. Do not deploy persistent SQLite onto ephemeral serverless filesystems (e.g., Vercel); supply `DATABASE_URL` + Supabase credentials to run against [postgres-repository.ts](file:///d:/new%20apps/app/src/lib/db/postgres-repository.ts) and [001_initial_schema.sql](file:///d:/new%20apps/app/supabase/migrations/001_initial_schema.sql) / [002_v2_ecosystem.sql](file:///d:/new%20apps/app/supabase/migrations/002_v2_ecosystem.sql).
