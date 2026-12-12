<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

---

## ProofLedger Repository Rules & Invariants

- **Monetary Math:** All currency values must use integer minor units (`usd` cents). Never use floating-point dollars for persisted amounts or capture calculations.
- **Ground-Truth Privacy:** `reference_items.expected_label` is strictly server-side private data. Never return it in vendor APIs, client components, rejection messages, logs, or exports.
- **Payment Fail-Closed Boundary:** Partial, invalid, or live-mode Stripe credentials (`sk_live_`, `pk_live_`) must fail closed (`CONFIGURATION_ERROR`), never silently activating `LocalSandboxSimulatorGateway`. Simulator endpoints and fixture resets must never alter `STRIPE_SANDBOX` / `SANDBOX` records.
- **Database Concurrency & Allocations:** SQLite runs with `PRAGMA foreign_keys = ON`, `WAL`, and `BEGIN IMMEDIATE` write transactions. Keep `src/lib/db/sqlite-schema.ts` and `supabase/migrations/001_initial_schema.sql` aligned. Do not deploy persistent SQLite onto ephemeral Vercel storage.
- **Verification Commands:** Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` before concluding changes.
