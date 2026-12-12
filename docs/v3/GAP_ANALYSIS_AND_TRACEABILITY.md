# v3 Gap Analysis and Requirements Traceability

Inspection date: 12 December 2026. Repository inspected: `D:\new apps\app`. This is distinct from the earlier `D:\Proofledger` v1 application. No prior module was replaced during this documentation inspection.

Status vocabulary: **Existing** = supported by current source (not newly retested here); **Partial** = reusable source exists but v3 acceptance not met; **Pending** = no relevant end-to-end implementation identified. This inspection did not execute external APIs or rerun tests.

## Existing evidence

- Authentication: `src/lib/auth/auth-service.ts`, `password.ts`, `session.ts`; active database sessions, organisation membership, invitations and separate demo session boundaries.
- Contracts/corrections/verification: `src/lib/domain/contracts.ts`, `negotiation.ts`, `src/lib/verification/engine.ts`, `review.ts`; private reference manifests and versioned receipts.
- Financial services: `src/lib/payments/settlement.ts`, `billing.ts`, `refunds-and-connect.ts`, `gateway.ts`; PaymentIntents, usage billing, refunds and adjustment records.
- Disputes: `src/lib/disputes/dispute-service.ts`, linked to verification receipt/deliverable/contract, with messages and reviewer decisions.
- Persistence: SQLite repository plus PostgreSQL repository and v2 stores selected in `src/lib/db/runtime-store.ts`; private storage adapters.
- Audit: `audit_events` sequences and hashes are contract-scoped; organisation-wide source records require a new evidence scope.
- Prior report `docs/TEST_REPORT.md` records 31 tests, 3 browser tests and real Stripe sandbox payment/billing/refund evidence. Those are historical reported results, not tests rerun by this inspection.

## Requirement traceability at baseline

| Requirement | Status | Current source / remaining gap |
|---|---|---|
| V3-01 | Existing | Real auth/org membership implemented; configured email delivery needs runtime validation. |
| V3-02 | Partial | Organisation profiles contain capabilities, but no country/jurisdiction fields; Connect onboarding hardcodes US. |
| V3-03 | Pending | No project/purchase-order schema, store, services or routes found. |
| V3-04 | Pending | Identity is contract-scoped, without independent-assignment/replication entitlement model. |
| V3-05 | Partial | Versioned submissions/receipts exist; assignment and external invoice-line links absent. |
| V3-06 | Pending | No audit-case entity/lifecycle or policy-run model. |
| V3-07 | Partial | Deterministic record validation and within-contract duplicates exist; organisation-wide rule engine/findings absent. |
| V3-08 | Pending | Dataset JSON/CSV ingestion exists; external invoice PDF/image/OCR/manual extraction workflow absent. |
| V3-09 | Pending | Stripe invoice metadata exists; independent vendor invoice line arithmetic/normalisation absent. |
| V3-10 | Pending | No PO/assignment/rate/payment comparison for external invoice lines. |
| V3-11 | Partial | Existing receipt disputes can inform workflow; financial findings, false-positive handling and monetary investigations absent. |
| V3-12 | Pending | Existing receipt allocations prevent contract-local double charge, not overlapping discrepancy deductions. |
| V3-13 | Pending | Contract validation and multiple SQL tables explicitly require `usd`. |
| V3-14 | Pending | No exact FX rate/source/time/rounding snapshot entity. |
| V3-15 | Pending | No provider-versus-agreed FX/fee reconciliation. |
| V3-16 | Pending | Internal Stripe payments tracked, but no independent historical payment import registry. |
| V3-17 | Pending | No external payment-to-invoice-line/assignment allocation or ambiguous match workflow. |
| V3-18 | Partial | Existing receipt settlement approval reusable; no audit invoice/adjustment/FX snapshot. |
| V3-19 | Partial | PaymentIntents/meters/refunds exist; multi-invoice audited payment allocations absent. |
| V3-20 | Partial | Capability probes and transfers exist; country support and actual payout/fee lifecycle incomplete. |
| V3-21 | Partial | Contract-level canonical receipt/hash-chain integrity exists; new entity/org/case chains absent. |
| V3-22 | Partial | Contract evidence export exists; consolidated organisation/case evidence not implemented. |
| V3-23 | Partial | Session-authenticated contract/deliverable/payment routes exist; procurement/invoice/audit APIs absent. |
| V3-24 | Partial | Browser sessions, rate limits and Stripe signatures exist; external scoped API keys/webhooks/import activity absent. |
| V3-25 | Partial | Dataset imports and analytics CSV exports exist; invoice/payment/project interchange absent. |
| V3-26 | Partial | Premium role portals and contract views exist; audit/FX/invoice/investigation/integration views absent. |
| V3-27 | Partial | `computeLiveAnalytics` aggregates contract/receipt/settlement/refund data; financial exposure/deductions/recovery metrics absent. |
| V3-28 | Pending | Existing fixture is 100-unit annotation benchmark; international financial fixture absent. |
| V3-29 | Pending | Existing alternate work-verification fixtures do not cover international invoice/FX audit. |
| V3-30 | Partial | Prior v2 tests reported; new v3 unit/integration/browser/concurrency tests required. |

