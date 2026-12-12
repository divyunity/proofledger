export const SQLITE_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('BUYER', 'VENDOR', 'QA', 'PLATFORM')),
  is_demo_workspace INTEGER NOT NULL DEFAULT 0 CHECK (is_demo_workspace IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  buyer_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  vendor_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  vendor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewer_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  workspace_scope TEXT NOT NULL DEFAULT 'DEMO' CHECK (workspace_scope IN ('DEMO', 'SANDBOX')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ordered_quantity INTEGER NOT NULL CHECK (ordered_quantity > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor > 0),
  maximum_amount_minor INTEGER NOT NULL CHECK (maximum_amount_minor > 0),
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
  authorised_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (authorised_amount_minor >= 0),
  authorisation_expires_at TEXT,
  payment_gateway TEXT CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contract_members (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  created_at TEXT NOT NULL,
  UNIQUE (contract_id, user_id)
);

CREATE TABLE IF NOT EXISTS acceptance_policy_versions (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  rules_json TEXT NOT NULL,
  policy_hash TEXT NOT NULL,
  reference_dataset_hash TEXT NOT NULL,
  locked_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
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
  created_at TEXT NOT NULL,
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
  is_correction INTEGER NOT NULL DEFAULT 0 CHECK (is_correction IN (0, 1)),
  submitted_at TEXT NOT NULL,
  UNIQUE (contract_id, submission_number)
);

CREATE TABLE IF NOT EXISTS deliverables (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  billable_identity TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1)),
  supersedes_deliverable_id TEXT REFERENCES deliverables(id) ON DELETE SET NULL,
  payload_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'DUPLICATE', 'REVIEW_REQUIRED', 'SUPERSEDED')),
  created_at TEXT NOT NULL,
  UNIQUE (contract_id, billable_identity, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deliverables_one_current
  ON deliverables (contract_id, billable_identity)
  WHERE is_current = 1;

CREATE TABLE IF NOT EXISTS verification_receipts (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  billable_identity TEXT NOT NULL,
  policy_id TEXT NOT NULL REFERENCES acceptance_policy_versions(id) ON DELETE CASCADE,
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  verdict TEXT NOT NULL CHECK (verdict IN ('ACCEPTED', 'REJECTED', 'DUPLICATE', 'REVIEW_REQUIRED', 'SUPERSEDED')),
  reason_codes_json TEXT NOT NULL,
  reason_summary TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  verification_method TEXT NOT NULL CHECK (verification_method IN ('DETERMINISTIC', 'HUMAN_REVIEW', 'AI_ADVISORY')),
  reviewer_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  review_justification TEXT,
  billable_amount_minor INTEGER NOT NULL CHECK (billable_amount_minor >= 0),
  is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1)),
  superseded_by_receipt_id TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_one_current
  ON verification_receipts (contract_id, billable_identity)
  WHERE is_current = 1;

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  stripe_payment_intent_id TEXT NOT NULL,
  payment_gateway TEXT NOT NULL CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('MANUAL_CAPTURE', 'METERED_BILLING')),
  authorised_amount_minor INTEGER NOT NULL CHECK (authorised_amount_minor >= 0),
  approved_amount_minor INTEGER NOT NULL CHECK (approved_amount_minor >= 0),
  captured_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (captured_amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  receipt_snapshot_hash TEXT NOT NULL,
  excluded_unresolved_count INTEGER NOT NULL DEFAULT 0 CHECK (excluded_unresolved_count >= 0),
  unresolved_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (unresolved_acknowledged IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN (
    'SNAPSHOT_CREATED', 'APPROVED', 'CAPTURE_PENDING', 'SETTLED',
    'CANCELLED', 'PAYMENT_FAILED', 'RECONCILIATION_REQUIRED'
  )),
  approved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  reconciled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settlement_items (
  id TEXT PRIMARY KEY,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  verification_receipt_id TEXT NOT NULL REFERENCES verification_receipts(id) ON DELETE CASCADE,
  billable_identity TEXT NOT NULL,
  billable_amount_minor INTEGER NOT NULL CHECK (billable_amount_minor >= 0),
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
  verification_receipt_id TEXT NOT NULL REFERENCES verification_receipts(id) ON DELETE CASCADE,
  settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('MANUAL_CAPTURE', 'METERED_BILLING')),
  allocated_amount_minor INTEGER NOT NULL CHECK (allocated_amount_minor >= 0),
  status TEXT NOT NULL CHECK (status IN ('LOCKED', 'SETTLED', 'RELEASED_ON_CANCEL')),
  created_at TEXT NOT NULL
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
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN_TIMEOUT')),
  stripe_status TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stripe_events (
  stripe_event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  livemode INTEGER NOT NULL CHECK (livemode IN (0, 1)),
  payment_intent_id TEXT,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE SET NULL,
  processing_status TEXT NOT NULL CHECK (processing_status IN (
    'PROCESSED', 'IGNORED_DUPLICATE', 'RECONCILIATION_MISMATCH', 'REJECTED_LIVEMODE', 'UNMATCHED'
  )),
  payload_hash TEXT NOT NULL,
  error_message TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no >= 1),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN', 'SYSTEM')),
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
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
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (recipient_user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_deliverables_submission ON deliverables (submission_id);
CREATE INDEX IF NOT EXISTS idx_receipts_submission ON verification_receipts (submission_id);
CREATE INDEX IF NOT EXISTS idx_settlements_contract ON settlements (contract_id);
CREATE INDEX IF NOT EXISTS idx_settlements_pi ON settlements (stripe_payment_intent_id);

CREATE TABLE IF NOT EXISTS simulated_payment_intents (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  amount_capturable_minor INTEGER NOT NULL DEFAULT 0 CHECK (amount_capturable_minor >= 0),
  amount_received_minor INTEGER NOT NULL DEFAULT 0 CHECK (amount_received_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  capture_method TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL CHECK (status IN ('requires_payment_method', 'requires_capture', 'succeeded', 'canceled')),
  client_secret TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export const SQLITE_V2_ALTER_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: "organisations", column: "slug", ddl: "ALTER TABLE organisations ADD COLUMN slug TEXT" },
  { table: "organisations", column: "description", ddl: "ALTER TABLE organisations ADD COLUMN description TEXT NOT NULL DEFAULT ''" },
  { table: "organisations", column: "service_capabilities_json", ddl: "ALTER TABLE organisations ADD COLUMN service_capabilities_json TEXT NOT NULL DEFAULT '[]'" },
  { table: "organisations", column: "stripe_customer_id", ddl: "ALTER TABLE organisations ADD COLUMN stripe_customer_id TEXT" },
  { table: "organisations", column: "stripe_connect_account_id", ddl: "ALTER TABLE organisations ADD COLUMN stripe_connect_account_id TEXT" },
  { table: "organisations", column: "connect_status", ddl: "ALTER TABLE organisations ADD COLUMN connect_status TEXT NOT NULL DEFAULT 'NOT_STARTED'" },
  { table: "organisations", column: "is_suspended", ddl: "ALTER TABLE organisations ADD COLUMN is_suspended INTEGER NOT NULL DEFAULT 0" },
  { table: "users", column: "password_hash", ddl: "ALTER TABLE users ADD COLUMN password_hash TEXT" },
  { table: "users", column: "email_verified_at", ddl: "ALTER TABLE users ADD COLUMN email_verified_at TEXT" },
  { table: "users", column: "status", ddl: "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'" },
  { table: "users", column: "deleted_at", ddl: "ALTER TABLE users ADD COLUMN deleted_at TEXT" },
];

export const SQLITE_V2_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS organisation_members (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (organisation_id, user_id)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_address TEXT,
  revoked_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFY', 'PASSWORD_RESET')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organisation_invitations (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  organisation_id TEXT REFERENCES organisations(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARN', 'HIGH')),
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contract_v2_metadata (
  contract_id TEXT PRIMARY KEY REFERENCES contracts(id) ON DELETE CASCADE,
  pricing_model TEXT NOT NULL DEFAULT 'PER_UNIT' CHECK (pricing_model IN ('PER_UNIT', 'FIXED_PRICE', 'MILESTONE')),
  billing_cadence TEXT NOT NULL DEFAULT 'BATCH' CHECK (billing_cadence IN ('BATCH', 'RECURRING_USAGE', 'MILESTONE')),
  negotiation_status TEXT NOT NULL DEFAULT 'MUTUALLY_ACCEPTED'
    CHECK (negotiation_status IN ('DRAFT', 'PENDING_VENDOR', 'PENDING_BUYER', 'MUTUALLY_ACCEPTED', 'REJECTED')),
  adapter_type TEXT NOT NULL DEFAULT 'DATA_ANNOTATION'
    CHECK (adapter_type IN ('DATA_ANNOTATION', 'TRANSCRIPTION', 'TRANSLATION', 'SOFTWARE_QA', 'DOCUMENT_EXTRACTION')),
  platform_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_bps >= 0 AND platform_fee_bps <= 5000),
  buyer_accepted_at TEXT,
  vendor_accepted_at TEXT,
  stripe_customer_id TEXT,
  stripe_product_id TEXT,
  stripe_price_id TEXT,
  stripe_meter_id TEXT,
  stripe_meter_event_name TEXT,
  stripe_subscription_id TEXT
);

