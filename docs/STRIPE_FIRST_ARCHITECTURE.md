# ProofLedger — Stripe-First Programmable Financial Infrastructure

**Tagline:** Every payment. Verified. Justified. Proven.

## 1. Architecture Overview

ProofLedger embeds Stripe across the entire B2B outsourcing financial lifecycle while preserving ProofLedger's deterministic verification, cross-vendor invoice auditing, dual-layer fraud detection, and cryptographic SHA-256 evidence ledger.

| Layer | Responsibility | Key Modules |
|---|---|---|
| **ProofLedger Intelligence** | Deliverable schema, duplicate & ground-truth verification, cross-vendor & prior-paid invoice auditing | `src/lib/domain/contracts.ts`, `src/lib/audit/v3-domain.ts` |
| **Dual-Layer Risk Engine** | Combines real Stripe `Charge.outcome` / Radar state with ProofLedger work/audit findings (`ALLOW`, `HOLD_FOR_REVIEW`, `ADJUST_AMOUNT`, `REJECT`) | `src/lib/stripe/dual-risk.ts` |
| **Programmable Settlement Engine** | Builds immutable-by-application Verified Settlement Plans across 1 buyer and N vendor contracts (`MANUAL_CAPTURE`, integer minor units) | `src/lib/stripe/settlement-plan.ts` |
| **Stripe Financial Infrastructure** | Capability discovery, Buyer `Customer` + `SetupIntent` + Portal, Vendor Connect `AccountLinks`, `PaymentIntent` partial capture, Separate Charges & Transfers, `BalanceTransaction` fee/FX reconciliation, `TransferReversal`, `Dispute` evidence packets, Platform SaaS Billing Meters | `src/lib/stripe/*.ts` |
| **Tamper-Evident Evidence Ledger** | SHA-256 canonical receipts, snapshot hashes, transactionally serialized monotonic `audit_events` hash chain | `src/lib/crypto/hash.ts`, `src/lib/integrity/verify.ts` |

## 2. Database Entities (`005_stripe_first_infrastructure.sql` & SQLite Mirror)

- `stripe_capability_snapshots`: Live platform account probe snapshots.
- `buyer_payment_methods`: Masked card metadata (`brand`, `last4`, `exp_month`, `exp_year`) with SetupIntent reference & consent timestamp (no raw PAN/CVC ever stored).
- `connect_onboarding_sessions`: Vendor Connect Express/Custom onboarding state, capabilities, and `requirements_currently_due`.
- `settlement_plans` & `settlement_plan_allocations`: Frozen multi-vendor settlement snapshots, transfer groups, eligibility bps, platform fees, and per-vendor transfer status.
- `risk_assessments`: Dual-layer Stripe Radar + ProofLedger signal evaluations and explicit override audit trail.
- `stripe_balance_transactions`: Provider-reconciled charges, actual processing fees (`fee_minor`), net funds, transfers, refunds, and exchange rates.
- `transfer_reversals`: Partial/full transfer reversals with insufficient-funds blocking.
- `stripe_payment_disputes`: Stripe payment disputes with SHA-256 PBW evidence packets (never leaking `reference_items.expected_label`).
- `platform_saas_subscriptions` & `platform_usage_meters`: ProofLedger's own SaaS usage billing separated from vendor payouts.
- `financial_operation_jobs`: Durable state-machine orchestration records for idempotent capture, transfer, reversal, and dispute submission retries.

## 3. Funds-Flow & Isolation Invariants

1. **Strict Mutual Exclusivity:** `MANUAL_CAPTURE` settlement plans never overlap with `METERED_BILLING` contract subscriptions for the same billable identities.
2. **No Unfunded Transfers:** Transfers are created only after `PaymentIntent` capture succeeds and aggregate vendor transfers cannot exceed `net_distributable_minor`.
3. **Partial Completion & Targeted Recovery:** If Vendor A & B transfers succeed and Vendor C fails, the plan moves to `PARTIALLY_DISTRIBUTED`, preserves A & B's `stripe_transfer_id`s, and retries only failed/blocked allocations.
4. **Platform Revenue vs Vendor Payouts:** ProofLedger SaaS metered subscriptions (`platform_saas_subscriptions`) are billed to buyer workspaces separately from contract vendor payouts.
