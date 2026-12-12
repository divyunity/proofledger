# ProofLedger v2.0 — Security Model

1. **Authentication & Session Hygiene:**
   - Passwords hashed with `crypto.scryptSync` + per-user 16-byte random salt (or delegated to Supabase Auth when configured).
   - Sessions stored via `HttpOnly`, `SameSite=Lax`, `Secure` (production) signed tokens backed by revocable server session records (supporting suspension & logout-all).
   - Demo role switching (`POST /api/demo/session`) strictly disabled unless `ALLOW_DEMO_MODE=true` in non-production environments and restricted to `is_demo_workspace=1` synthetic accounts.
2. **Authorisation & Multi-Tenant Isolation:**
   - Every API route resolves the authenticated user from server session state (ignoring client-supplied user/org/role fields).
   - Every query and mutation enforces organisation membership (`organisation_members`), contract role assignment (`contract_members`), and role-capability matrix (`BUYER`, `VENDOR`, `REVIEWER`, `ADMIN`).
   - Admins cannot bypass financial invariants, alter settled amounts, or override verification receipts without audited workflows.
3. **Ground-Truth Protection:**
   - `reference_items.expected_label` is restricted to server verification services, authorized Buyer reference management, and authorized Reviewer adjudication views (never exposed in Vendor endpoints, rejection messages, logs, or exports).
4. **Webhooks & External Inputs:**
   - Raw request body (`await request.text()`) verified via `stripe.webhooks.constructEvent()` before JSON deserialization.
   - `livemode === true` events rejected in sandbox mode.
   - Strict Zod schema validation on all inputs; parameterized SQL queries only; CSRF `Origin` validation; per-endpoint rate limiting on auth, uploads, and financial actions.
5. **Private Storage & Tamper-Evident Audit:**
   - Uploaded datasets stored outside `public/` and streamed exclusively through authorized, payment-gated, integrity-checked API handlers.
   - Audit events use serialized transactions (`BEGIN IMMEDIATE` / PostgreSQL `SERIALIZABLE` or advisory lock) with monotonic `sequence_no` and SHA-256 `previous_hash -> event_hash` chains.
