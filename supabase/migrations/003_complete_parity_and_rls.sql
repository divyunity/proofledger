-- ProofLedger v2.1 PostgreSQL Parity, Cascade Cleanup & RLS Policies

-- 1. Missing SQLite parity tables for isolated simulator intents and platform alerts
CREATE TABLE IF NOT EXISTS simulated_payment_intents (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  amount_capturable_minor BIGINT NOT NULL DEFAULT 0 CHECK (amount_capturable_minor >= 0),
  amount_received_minor BIGINT NOT NULL DEFAULT 0 CHECK (amount_received_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  capture_method TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL CHECK (status IN ('requires_payment_method', 'requires_capture', 'succeeded', 'canceled')),
  client_secret TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_user_id, dedupe_key)
);

-- 2. Fix intra-contract ON DELETE RESTRICT constraints that block fixture cleanup cascades
ALTER TABLE deliverables DROP CONSTRAINT IF EXISTS deliverables_supersedes_deliverable_id_fkey;
ALTER TABLE deliverables
  ADD CONSTRAINT deliverables_supersedes_deliverable_id_fkey
  FOREIGN KEY (supersedes_deliverable_id) REFERENCES deliverables(id) ON DELETE SET NULL;

ALTER TABLE verification_receipts DROP CONSTRAINT IF EXISTS verification_receipts_policy_id_fkey;
ALTER TABLE verification_receipts
  ADD CONSTRAINT verification_receipts_policy_id_fkey
  FOREIGN KEY (policy_id) REFERENCES acceptance_policy_versions(id) ON DELETE CASCADE;

ALTER TABLE settlement_items DROP CONSTRAINT IF EXISTS settlement_items_verification_receipt_id_fkey;
ALTER TABLE settlement_items
  ADD CONSTRAINT settlement_items_verification_receipt_id_fkey
  FOREIGN KEY (verification_receipt_id) REFERENCES verification_receipts(id) ON DELETE CASCADE;

ALTER TABLE billable_identity_allocations DROP CONSTRAINT IF EXISTS billable_identity_allocations_verification_receipt_id_fkey;
ALTER TABLE billable_identity_allocations
  ADD CONSTRAINT billable_identity_allocations_verification_receipt_id_fkey
  FOREIGN KEY (verification_receipt_id) REFERENCES verification_receipts(id) ON DELETE CASCADE;

ALTER TABLE billing_usage_reports DROP CONSTRAINT IF EXISTS billing_usage_reports_verification_receipt_id_fkey;
ALTER TABLE billing_usage_reports
  ADD CONSTRAINT billing_usage_reports_verification_receipt_id_fkey
  FOREIGN KEY (verification_receipt_id) REFERENCES verification_receipts(id) ON DELETE CASCADE;

ALTER TABLE refunds_and_adjustments DROP CONSTRAINT IF EXISTS refunds_and_adjustments_settlement_id_fkey;
ALTER TABLE refunds_and_adjustments
  ADD CONSTRAINT refunds_and_adjustments_settlement_id_fkey
  FOREIGN KEY (settlement_id) REFERENCES settlements(id) ON DELETE CASCADE;

ALTER TABLE connect_transfers_and_payouts DROP CONSTRAINT IF EXISTS connect_transfers_and_payouts_settlement_id_fkey;
ALTER TABLE connect_transfers_and_payouts
  ADD CONSTRAINT connect_transfers_and_payouts_settlement_id_fkey
  FOREIGN KEY (settlement_id) REFERENCES settlements(id) ON DELETE CASCADE;

-- 3. Align contracts workspace_scope default with SQLite ('DEMO')
ALTER TABLE contracts ALTER COLUMN workspace_scope SET DEFAULT 'DEMO';

-- 4. Secondary performance indexes on FK and query lookup columns
CREATE INDEX IF NOT EXISTS idx_deliverables_submission ON deliverables (submission_id);
CREATE INDEX IF NOT EXISTS idx_receipts_submission ON verification_receipts (submission_id);
CREATE INDEX IF NOT EXISTS idx_settlements_contract ON settlements (contract_id);
CREATE INDEX IF NOT EXISTS idx_settlements_pi ON settlements (stripe_payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_disputes_contract ON disputes (contract_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_email_outbox_user ON email_outbox (user_id);
CREATE INDEX IF NOT EXISTS idx_billing_usage_contract ON billing_usage_reports (contract_id);

-- 5. Explicit PostgreSQL RLS policies: block PostgREST anon/authenticated direct access
-- while allowing privileged server runtime database roles executing with least-privilege Pool.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'reference_items',
    'contracts',
    'settlements',
    'audit_events',
    'user_sessions',
    'auth_tokens',
    'security_events',
    'disputes',
    'email_outbox'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'proofledger_server_only_' || tbl, tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (current_user NOT IN (''anon'', ''authenticated'')) WITH CHECK (current_user NOT IN (''anon'', ''authenticated''))',
      'proofledger_server_only_' || tbl,
      tbl
    );
  END LOOP;
END
$$;
