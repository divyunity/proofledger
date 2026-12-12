# ProofLedger v2.0 — Comprehensive Test Plan

1. **Unit Tests (`Vitest`):**
   - Monetary minor-unit calculations, platform fee splits, refund & credit adjustment math
   - Verification 7-step precedence, case-sensitivity normalization, schema bounds
   - Canonical JSON & SHA-256 hash chain verification
   - Contract state machine & negotiation/amendment transitions
   - RBAC capability matrix & ground-truth redaction checks
2. **Integration Tests (`Vitest`):**
   - SQLite & PostgreSQL schema parity, unique allocation constraints, rollback safety
   - Authentication flows (register, verify email, login, session revocation, password reset, suspension)
   - Cross-organisation isolation & invitation acceptance
   - Private storage upload/download & integrity tampering block
   - Concurrent audit-chain appends & idempotent outbox/job retries
   - Dispute escalation, post-settlement adjustment invoices, and refund accounting
3. **External Sandbox Tests (Live APIs where credentials/capabilities exist):**
   - Stripe PaymentIntents (`manual` capture, partial capture `$17` of `$20`, cancel, reauth, webhooks via Stripe CLI)
   - Stripe Billing (Customer, Product/Price, Billing Meter, Meter Event, Usage Subscription, Invoice)
   - Stripe Refunds (`stripe.refunds.create` + webhook reconciliation)
   - Stripe Connect (flagged `Blocked` until Connect is activated on account)
   - OpenAI Advisory & Email Outbox (flagged `Blocked` until credentials provided)
4. **End-to-End Browser Tests (`Playwright`):**
   - Full UI workflows across Buyer, Vendor, Reviewer, and Admin portals
   - Console error = `0`, failed unexpected network calls = `0`, keyboard/focus navigation verified
