# ProofLedger v2.0 — Financial Invariants

1. **Integer Minor Units Only:** All persisted amounts, pricing, allowances, platform fees, refunds, and invoice items use integer minor units (`bigint` in PostgreSQL, `INTEGER` in SQLite). Floating-point dollar values are prohibited in calculations and storage.
2. **Contract Ceiling Bound:** `maximum_amount_minor = ordered_quantity * unit_price_minor` (for per-unit contracts) or agreed fixed/milestone cap. No authorisation or cumulative settlement tranche may exceed the approved ceiling without a mutually signed contract amendment.
3. **Authorisation Is Not Escrow:** Stripe manual-capture `PaymentIntent`s represent revocable holds, not customer custody.
4. **Trusted Source Entitlement:** Payment eligibility derives strictly from buyer-registered `reference_items` source identities, never vendor-invented IDs.
5. **Billable Identity Exclusivity:** `(contract_id, billable_identity)` may be allocated to at most one active or settled financial allocation across receipt versions, corrections, retries, and billing modes (`MANUAL_CAPTURE` vs `METERED_BILLING`).
6. **Frozen Pre-Capture Snapshots:** Capture amounts are computed exclusively on the server from frozen `settlement_items` after verifying SHA-256 integrity across files, deliverables, receipts, snapshots, and the audit chain.
7. **Conservative USD Minimum Policy:** `$0.00` cancels uncaptured holds; `$0.01–$0.49` blocks capture with explicit guidance; `$0.50+` is eligible subject to Stripe validation.
8. **Immutable Financial History:** Settled transactions, invoices, captures, and refunds are never edited or deleted; post-settlement changes execute solely as separate adjustment settlements, credit notes, or Stripe refunds.
9. **Server-Side Reconciliation:** Dataset release requires verified webhook or server-side Stripe API reconciliation confirming exact `amount_received`, `currency`, `livemode=false`, and payment/invoice identity.
10. **AI Advisory Isolation:** AI verification scores or explanations may route records for review or inform reviewers, never auto-accept deliverables or authorise financial charges.
