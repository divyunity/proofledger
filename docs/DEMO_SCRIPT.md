# ProofLedger — 2-Minute Live Demonstration Script

## Pre-Requisites
1. Start local server: `npm run dev` (boots on `http://localhost:3000`).
2. Confirm persistent top-bar environment banner:
   - **`LOCAL SANDBOX SIMULATOR — NO REAL STRIPE TRANSACTION`** (out-of-the-box local mode), or
   - **`STRIPE TEST SANDBOX — REAL TEST-MODE API`** (when all three `sk_test_`, `pk_test_`, `whsec_` keys are set in `.env.local`).

## Walkthrough (< 2 minutes)

### Step 1 — Enter Demo Buyer Workspace (0:10)
- Open `http://localhost:3000`.
- Select **Maya Lin (Buyer · Apex AI Labs)** to establish a signed `HttpOnly` demo session.

### Step 2 — Load Benchmark A Fixture (0:25)
- On the **Overview** screen, click **Benchmark A ($20 → $17)**.
- Observe the server creates `Customer Support Sentiment Batch #A1` (`100` units @ `$0.20` = `$20.00` hold), locks Policy v1 + private Buyer reference manifest, authorises the `$20.00` manual-capture hold, uploads the `100`-row synthetic dataset, and runs deterministic verification.

### Step 3 — Inspect Verification Workspace & Receipts (0:50)
- Click **Open** on the contract, then switch to **3. Verification**.
- Observe exact deterministic counts: **85 Accepted (`$17.00`)**, **8 Rejected**, **4 Duplicate**, **3 Review Required**.
- Filter by `REJECTED` or `REVIEW_REQUIRED` and click **Inspect** to view the SHA-256 `evidence_hash`, reason codes, and raw payload (confirming ground-truth `expected_label` is never leaked).
- *(Optional)* Switch role in the top header to **Elena Vance (Reviewer · Veritas QA)** to demonstrate human review with required justification, or **Devon Patel (Vendor · LabelCraft Studio)** to upload `benchmark_a_correction_v2.json`.

### Step 4 — Freeze Snapshot, Approve & Partial Capture (1:25)
- As **Buyer**, open **4. Settlement**.
- Click **Create Frozen Settlement Snapshot (`$17.00`)**.
- Check **I acknowledge that 3 REVIEW_REQUIRED record(s) remain unresolved...** and click **Approve Settlement Snapshot**.
- Click **Capture `$17.00`** — `$17.00` is captured against the `$20.00` hold (`$3.00` uncaptured savings).

### Step 5 — Verify Evidence Integrity & Payment-Gated Export (1:50)
- Open **5. Evidence Ledger** and click **Verify Full Integrity** → all 6 cryptographic SHA-256 layers pass.
- Open **2. Deliverables** and click **Download Verified JSON + Evidence Manifest** → exports strictly the **85** settled `ACCEPTED` records with evidence hashes.
- *(Optional)* Switch to **Marcus Reid (Admin · ProofLedger Ops)** and open **Admin Monitor** to inspect system totals, webhook logs, and audit feed.