CREATE TABLE IF NOT EXISTS contract_negotiation_events (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN', 'SYSTEM')),
  action TEXT NOT NULL CHECK (action IN ('PROPOSE', 'COUNTER', 'ACCEPT', 'REJECT', 'AMEND')),
  proposed_terms_json TEXT NOT NULL DEFAULT '{}',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contract_milestones (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL CHECK (sequence_no >= 1),
  title TEXT NOT NULL,
  target_quantity INTEGER NOT NULL CHECK (target_quantity > 0),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUBMITTED', 'VERIFIED', 'SETTLED')),
  due_date TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (contract_id, sequence_no)
);

CREATE TABLE IF NOT EXISTS disputes (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  verification_receipt_id TEXT NOT NULL REFERENCES verification_receipts(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  opened_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  opened_role TEXT NOT NULL CHECK (opened_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  reason_code TEXT NOT NULL,
  description TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'BUYER_RESPONDED', 'UNDER_REVIEW', 'RESOLVED_ACCEPTED', 'RESOLVED_REJECTED', 'CLOSED')),
  assigned_reviewer_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  buyer_response TEXT,
  resolution_summary TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispute_messages (
  id TEXT PRIMARY KEY,
  dispute_id TEXT NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  author_role TEXT NOT NULL CHECK (author_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN', 'SYSTEM')),
  body TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_usage_reports (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE SET NULL,
  verification_receipt_id TEXT NOT NULL UNIQUE REFERENCES verification_receipts(id) ON DELETE RESTRICT,
  billable_identity TEXT NOT NULL,
  stripe_meter_event_id TEXT NOT NULL UNIQUE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('REPORTED', 'INVOICED', 'FAILED')),
  created_at TEXT NOT NULL,
  UNIQUE (contract_id, billable_identity)
);

CREATE TABLE IF NOT EXISTS stripe_invoices (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE SET NULL,
  stripe_invoice_id TEXT NOT NULL UNIQUE,
  stripe_customer_id TEXT NOT NULL,
  amount_due_minor INTEGER NOT NULL CHECK (amount_due_minor >= 0),
  amount_paid_minor INTEGER NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE')),
  hosted_invoice_url TEXT,
  invoice_pdf_url TEXT,
  period_start TEXT,
  period_end TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refunds_and_adjustments (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('REFUND', 'CREDIT_ADJUSTMENT', 'DEBIT_ADJUSTMENT')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  reason TEXT NOT NULL,
  stripe_refund_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connect_transfers_and_payouts (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT NOT NULL REFERENCES settlements(id) ON DELETE RESTRICT,
  vendor_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  stripe_connect_account_id TEXT,
  stripe_transfer_id TEXT UNIQUE,
  stripe_payout_id TEXT,
  gross_amount_minor INTEGER NOT NULL CHECK (gross_amount_minor >= 0),
  platform_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  net_amount_minor INTEGER NOT NULL CHECK (net_amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'BLOCKED_NOT_ELIGIBLE')),
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_enabled INTEGER NOT NULL DEFAULT 1 CHECK (email_enabled IN (0, 1)),
  in_app_enabled INTEGER NOT NULL DEFAULT 1 CHECK (in_app_enabled IN (0, 1)),
  marketing_enabled INTEGER NOT NULL DEFAULT 0 CHECK (marketing_enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  template_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'BLOCKED_NO_PROVIDER')),
  provider TEXT,
  provider_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  contract_id TEXT REFERENCES contracts(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
  attempts INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_config (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_alerts (
  id TEXT PRIMARY KEY,
  recipient_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_role TEXT NOT NULL CHECK (recipient_role IN ('BUYER', 'VENDOR', 'REVIEWER', 'ADMIN')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  destination_path TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (recipient_user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_deliverables_submission ON deliverables (submission_id);
CREATE INDEX IF NOT EXISTS idx_receipts_submission ON verification_receipts (submission_id);
CREATE INDEX IF NOT EXISTS idx_settlements_contract ON settlements (contract_id);
CREATE INDEX IF NOT EXISTS idx_settlements_pi ON settlements (stripe_payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_disputes_contract ON disputes (contract_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_email_outbox_user ON email_outbox (user_id);
CREATE INDEX IF NOT EXISTS idx_billing_usage_contract ON billing_usage_reports (contract_id);
`;

export const SQLITE_STRIPE_FIRST_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS stripe_capability_snapshots (
  id TEXT PRIMARY KEY,
  payment_mode TEXT NOT NULL,
  account_id TEXT,
  country TEXT,
  default_currency TEXT,
  api_version TEXT NOT NULL,
  charges_enabled INTEGER NOT NULL DEFAULT 0 CHECK (charges_enabled IN (0, 1)),
  payouts_enabled INTEGER NOT NULL DEFAULT 0 CHECK (payouts_enabled IN (0, 1)),
  connect_enabled INTEGER NOT NULL DEFAULT 0 CHECK (connect_enabled IN (0, 1)),
  connect_blocker TEXT,
  fx_quotes_supported INTEGER NOT NULL DEFAULT 0 CHECK (fx_quotes_supported IN (0, 1)),
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buyer_payment_methods (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  stripe_customer_id TEXT NOT NULL,
  stripe_setup_intent_id TEXT,
  stripe_payment_method_id TEXT NOT NULL UNIQUE,
  brand TEXT,
  last4 TEXT,
  exp_month INTEGER,
  exp_year INTEGER,
  funding TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DETACHED')),
  consent_recorded_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_buyer_pm_org ON buyer_payment_methods (organisation_id);

CREATE TABLE IF NOT EXISTS connect_onboarding_sessions (
  id TEXT PRIMARY KEY,
  vendor_org_id TEXT NOT NULL UNIQUE REFERENCES organisations(id) ON DELETE CASCADE,
  stripe_connect_account_id TEXT NOT NULL UNIQUE,
  country TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('express', 'custom')),
  charges_enabled INTEGER NOT NULL DEFAULT 0 CHECK (charges_enabled IN (0, 1)),
  payouts_enabled INTEGER NOT NULL DEFAULT 0 CHECK (payouts_enabled IN (0, 1)),
  transfers_capability TEXT NOT NULL DEFAULT 'inactive',
  requirements_json TEXT NOT NULL DEFAULT '[]',
  requirements_disabled_reason TEXT,
  last_account_link_url TEXT,
  account_link_expires_at TEXT,
  last_synced_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settlement_plans (
  id TEXT PRIMARY KEY,
  buyer_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  workspace_scope TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (workspace_scope IN ('DEMO', 'SANDBOX')),
  title TEXT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'DRAFT', 'RISK_HOLD', 'APPROVED', 'CAPTURE_PENDING',
    'CAPTURED_DISTRIBUTING', 'PARTIALLY_DISTRIBUTED', 'SETTLED', 'FAILED', 'CANCELLED'
  )),
  payment_gateway TEXT NOT NULL CHECK (payment_gateway IN ('STRIPE_SANDBOX', 'LOCAL_SIMULATOR')),
  fee_funding_policy TEXT NOT NULL CHECK (fee_funding_policy IN ('BUYER_ABSORBS_FEES', 'DEDUCT_PLATFORM_FEE_FROM_GROSS')),
  authorised_amount_minor INTEGER NOT NULL CHECK (authorised_amount_minor >= 0),
  verified_capture_minor INTEGER NOT NULL DEFAULT 0 CHECK (verified_capture_minor >= 0),
  uncaptured_authorisation_minor INTEGER NOT NULL DEFAULT 0 CHECK (uncaptured_authorisation_minor >= 0),
  total_gross_vendor_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_gross_vendor_minor >= 0),
  platform_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  provider_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (provider_fee_minor >= 0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  net_distributable_minor INTEGER NOT NULL DEFAULT 0 CHECK (net_distributable_minor >= 0),
  stripe_customer_id TEXT,
  stripe_payment_intent_id TEXT,
  stripe_charge_id TEXT,
  transfer_group TEXT NOT NULL UNIQUE,
  snapshot_hash TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  approved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  executed_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_settlement_plans_buyer ON settlement_plans (buyer_org_id, workspace_scope);

CREATE TABLE IF NOT EXISTS settlement_plan_allocations (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES settlement_plans(id) ON DELETE CASCADE,
  vendor_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  vendor_name TEXT NOT NULL,
  vendor_country TEXT NOT NULL,
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  settlement_id TEXT REFERENCES settlements(id) ON DELETE SET NULL,
  audit_case_id TEXT,
  source_currency TEXT NOT NULL,
  target_currency TEXT NOT NULL,
  fx_rate_numerator TEXT,
  fx_rate_denominator TEXT,
  fx_rate_provenance TEXT,
  invoiced_minor INTEGER NOT NULL CHECK (invoiced_minor >= 0),
  verified_gross_minor INTEGER NOT NULL CHECK (verified_gross_minor >= 0),
  eligibility_pct_bps INTEGER NOT NULL CHECK (eligibility_pct_bps >= 0 AND eligibility_pct_bps <= 10000),
  platform_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  net_transfer_minor INTEGER NOT NULL CHECK (net_transfer_minor >= 0),
  destination_connect_account_id TEXT,
  transfer_status TEXT NOT NULL CHECK (transfer_status IN (
    'PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'BLOCKED_NOT_ELIGIBLE', 'PARTIALLY_REVERSED', 'REVERSED'
  )),
  stripe_transfer_id TEXT UNIQUE,
  reversed_minor INTEGER NOT NULL DEFAULT 0 CHECK (reversed_minor >= 0),
  error_message TEXT,
  evidence_receipt_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (plan_id, vendor_org_id, contract_id)
);

CREATE INDEX IF NOT EXISTS idx_plan_alloc_plan ON settlement_plan_allocations (plan_id);
CREATE INDEX IF NOT EXISTS idx_plan_alloc_contract ON settlement_plan_allocations (contract_id);

CREATE TABLE IF NOT EXISTS risk_assessments (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('CONTRACT', 'SETTLEMENT_PLAN')),
  entity_id TEXT NOT NULL,
  contract_id TEXT REFERENCES contracts(id) ON DELETE CASCADE,
  plan_id TEXT REFERENCES settlement_plans(id) ON DELETE CASCADE,
  payment_intent_id TEXT,
  stripe_charge_id TEXT,
  stripe_radar_json TEXT NOT NULL,
  pl_risk_signals_json TEXT NOT NULL,
  combined_decision TEXT NOT NULL CHECK (combined_decision IN ('ALLOW', 'HOLD_FOR_REVIEW', 'ADJUST_AMOUNT', 'REJECT')),
  decision_reasons_json TEXT NOT NULL DEFAULT '[]',
  overridden_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  override_role TEXT,
  override_reason TEXT,
  evaluated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_risk_entity ON risk_assessments (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS stripe_balance_transactions (
  id TEXT PRIMARY KEY,
  source_stripe_id TEXT NOT NULL,
  contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL,
  plan_id TEXT REFERENCES settlement_plans(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  fee_minor INTEGER NOT NULL,
  net_minor INTEGER NOT NULL,
  exchange_rate TEXT,
  reporting_category TEXT NOT NULL,
  status TEXT NOT NULL,
  available_on TEXT,
  synced_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bt_contract ON stripe_balance_transactions (contract_id);
CREATE INDEX IF NOT EXISTS idx_bt_plan ON stripe_balance_transactions (plan_id);

CREATE TABLE IF NOT EXISTS transfer_reversals (
  id TEXT PRIMARY KEY,
  allocation_id TEXT NOT NULL REFERENCES settlement_plan_allocations(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES settlement_plans(id) ON DELETE CASCADE,
  vendor_org_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE RESTRICT,
  stripe_transfer_id TEXT NOT NULL,
  stripe_reversal_id TEXT UNIQUE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED', 'BLOCKED_INSUFFICIENT_FUNDS', 'BLOCKED_NOT_ELIGIBLE')),
  error_message TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tr_rev_alloc ON transfer_reversals (allocation_id);

CREATE TABLE IF NOT EXISTS stripe_payment_disputes (
  id TEXT PRIMARY KEY,
  stripe_dispute_id TEXT NOT NULL UNIQUE,
  stripe_charge_id TEXT,
  stripe_payment_intent_id TEXT,
  contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL,
  plan_id TEXT REFERENCES settlement_plans(id) ON DELETE SET NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  evidence_due_by TEXT,
  has_evidence INTEGER NOT NULL DEFAULT 0 CHECK (has_evidence IN (0, 1)),
  past_due INTEGER NOT NULL DEFAULT 0 CHECK (past_due IN (0, 1)),
  evidence_packet_json TEXT NOT NULL DEFAULT '{}',
  evidence_packet_hash TEXT,
  submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_saas_subscriptions (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL UNIQUE REFERENCES organisations(id) ON DELETE CASCADE,
  plan_tier TEXT NOT NULL CHECK (plan_tier IN ('STARTER', 'GROWTH', 'ENTERPRISE')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT UNIQUE,
  stripe_meter_id TEXT,
  stripe_meter_event_name TEXT,
  stripe_price_id TEXT,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  status TEXT NOT NULL CHECK (status IN ('INACTIVE', 'ACTIVE', 'PAST_DUE', 'CANCELED')),
  current_period_start TEXT,
  current_period_end TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_usage_meters (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES platform_saas_subscriptions(id) ON DELETE CASCADE,
  metric_type TEXT NOT NULL CHECK (metric_type IN ('VERIFIED_TASK', 'AUDITED_INVOICE', 'SETTLEMENT_PLAN_RUN')),
  reference_entity_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  stripe_meter_event_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('REPORTED', 'FAILED', 'BLOCKED_NO_SUBSCRIPTION')),
  error_message TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (organisation_id, metric_type, reference_entity_id)
);

CREATE TABLE IF NOT EXISTS financial_operation_jobs (
  id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'PLAN_CAPTURE', 'VENDOR_TRANSFER', 'TRANSFER_REVERSAL', 'BALANCE_RECONCILIATION', 'DISPUTE_EVIDENCE_SUBMIT'
  )),
  entity_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'RETRY_SCHEDULED')),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
