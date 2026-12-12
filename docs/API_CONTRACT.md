# ProofLedger — API Contract (v2.0)

All protected endpoints enforce signed `HttpOnly` session cookies (`proofledger_session` for authenticated scrypt sessions or `proofledger_demo_session` strictly isolated to demo workspace accounts, returning `401` if absent/invalid), server-side organisation & contract RBAC (`403`), and same-origin CSRF checks on state-changing requests.

## Health & Demo Session
- `GET /api/health` — Public runtime health, SQLite status, database mode (`sqlite` | `postgres`), and payment environment banner.
- `GET /api/demo/session` — Returns current signed actor (`authMode`: `REAL_SESSION` | `DEMO_SESSION`), demo users list, and public environment config.
- `POST /api/demo/session` — Switches demo role (`{ userId }`, strictly restricted to `is_demo_workspace = 1`).
- `DELETE /api/demo/session` — Clears demo session cookie.
- `GET /api/demo/fixtures` — Lists synthetic fixture metadata.
- `POST /api/demo/fixtures` — Provisions Benchmark A/B/edge cases or resets `DEMO` simulator fixtures (`reset_demo`, strictly preserving real `STRIPE_SANDBOX` / `SANDBOX` history and real auth accounts).

## Authentication, Identity & Organisations (Modules A–C)
- `POST /api/auth/register` — Creates user (`scrypt` salted hash), new organisation & membership, verification token, and persistent email outbox job.
- `POST /api/auth/login` — Verifies credentials, blocks `SUSPENDED` / `DELETED` accounts, creates DB `user_sessions` row, sets `HttpOnly` cookie.
- `POST /api/auth/logout` — Revokes active DB session and clears auth cookie.
- `POST /api/auth/verify-email` — Consumes single-use email verification token (`EMAIL_VERIFY`).
- `POST /api/auth/forgot-password` — Creates `PASSWORD_RESET` token and dispatches persistent outbox email.
- `POST /api/auth/reset-password` — Consumes single-use token, updates password hash, revokes all active user sessions.
- `GET|PATCH|DELETE /api/auth/profile` — Updates user display name and `notification_preferences`, or permanently deactivates real accounts.
- `GET|PATCH /api/orgs` — Lists active organisation directory (`?kind=VENDOR|BUYER`) and updates active organisation profile/service capabilities.
- `POST /api/orgs/switch` — Switches active organisation inside an existing multi-org session.
- `GET|POST|PUT /api/orgs/invitations` — Lists, creates (`POST`), and accepts (`PUT` with `inviteToken`) organisation invitations.
- `GET|PATCH /api/orgs/members` — Lists members and updates organisation member roles / activation status (preventing non-admin `ADMIN` escalation).

## Contracts, Negotiation, Milestones & Authorisations (Module E & I)
- `GET /api/contracts` — Lists contracts scoped to current actor's organisation/assignment with live metrics and `v2Metadata`.
- `POST /api/contracts` — Buyer creates contract (`DRAFT` via `startAsDraft` or `AWAITING_AUTHORISATION`), locks policy v1, stores private `reference_items`, and records pricing/cadence/adapter metadata.
- `GET /api/contracts/:id` — Returns contract, locked policy, coverage counts (never leaking gold `expected_label`), summary, submissions, settlements, attempts.
- `GET|POST /api/contracts/:id/negotiate` — Commercial term proposals, counters, amendments, mutual `ACCEPT` (auto-promoting `DRAFT` → `AWAITING_AUTHORISATION`), or `REJECT`.
- `GET|POST /api/contracts/:id/milestones` — Lists and creates delivery milestones.
- `POST /api/contracts/:id/authorize` — Buyer creates/verifies manual-capture `PaymentIntent`.
- `POST /api/contracts/:id/reauthorize` — Buyer replaces expired/failed `PaymentIntent` while preserving deliverables & receipts.
- `POST /api/contracts/:id/cancel` — Buyer cancels uncaptured contract & active authorisation.

