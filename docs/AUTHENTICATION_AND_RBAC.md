# ProofLedger v2.0 — Authentication & RBAC

## 1. Identity Lifecycle (Module A)
- **Registration & Email Verification:** Users register (`POST /api/auth/register`) with email, display name, password (`scrypt` salted hash), and initial organisation or invitation token. Verification tokens expire in 24h and dispatch via the persistent `email_outbox` (or Supabase Auth when configured).
- **Session Management:** Server-persisted `user_sessions` table linked to HMAC-signed `HttpOnly` cookie (`proofledger_session`), supporting explicit logout, password-reset invalidation, and account suspension checks on every request.
- **Organisation Membership & Invitations:** Users belong to `organisations` (`BUYER`, `VENDOR`, `QA`, `PLATFORM`) via `organisation_members`, supporting multi-org switching and email-based `organisation_invitations`.
- **Account Suspension & Deletion:** Admins can suspend/reactivate accounts (immediately revoking active sessions and logging `SECURITY_EVENT`); users can request account deletion (anonymising PII while preserving required immutable financial audit identifiers).

## 2. Role Capability Matrix
| Action | Buyer | Vendor | Reviewer | Admin |
|---|---|---|---|---|
| Create contract drafts & manage private reference items | Yes | No | No | No |
| Accept/reject/propose contract terms | Yes | Yes | No | No |
| Authorise/capture payments, refunds, billing subscriptions | Yes | No | No | No |
| Upload deliverables, corrections & view own earnings/payouts | No | Yes | No | No |
| View private `reference_items.expected_label` | Yes (own contract) | **NEVER** | Yes (assigned review) | No |
| Adjudicate `REVIEW_REQUIRED` & resolve escalated disputes | No | No | Yes (assigned) | No |
| Manage users/orgs/config/monitoring | No | No | No | Yes (audited; cannot rewrite settled history) |
