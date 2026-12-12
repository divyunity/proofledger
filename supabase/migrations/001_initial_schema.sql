-- ProofLedger PostgreSQL / Supabase Migration (Aligned with SQLite Runtime Schema)
-- Note: Local runtime executes against SQLite via the Repository abstraction;
-- this migration defines the matching Supabase PostgreSQL schema, constraints, and RLS baseline.

CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('BUYER', 'VENDOR', 'QA', 'PLATFORM')),
  is_demo_workspace BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  buyer_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  vendor_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  vendor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewer_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  workspace_scope TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (workspace_scope IN ('DEMO', 'SANDBOX')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ordered_quantity INTEGER NOT NULL CHECK (ordered_quantity > 0),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor > 0),
  maximum_amount_minor BIGINT NOT NULL CHECK (maximum_amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  settlement_mode TEXT NOT NULL DEFAULT 'MANUAL_CAPTURE' CHECK (settlement_mode IN ('MANUAL_CAPTURE', 'METERED_BILLING')),
  status TEXT NOT NULL CHECK (status IN (
    'DRAFT', 'AWAITING_AUTHORISATION', 'AUTHORISED', 'SUBMITTED', 'VERIFIED',
    'REVIEW_REQUIRED', 'APPROVED', 'CAPTURE_PENDING', 'SETTLED', 'RELEASED',
    'PAYMENT_FAILED', 'AUTHORISATION_EXPIRED', 'CANCELLED', 'RECONCILIATION_REQUIRED'
  )),
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version >= 1),
  active_policy_id TEXT,
  stripe_payment_intent_id TEXT,
  authorised_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (authorised_amount_minor >= 0),
  authorisation_expires_at TIMESTAMPTZ,
  payment_gateway TEXT CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contract_members (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, user_id)
);

CREATE TABLE IF NOT EXISTS acceptance_policy_versions (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  rules_json JSONB NOT NULL,
  policy_hash TEXT NOT NULL,
  reference_dataset_hash TEXT NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, version)
);

CREATE TABLE IF NOT EXISTS reference_items (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  source_id TEXT NOT NULL,
  billable_identity TEXT NOT NULL,
  expected_label TEXT,
  reference_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, policy_version, billable_identity)
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submission_number INTEGER NOT NULL CHECK (submission_number >= 1),
  file_name TEXT NOT NULL,
  file_format TEXT NOT NULL CHECK (file_format IN ('json', 'csv')),
  storage_key TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  raw_record_count INTEGER NOT NULL CHECK (raw_record_count > 0),
  status TEXT NOT NULL CHECK (status IN ('UPLOADED', 'VERIFIED', 'FAILED')),
  is_correction BOOLEAN NOT NULL DEFAULT FALSE,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, submission_number)
);

CREATE TABLE IF NOT EXISTS deliverables (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  billable_identity TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  supersedes_deliverable_id TEXT REFERENCES deliverables(id) ON DELETE RESTRICT,
  payload_json JSONB NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'DUPLICATE', 'REVIEW_REQUIRED', 'SUPERSEDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, billable_identity, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deliverables_one_current
  ON deliverables (contract_id, billable_identity)
  WHERE is_current = TRUE;

CREATE TABLE IF NOT EXISTS verification_receipts (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  billable_identity TEXT NOT NULL,
  policy_id TEXT NOT NULL REFERENCES acceptance_policy_versions(id) ON DELETE RESTRICT,
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  verdict TEXT NOT NULL CHECK (verdict IN ('ACCEPTED', 'REJECTED', 'DUPLICATE', 'REVIEW_REQUIRED', 'SUPERSEDED')),
  reason_codes_json JSONB NOT NULL,
  reason_summary TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  verification_method TEXT NOT NULL CHECK (verification_method IN ('DETERMINISTIC', 'HUMAN_REVIEW', 'AI_ADVISORY')),
  reviewer_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  review_justification TEXT,
  billable_amount_minor BIGINT NOT NULL CHECK (billable_amount_minor >= 0),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  superseded_by_receipt_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_one_current
  ON verification_receipts (contract_id, billable_identity)
  WHERE is_current = TRUE;

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  stripe_payment_intent_id TEXT NOT NULL,
  payment_gateway TEXT NOT NULL CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('MANUAL_CAPTURE', 'METERED_BILLING')),
  authorised_amount_minor BIGINT NOT NULL CHECK (authorised_amount_minor >= 0),
  approved_amount_minor BIGINT NOT NULL CHECK (approved_amount_minor >= 0),
  captured_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (captured_amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  receipt_snapshot_hash TEXT NOT NULL,
  excluded_unresolved_count INTEGER NOT NULL DEFAULT 0 CHECK (excluded_unresolved_count >= 0),
  unresolved_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN (
    'SNAPSHOT_CREATED', 'APPROVED', 'CAPTURE_PENDING', 'SETTLED',
    'CANCELLED', 'PAYMENT_FAILED', 'RECONCILIATION_REQUIRED'
  )),
  approved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  reconciled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settlement_items (
  id TEXT PRIMARY KEY,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  verification_receipt_id TEXT NOT NULL REFERENCES verification_receipts(id) ON DELETE RESTRICT,
  billable_identity TEXT NOT NULL,
  billable_amount_minor BIGINT NOT NULL CHECK (billable_amount_minor >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
  UNIQUE (settlement_id, verification_receipt_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_items_active_receipt
  ON settlement_items (verification_receipt_id)
  WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS billable_identity_allocations (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  billable_identity TEXT NOT NULL,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  verification_receipt_id TEXT NOT NULL REFERENCES verification_receipts(id) ON DELETE RESTRICT,
  settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('MANUAL_CAPTURE', 'METERED_BILLING')),
  allocated_amount_minor BIGINT NOT NULL CHECK (allocated_amount_minor >= 0),
  status TEXT NOT NULL CHECK (status IN ('LOCKED', 'SETTLED', 'RELEASED_ON_CANCEL')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_allocations_active_identity
  ON billable_identity_allocations (contract_id, billable_identity)
  WHERE status IN ('LOCKED', 'SETTLED');

CREATE TABLE IF NOT EXISTS stripe_payment_attempts (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('AUTHORIZE', 'REAUTHORIZE', 'CAPTURE', 'CANCEL', 'RECONCILE')),
  payment_gateway TEXT NOT NULL CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  stripe_payment_intent_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN_TIMEOUT')),
  stripe_status TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stripe_events (
  stripe_event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  livemode BOOLEAN NOT NULL,
  payment_intent_id TEXT,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE SET NULL,
  processing_status TEXT NOT NULL CHECK (processing_status IN (
    'PROCESSED', 'IGNORED_DUPLICATE', 'RECONCILIATION_MISMATCH', 'REJECTED_LIVEMODE', 'UNMATCHED'
  )),
  payload_hash TEXT NOT NULL,
  error_message TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no >= 1),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN', 'SYSTEM')),
  event_type TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  previous_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, sequence_no)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_role TEXT NOT NULL CHECK (recipient_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  destination_path TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_user_id, dedupe_key)
);

-- Baseline RLS enablement for Supabase PostgreSQL deployments;
-- Private reference_items and raw storage buckets are strictly server-service-role only.
ALTER TABLE reference_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