## Deliverables, Verification, AI Advisory, Jobs & Disputes (Modules F–H, K)
- `GET /api/contracts/:id/submissions` — Lists submissions and deliverables.
- `POST /api/contracts/:id/submissions` — Vendor uploads `.json` or `.csv` (`<= 5MB`, optional `isCorrection`).
- `POST /api/contracts/:id/verify` — Executes deterministic verification run (`7`-step precedence).
- `GET /api/contracts/:id/verification` — Filters receipts (`?verdict=...&history=true|false`).
- `POST /api/contracts/:id/ai-advisory` — Runs non-authoritative OpenAI QA assessment (`BLOCKED_NO_API_KEY` if unconfigured; never grants financial authority).
- `GET|POST /api/contracts/:id/jobs` — Runs and inspects tracked batch verification jobs (`QUEUED` → `RUNNING` → `COMPLETED` | `FAILED`).
- `POST /api/receipts/:id/review` — Assigned `REVIEWER` adjudicates `REVIEW_REQUIRED` receipt (`ACCEPTED` | `REJECTED` + justification).
- `GET|POST /api/disputes` — Lists role-scoped disputes and opens formal verification disputes on receipt verdicts.
- `POST /api/disputes/:id/respond` — Buyer responds and optionally escalates dispute to assigned Reviewer.
- `POST /api/disputes/:id/resolve` — Assigned `REVIEWER` resolves dispute (`RESOLVED_ACCEPTED`, `RESOLVED_REJECTED`, `CLOSED`), applying pre-settlement human review or post-settlement `CREDIT_ADJUSTMENT`.

## Settlement, Metered Billing, Refunds, Connect, Webhooks & Release (Modules I–J)
- `GET /api/contracts/:id/settlements` — Lists settlements & snapshot items.
- `POST /api/contracts/:id/settlements` — Buyer freezes eligible `ACCEPTED` receipts into snapshot.
- `POST /api/settlements/:id/approve` — Buyer approves snapshot (requires `acknowledgeUnresolved: true` if unresolved exist).
- `POST /api/settlements/:id/capture` — Buyer captures verified amount (`$0.00` cancels auth; `< $0.50` blocked; idempotent).
- `POST /api/settlements/:id/reconcile` — Retrieves gateway `PaymentIntent` and reconciles state.
- `GET|POST /api/contracts/:id/billing` — Provisions Stripe Customer, Billing Meter, Product, Price, Subscription (`provision_billing`); reports accepted meter units (`report_usage`, enforcing mutual exclusivity with `MANUAL_CAPTURE`); creates and finalizes usage invoices (`generate_invoice`).
- `GET|POST /api/refunds` — Lists and issues Stripe refunds (`REFUND` up to remaining captured balance) and post-settlement `CREDIT_ADJUSTMENT` / `DEBIT_ADJUSTMENT` records.
- `GET|POST /api/connect` — Checks vendor Stripe Connect Express eligibility (`BLOCKED_NOT_ELIGIBLE` / `UNSUPPORTED` when disabled on Stripe account) and creates/records transfers.
- `POST /api/webhooks/stripe` — Raw-body signed Stripe webhook ingestion & transactional deduplication (`payment_intent.*`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`).
- `GET /api/contracts/:id/download` — Payment-gated accepted-only export (`?format=json|csv`) after 6-layer integrity verification.

## Audit, Notifications, Analytics & Administration (Modules L–N)
- `GET /api/contracts/:id/audit` — Returns hash-chained audit events.
- `GET /api/contracts/:id/audit/verify` — Verifies full 6-layer SHA-256 evidence integrity.
- `GET /api/notifications` & `POST /api/notifications/read` — Merged in-app contract notifications and `platform_alerts`.
- `GET /api/analytics` — Real DB-derived financial & QA analytics (`?from=&to=&format=csv`).
- `GET /api/admin/overview` — `ADMIN` operational KPIs, webhook logs, exceptions, and recent audit activity.
- `GET|POST /api/admin/users` — `ADMIN` management for users (suspend/reactivate), organisations (suspend/reactivate), `system_config`, security events, email outbox, and financial ledgers.
