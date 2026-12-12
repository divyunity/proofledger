# ProofLedger — Database Schema (v2.0)

Aligned schemas exist across both adapters:
- SQLite runtime DDL & v2 incremental migrations: [sqlite-schema.ts](file:///d:/new%20apps/app/src/lib/db/sqlite-schema.ts)
- Supabase PostgreSQL migrations: [001_initial_schema.sql](file:///d:/new%20apps/app/supabase/migrations/001_initial_schema.sql) and [002_v2_ecosystem.sql](file:///d:/new%20apps/app/supabase/migrations/002_v2_ecosystem.sql)
- PostgreSQL repository adapter: [postgres-repository.ts](file:///d:/new%20apps/app/src/lib/db/postgres-repository.ts)

## Core Financial & Verification Tables (v1 Foundation)
1. `organisations` — Buyer, Vendor, QA, Platform organisations (`slug`, `description`, `service_capabilities_json`, `stripe_customer_id`, `stripe_connect_account_id`, `connect_status`, `is_demo_workspace`, `is_suspended`).
2. `users` — Role-assigned actors (`BUYER`, `VENDOR`, `REVIEWER`, `ADMIN`) with `password_hash`, `status`, `email_verified_at`.
3. `contracts` — Commercial terms (`ordered_quantity`, `unit_price_minor`, `maximum_amount_minor`, `currency = 'usd'`), `settlement_mode`, lifecycle `status`, `workspace_scope` (`DEMO` | `SANDBOX`).
4. `contract_members` — Explicit `(contract_id, user_id)` assignments.
5. `acceptance_policy_versions` — Versioned locked rules JSON, `policy_hash`, `reference_dataset_hash`, `locked_at`.
6. `reference_items` — Strictly private buyer source manifest (`source_id`, `billable_identity`, nullable `expected_label`, `reference_hash`).
7. `submissions` — Dataset uploads (`file_name`, `file_format`, `storage_key`, `file_hash`, `raw_record_count`, `is_correction`).
8. `deliverables` — Versioned deliverable rows (`UNIQUE(contract_id, billable_identity, version)` + partial unique index `WHERE is_current = 1`).
9. `verification_receipts` — Immutable verification evidence rows (`evidence_hash`, `verdict`, `reason_codes_json`, `billable_amount_minor`, partial unique index `WHERE is_current = 1`).
10. `settlements` — Frozen settlement snapshots (`approved_amount_minor`, `captured_amount_minor`, `receipt_snapshot_hash`, `excluded_unresolved_count`, `unresolved_acknowledged`, `payment_gateway`).
11. `settlement_items` — Links frozen receipts (`UNIQUE(verification_receipt_id) WHERE status = 'ACTIVE'`).
12. `billable_identity_allocations` — Enforces financial uniqueness at `(contract_id, billable_identity)` across receipt versions and billing modes (`UNIQUE(contract_id, billable_identity) WHERE status IN ('LOCKED', 'SETTLED')`).
13. `stripe_payment_attempts` — Operation log with unique `idempotency_key`.
14. `stripe_events` — Deduplicated webhook event table (`stripe_event_id` PK).
15. `audit_events` — Transactionally serialized hash-chained ledger (`UNIQUE(contract_id, sequence_no)`, `previous_hash`, `event_hash`).
16. `notifications` — Deduplicated in-app contract alerts (`UNIQUE(recipient_user_id, dedupe_key)`).
17. `simulated_payment_intents` — Isolated local simulator PaymentIntent state (never mixed with real Stripe).

## Ecosystem Tables (v2 Complete Product)
18. `organisation_members` — Multi-org memberships (`UNIQUE(organisation_id, user_id)`).
19. `user_sessions` — Persisted real sessions (`token_hash`, `active_organisation_id`, `revoked_at`, `expires_at`).
20. `auth_tokens` — Single-use opaque SHA-256 hashed tokens (`EMAIL_VERIFY`, `PASSWORD_RESET`).
21. `organisation_invitations` — Tokenized organisation team/vendor invitations.
22. `security_events` — Audited security events (`USER_REGISTERED`, `LOGIN_FAILED`, `ADMIN_SUSPENDED_USER`, `ORG_MEMBER_ROLE_UPDATED`).
23. `contract_v2_metadata` — `pricing_model`, `billing_cadence`, `negotiation_status`, `adapter_type`, `platform_fee_bps`, and provisioned Stripe Billing identifiers.
24. `contract_negotiation_events` — Versioned negotiation history (`PROPOSE`, `COUNTER`, `ACCEPT`, `REJECT`, `AMEND`).
25. `contract_milestones` — Milestone schedule targets (`target_quantity`, `amount_minor`, `status`).
26. `disputes` & `dispute_messages` — Dispute lifecycle (`OPEN` → `BUYER_RESPONDED` → `UNDER_REVIEW` → `RESOLVED_ACCEPTED` | `RESOLVED_REJECTED` | `CLOSED`) with threaded commentary.
27. `billing_usage_reports` — Tracks uniquely metered units (`REPORTED` → `INVOICED`) enforcing no duplicate metering per identity.
28. `stripe_invoices` — Finalized/reconciled Stripe usage invoices (`stripe_invoice_id` unique).
29. `refunds_and_adjustments` — Stripe `REFUND`, `CREDIT_ADJUSTMENT`, and `DEBIT_ADJUSTMENT` ledger (without mutating settled history).
30. `connect_transfers_and_payouts` — Connect transfer attempts, platform fees, net amounts, and capability-gate statuses (`BLOCKED_NOT_ELIGIBLE`).
31. `notification_preferences`, `email_outbox`, & `platform_alerts` — Outbox status tracking (`SENT` | `FAILED` | `BLOCKED_NO_PROVIDER`) and cross-contract alerts.
32. `background_jobs` — Tracked verification batch worker states (`QUEUED` → `RUNNING` → `COMPLETED` | `FAILED`).
33. `system_config` — Admin-governed platform defaults.
