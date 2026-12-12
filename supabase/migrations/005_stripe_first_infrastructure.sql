-- ProofLedger Stripe-First Financial Infrastructure Schema Expansion
-- Supports Buyer PaymentMethods/SetupIntents, Connect Onboarding State,
-- Programmable Multi-Vendor Settlement Plans & Allocations, Dual-Layer Risk Engine,
-- Provider Balance Transactions, Partial Transfer Reversals, Stripe Payment Disputes,
-- Platform SaaS Metering, and Durable Financial Operation Jobs.

CREATE TABLE IF NOT EXISTS stripe_capability_snapshots (
  id TEXT PRIMARY KEY,
  payment_mode TEXT NOT NULL,
  account_id TEXT,
  country TEXT,
  default_currency TEXT,
  api_version TEXT NOT NULL,
  charges_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  payouts_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  connect_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  connect_blocker TEXT,
  fx_quotes_supported BOOLEAN NOT NULL DEFAULT FALSE,
  capabilities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  checked_at TIMESTAMPTZ NOT NULL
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
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DETACHED')),
  consent_recorded_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_buyer_pm_org ON buyer_payment_methods (organisation_id);

CREATE TABLE IF NOT EXISTS connect_onboarding_sessions (
  id TEXT PRIMARY KEY,
  vendor_org_id TEXT NOT NULL UNIQUE REFERENCES organisations(id) ON DELETE CASCADE,
  stripe_connect_account_id TEXT NOT NULL UNIQUE,
  country TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('express', 'custom')),
  charges_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  payouts_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  transfers_capability TEXT NOT NULL DEFAULT 'inactive',
  requirements_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  requirements_disabled_reason TEXT,
  last_account_link_url TEXT,
  account_link_expires_at TIMESTAMPTZ,
  last_synced_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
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
  authorised_amount_minor BIGINT NOT NULL CHECK (authorised_amount_minor >= 0),
  verified_capture_minor BIGINT NOT NULL DEFAULT 0 CHECK (verified_capture_minor >= 0),
  uncaptured_authorisation_minor BIGINT NOT NULL DEFAULT 0 CHECK (uncaptured_authorisation_minor >= 0),
  total_gross_vendor_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_gross_vendor_minor >= 0),
  platform_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  provider_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (provider_fee_minor >= 0),
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  net_distributable_minor BIGINT NOT NULL DEFAULT 0 CHECK (net_distributable_minor >= 0),
  stripe_customer_id TEXT,
  stripe_payment_intent_id TEXT,
  stripe_charge_id TEXT,
  transfer_group TEXT NOT NULL UNIQUE,
  snapshot_hash TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  approved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  invoiced_minor BIGINT NOT NULL CHECK (invoiced_minor >= 0),
  verified_gross_minor BIGINT NOT NULL CHECK (verified_gross_minor >= 0),
  eligibility_pct_bps INTEGER NOT NULL CHECK (eligibility_pct_bps >= 0 AND eligibility_pct_bps <= 10000),
  platform_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  net_transfer_minor BIGINT NOT NULL CHECK (net_transfer_minor >= 0),
  destination_connect_account_id TEXT,
  transfer_status TEXT NOT NULL CHECK (transfer_status IN (
    'PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'BLOCKED_NOT_ELIGIBLE', 'PARTIALLY_REVERSED', 'REVERSED'
  )),
  stripe_transfer_id TEXT UNIQUE,
  reversed_minor BIGINT NOT NULL DEFAULT 0 CHECK (reversed_minor >= 0),
  error_message TEXT,
  evidence_receipt_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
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
  stripe_radar_json JSONB NOT NULL,
  pl_risk_signals_json JSONB NOT NULL,
  combined_decision TEXT NOT NULL CHECK (combined_decision IN ('ALLOW', 'HOLD_FOR_REVIEW', 'ADJUST_AMOUNT', 'REJECT')),
  decision_reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  overridden_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  override_role TEXT,
  override_reason TEXT,
  evaluated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_risk_entity ON risk_assessments (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS stripe_balance_transactions (
  id TEXT PRIMARY KEY,
  source_stripe_id TEXT NOT NULL,
  contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL,
  plan_id TEXT REFERENCES settlement_plans(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  fee_minor BIGINT NOT NULL,
  net_minor BIGINT NOT NULL,
  exchange_rate TEXT,
  reporting_category TEXT NOT NULL,
  status TEXT NOT NULL,
  available_on TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL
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
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED', 'BLOCKED_INSUFFICIENT_FUNDS', 'BLOCKED_NOT_ELIGIBLE')),
  error_message TEXT,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tr_rev_alloc ON transfer_reversals (allocation_id);

CREATE TABLE IF NOT EXISTS stripe_payment_disputes (
  id TEXT PRIMARY KEY,
  stripe_dispute_id TEXT NOT NULL UNIQUE,
  stripe_charge_id TEXT,
  stripe_payment_intent_id TEXT,
  contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL,
  plan_id TEXT REFERENCES settlement_plans(id) ON DELETE SET NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  evidence_due_by TIMESTAMPTZ,
  has_evidence BOOLEAN NOT NULL DEFAULT FALSE,
  past_due BOOLEAN NOT NULL DEFAULT FALSE,
  evidence_packet_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_packet_hash TEXT,
  submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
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
  result_json JSONB,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE stripe_capability_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer_payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect_onboarding_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlement_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlement_plan_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_balance_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_payment_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_saas_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_usage_meters ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_operation_jobs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'stripe_capability_snapshots', 'buyer_payment_methods', 'connect_onboarding_sessions',
    'settlement_plans', 'settlement_plan_allocations', 'risk_assessments',
    'stripe_balance_transactions', 'transfer_reversals', 'stripe_payment_disputes',
    'platform_saas_subscriptions', 'platform_usage_meters', 'financial_operation_jobs'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS deny_client_access ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY deny_client_access ON %I AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)',
      tbl
    );
  END LOOP;
END $$;
