# ProofLedger v2.0 — Dependency-Aware Implementation Plan

| Phase | Target Modules | Key Dependencies | Verification Gate |
|---|---|---|---|
| **01** | PRD v2.0, Technical Spec, Traceability Matrix, Security & Financial Specs | Workspace audit | Specs reviewed & aligned |
| **02** | PostgreSQL (`002_v2_ecosystem.sql`) + `PostgresProofLedgerRepository` + Supabase Auth/Storage adapters + Local Scrypt Auth | Phase 01, `DATABASE_URL` / Supabase creds for live external gate | Migration applies cleanly; unit + PG integration tests |
| **03** | Organisations, Invitations, Membership, RBAC, User Suspension/Deletion, Security Logs | Phase 02 | Cross-org & role isolation verified |
| **04** | Independent Buyer, Vendor & Reviewer Portals + Onboarding | Phase 03 | Browser role journeys verified |
| **05** | Contract Negotiation, Mutual Acceptance, Amendments, Milestones, Multi-Tranche Support | Phase 03, 04 | State machine & version history tests |
| **06** | Chunked/Resumable Dataset Ingestion + Private Storage Policies + Background Jobs | Phase 02, 05 | >1k record batch recovery & private access tests |
| **07** | Modular Verification Adapters (`DataAnnotationAdapter` + interface registry) + OpenAI Advisory | Phase 06 | Deterministic + AI advisory tests (`OPENAI_API_KEY` gate) |
| **08** | Reviewer Queue, Dispute Engine, Pre/Post-Settlement Adjustments | Phase 05, 07 | Dispute & correction lifecycle tests |
| **09** | Full PaymentIntents + Stripe Billing (Customers, Meters, Subscriptions, Invoices) | Phase 05, 07, 08 | **Live Stripe Sandbox verification** (already confirmed eligible!) |
| **10** | Stripe Connect (Capability Check, Onboarding, Transfers, Payouts) + Refunds & Credits | Phase 09 | Connect gated cleanly by account eligibility; Refunds live-tested |
| **11** | Full Admin Portal, Transactional Email Outbox, Notification Preferences | Phase 03–10 | Outbox deduplication & Admin RBAC tests |
| **12** | Analytics, Reporting & CSV Exports (Contracts, Billing, Refunds, Payouts, Disputes) | Phase 07–10 | DB-derived metric accuracy assertions |
| **13** | Complete UI/UX Integration Across All 4 Portals (Zero dead controls) | Phase 04–12 | Manual & Playwright runtime sweep |
| **14** | Vitest Unit/Integration + Playwright Browser E2E + Failure/Security Tests | Phase 13 | All test suites passing; zero console/network errors |
| **15** | Security Audit, Deployment Config & Final Acceptance Matrix | Phase 14 | Final Traceability Audit & `next build` |

## Current Live External Dependency Status
- **Stripe PaymentIntents & Partial Capture:** Eligible & Verified (`acct_1UlhfxAkKQP10hJp`).
- **Stripe Billing Meters:** Eligible & Verified (`mtr_test_61Vv6qnRIqUHBaaFQ41AkKQP10hJpDoe`).
- **Stripe Connect:** **Unavailable on current account** (`You can only create new accounts if you've signed up for Connect, which you can do at https://dashboard.stripe.com/connect`).
- **Supabase / PostgreSQL (`DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`):** **Missing credentials** (no `psql`, `docker`, or `supabase` CLI installed locally).
- **OpenAI API (`OPENAI_API_KEY`):** **Missing credential**.
- **Transactional Email (`RESEND_API_KEY` or `SMTP_*`):** **Missing credentials**.
