# ProofLedger v2.0 — Deployment Guide

## 1. Required Production Environment Variables
- **PostgreSQL / Supabase:**
  - `DATABASE_URL` (PostgreSQL connection string)
  - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- **Stripe (Test or Production per environment):**
  - `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`
- **Security & Auth:**
  - `PROOFLEDGER_SESSION_SECRET` (32+ random bytes)
  - `ALLOW_DEMO_MODE=false` (disable demo role switcher in production!)
- **AI & Transactional Email:**
  - `OPENAI_API_KEY`
  - `RESEND_API_KEY` or `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `EMAIL_FROM`

## 2. Database Migration & Storage Setup
1. Apply `supabase/migrations/001_initial_schema.sql` and `002_v2_ecosystem.sql` to PostgreSQL.
2. Create private Supabase Storage bucket `proofledger-private` (`public = false`).
3. **Critical Rule:** Never deploy persistent local SQLite (`.data/proofledger.sqlite`) onto ephemeral serverless platforms such as Vercel without `DATABASE_URL` configured; ProofLedger fails closed if `VERCEL=1` with file-backed SQLite.

## 3. Build & Run
```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm start
```
