# ProofLedger v2.0 — Enterprise Fintech Design System

- **Viewport & Layout:** Desktop-first `1440 × 900` (`232px` `#14213D` sidebar + `64px` `#0B1120` global topbar + `24–32px` padded `#F8FAFC` canvas), responsive collapsible navigation on tablet/mobile.
- **Color Tokens:**
  - Background `#F8FAFC`, Surface `#FFFFFF`, Border `#E2E8F0`
  - Dark Navy Sidebar `#14213D`, Header `#0B1120`
  - Primary Violet `#635BFF`
  - Success `#10B981`, Warning `#F59E0B`, Error `#EF4444`, Muted `#64748B`
- **Typography:** `Inter` for UI/copy; `Geist Mono` (`tabular-nums`) for all currency amounts, contract IDs, PaymentIntent IDs, and SHA-256 digests.
- **Portal Navigation Architecture:**
  - **Auth & Onboarding:** `/login`, `/register`, `/verify-email`, `/reset-password`, `/onboarding`
  - **Buyer Portal:** `/buyer`, `/buyer/vendors`, `/contracts`, `/contracts/new`, `/contracts/[id]/**`, `/buyer/reports`
  - **Vendor Portal:** `/vendor`, `/vendor/profile`, `/vendor/earnings`, `/vendor/payouts`, `/contracts/[id]/deliverables`
  - **Reviewer Portal:** `/reviewer`, `/reviewer/disputes`, `/contracts/[id]/verification`
  - **Admin Portal:** `/admin`, `/admin/users`, `/admin/finance`, `/admin/security`
  - **Settings & Notifications:** `/settings`, `/notifications`
