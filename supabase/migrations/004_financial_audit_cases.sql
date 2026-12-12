CREATE TABLE IF NOT EXISTS financial_audit_cases (
 id TEXT PRIMARY KEY,
 organisation_id TEXT NOT NULL REFERENCES organisations(id),
 workspace_scope TEXT NOT NULL CHECK(workspace_scope IN ('DEMO','SANDBOX')),
 revision INTEGER NOT NULL DEFAULT 0,
 document_json TEXT NOT NULL CHECK(jsonb_typeof(document_json::jsonb) = 'object'),
 document_hash TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_financial_audits_scope ON financial_audit_cases(organisation_id,workspace_scope);
ALTER TABLE financial_audit_cases ENABLE ROW LEVEL SECURITY;
-- No browser/anon policies: financial aggregates are accessible only through
-- authenticated server routes with organisation and workspace predicates.