DR-01–DR-16 are all **Pending as v3 rules**. Within-contract identity detection partially informs DR-02; it does not meet the assignment-aware, organisation-wide acceptance criteria. No financial finding schema was identified.

## Architectural implications

1. Add procurement projects, vendor jurisdiction/profile data, purchase orders, assignment manifests, allocation permissions, and accepted-work references before implementing cross-vendor detection. Existing `billable_identity_allocations` uniqueness is `(contract_id, billable_identity)`, so simply querying identical source IDs across contracts would incorrectly deduct authorised replication.
2. Introduce currency metadata and exact rational/decimal conversions. Current `contracts`, `settlements`, `stripe_payment_attempts`, `stripe_invoices`, `refunds_and_adjustments`, `connect_transfers_and_payouts` and simulator tables contain USD checks. SQLite migration needs safe table rebuilding or a new backward-compatible financial model; PostgreSQL checks also need aligned migrations.
3. Add private original invoice documents, extraction revisions, normalized invoice/line records, human acceptance of extracted values, financial arithmetic validation and historical payment provenance.
4. Build deterministic findings and explicit per-line monetary allocations. Findings can overlap; allocations must be uniquely constrained and transactionally approved. A generic sum of confirmed findings is unsafe.
5. Add audit lifecycle, assignment-aware rule execution, investigation/dispute decisions, immutable financial snapshot, organisation/case event chain and export.
6. Extend existing payment services through audit allocation adapters. Preserve existing manual-versus-meter exclusivity, raw signed webhooks, simulator boundary, refunds and fail-closed configuration.
7. Add API-key scopes and external ingestion idempotency, then persisted-data UI/reporting and runtime fixtures. The UI must not advertise connectors that only have an interface declaration.

## Concrete risks found in existing source

- `src/lib/domain/contracts.ts` validates only USD and writes `currency: "usd"`. Schema widening alone would leave service assumptions unchanged.
- `src/lib/verification/engine.ts` queries deliverables/allocations per contract. Its content hash includes source identity and version, so it is an integrity hash, not a stable content-only cross-vendor similarity fingerprint.
- `src/lib/payments/refunds-and-connect.ts` creates Express accounts with `country: "US"`; international onboarding must derive an authorised vendor country and confirm account eligibility.
- The same service marks transfer records `PAID` immediately after `stripe.transfers.create` while `stripePayoutId` remains null. A connected-account transfer is not evidence of completed bank payout; v3 must distinguish these states.
- `src/lib/analytics/reporting.ts` selects reporting contracts by contract creation date, then aggregates all their settlements/refunds. Financial period reporting needs event-date allocation rather than treating creation date as settlement period.

## External dependency evidence

Safe configuration inspection found nonempty Stripe secret/publishable/webhook settings and a nonempty OpenAI key entry. Values were not printed and validity was not checked. The old limitations document's claim that OpenAI credentials are absent is therefore stale and must not be repeated as current fact.

No PostgreSQL/Supabase or SMTP/Resend variable entries were found in the inspected `.env.local`; environment inheritance was not exhaustively assessed. Existing documentation reports Connect disabled on the supplied test account and prior real Stripe sandbox tests. Current capability and credential validity require fresh authorised probes before classifying them as current blockers.

OCR/extraction, FX, financial detection, invoices, audit cases and scoped external APIs are **local implementation gaps**, not credential blockers. Reliable market FX data is optional when an authorised agreed historical rate is supplied; the engine must still block missing-rate conversions.

## Verification order

Run existing repository-mandated commands (`npm test`, `npm run typecheck`, `npm run lint`, `npm run build`) to establish the preserved baseline. Add tests in dependency order: currency/exponents/rounding; assignment entitlement and legitimate repetition; invoice arithmetic and extraction review; historical partial/ambiguous payment matching; rules; overlapping allocations; approvals/concurrency; tenant isolation/evidence tampering; provider failure/reconciliation; complete browser procurement journey and fixture evidence.

Update every row above with implementation paths and exact executed test evidence as work lands. Until then, the v3 release gate remains open.
