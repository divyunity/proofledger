# ProofLedger — Product Requirements Document (v2.0)

**Version:** 2.0 (Complete End-to-End Commercial Product)  
**Supersedes:** PRD v1.0 (Hackathon MVP) — removes all artificial 3-hour time constraints and hackathon-only deferrals while preserving every financial invariant and fail-closed security boundary.  
**Tagline:** Every charge has proof.  
**Core Innovation:** Proof of Billable Work (PBW)

---

## 1. Reconciliation Summary (v1.0 → v2.0)

| Domain | v1.0 Hackathon Baseline (Implemented & Verified) | v2.0 Complete Commercial Product Target |
|---|---|---|
| **Authentication & Identity** | Signed `HttpOnly` Demo Role Switcher (`is_demo_workspace=1`) | Real user registration, email verification, secure login/logout, password recovery, session management, org invitations, role assignment, account suspension/deletion, security logs (`Demo Identity Mode` isolated for testing only) |
| **Database & Storage** | SQLite (`better-sqlite3`, WAL) + aligned `001_initial_schema.sql`; local private FS storage | Primary PostgreSQL runtime via Supabase (`pg` / Supabase client + versioned migrations + RLS) + Supabase private object storage; SQLite kept strictly as an isolated local test/dev adapter |
| **Buyer Workspace** | Create contract, authorise manual hold, verify, settle, download | Complete procurement workspace: vendor directory & invitations, drafts/negotiation/mutual approval, private reference management, payment methods, review requests, disputes, invoices, reports, org settings |
| **Vendor Workspace** | Role-switched upload & correction | Independent vendor onboarding, org profile & capabilities, contract accept/reject/negotiate, resumable uploads, rejection reasons, corrections, disputes, earnings dashboard, invoices, Connect onboarding & payout tracking |
| **Reviewer Workspace** | Inline drawer review on `REVIEW_REQUIRED` | Assigned review queue, contract-scoped permissions, AI-assisted advisory panel, mandatory justification, conflict resolution, dispute escalation, reviewer analytics |
| **Contract Engine** | Locked v1 fixed batch manual capture | Drafts, negotiation, mutual acceptance, amendments, versioned commercial/policy/reference terms, fixed-price & per-unit, batch & recurring usage-based contracts, milestones, multi-tranche settlements, post-settlement adjustments |
| **Verification Engine** | Deterministic 7-step AI-annotation verifier | Modular verification adapter architecture (`DataAnnotationAdapter` implemented + extensible interfaces for transcription, translation, bug reproduction, document QA), OpenAI advisory integration, quality scoring, async batch jobs & recovery |
| **Stripe Integration** | Manual/partial capture `PaymentIntent` + raw-body webhooks | Full PaymentIntents + **Stripe Billing** (Customers, Products/Prices, Meters, Meter Events, Subscriptions, Invoices) + **Stripe Connect** (eligibility-gated onboarding, transfers, payouts) + **Refunds & Credit Adjustments** + full webhook reconciliation |
| **Disputes & Adjustments** | Pre-settlement versioned corrections | Evidence-backed disputes, attachments, buyer responses, reviewer escalation, post-settlement adjustment invoices/intents & credit accounting (never rewriting settled history) |
| **Administration & Comms** | Read-only operational monitor + in-app alerts | Full granular Admin portal (orgs, users, roles, contracts, billing, Connect, payouts, refunds, disputes, webhooks, security events, config) + transactional email outbox & user preferences |
| **Analytics & Testing** | 25 Vitest domain/route tests | Live DB-derived analytics & CSV exports + Vitest unit/integration + Playwright browser E2E suite |

---

## 2. Complete End-to-End 16-Stage Commercial Lifecycle

1. **Organisation Onboarding** — Buyer and Vendor organisations register, verify emails, and establish workspace membership.
2. **Vendor Onboarding** — Vendor configures profile, service capabilities, and Stripe Connect payout readiness (where eligible).
3. **Contract Negotiation** — Buyer creates draft contract, defines pricing (`FIXED_PRICE` / `PER_UNIT`), cadence (`BATCH` / `RECURRING_USAGE` / `MILESTONE`), and acceptance policy + private reference set.
4. **Mutual Agreement** — Vendor inspects terms & non-sensitive policy criteria, negotiates/proposes changes if needed, and both parties mutually lock terms.
5. **Payment Authorisation / Billing Setup** — Buyer authorises Stripe `PaymentIntent` (`capture_method: manual`), attaches payment method, or provisions Stripe Billing Subscription + Meter.
6. **Work Submission** — Vendor uploads deliverable batches (JSON/CSV, resumable/chunked for larger batches) against trusted buyer source manifests.
7. **Automated Verification** — Deterministic rules + optional OpenAI advisory review classify deliverables into versioned `verification_receipts`.
8. **Human Review** — Assigned Reviewers evaluate `REVIEW_REQUIRED` items with mandatory evidence and justification.
9. **Corrections & Disputes** — Vendor submits pre-settlement corrections (`SUPERSEDED`) or opens formal evidence-backed disputes.
10. **Settlement Approval** — Buyer reviews accepted/excluded counts and approves a frozen settlement snapshot (supports multiple tranches).
11. **Payment Processing** — Stripe captures verified amount or Stripe Billing finalises & pays metered usage invoice.
12. **Reconciliation** — Signed webhooks + server retrieval verify `amount_received`, `currency`, `livemode=false`, and invoice/transfer identities.
13. **Dataset Release** — Buyer downloads accepted-only verified deliverables + manifest after integrity verification passes.
14. **Vendor Payout** — Connected-account transfer & payout tracking where Stripe Connect is eligible on the configured platform account.
15. **Financial Reporting** — Receipts, invoices, refunds, adjustments, vendor earnings, and hash-chained audit reports.
16. **Ongoing Relationship** — Post-settlement adjustments, refunds, recurring billing cycles, and vendor/reviewer performance analytics.

---

## 3. Non-Negotiable Principles & External Dependency Policy

1. **No Fake Integrations:** Missing external credentials (PostgreSQL/Supabase, OpenAI, SMTP/Resend, or unactivated Stripe Connect) are treated as explicit `Blocked` external verification gates, never replaced by silent mocks.
2. **Financial Invariants Preserved:**
   - All money stored in integer minor units.
   - `reference_items.expected_label` never exposed to vendors or client bundles.
   - Partial/invalid/live Stripe credentials fail closed (`CONFIGURATION_ERROR`).
   - Billable identity allocations remain unique at `(contract_id, billable_identity)` across receipt versions, corrections, retries, and billing modes (`MANUAL_CAPTURE` vs `METERED_BILLING`).
   - Settled history is never mutated; post-settlement changes create new adjustment/refund records.
   - Audit ledger is accurately described as **tamper-evident** (application-layer hash chain), not immutable against privileged DB operators.
