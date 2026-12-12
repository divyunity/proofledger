# ProofLedger v2.0 — Modular Verification Engine

## 1. Adapter Architecture
Verification runs through `VerificationAdapter` (`src/lib/verification/adapters.ts`):
- **`DATA_ANNOTATION` (Fully Implemented):** Validates `record_id`, `source_id`, `label`, optional `confidence`, and `metadata` against locked policy & buyer `reference_items`.
- **Extensible Registered Adapters (Contract Interfaces Defined):** `TRANSCRIPTION`, `TRANSLATION`, `SOFTWARE_QA`, `DOCUMENT_EXTRACTION` — ensuring contract schema, evidence receipts, and settlement engines share one unified PBW protocol.

## 2. Deterministic 7-Step Precedence
1. Invalid schema → `REJECTED` (`INVALID_SCHEMA`)
2. Unknown source identity (not in buyer manifest) → `REJECTED` (`UNKNOWN_SOURCE_IDENTITY`)
3. Duplicate billable identity → `DUPLICATE` (`DUPLICATE_BILLABLE_IDENTITY`)
4. Invalid permitted label → `REJECTED` (`INVALID_PERMITTED_LABEL`)
5. Known reference mismatch → `REJECTED` (`REFERENCE_MISMATCH`, zero answer leakage)
6. Missing reference label or confidence `< minConfidence` → `REVIEW_REQUIRED`
7. Valid match within `ordered_quantity` ceiling → `ACCEPTED`

## 3. OpenAI Advisory Verification (Gated on `OPENAI_API_KEY`)
- Executes asynchronously or post-deterministic pass on flagged/uncertain items when `OPENAI_API_KEY` is present.
- Stores `ai_advisory_verdict`, `ai_advisory_confidence`, and `ai_advisory_notes` separately on receipts.
- **Invariant:** AI findings never grant `ACCEPTED` status or trigger financial settlement without deterministic proof or authorised `REVIEWER` sign-off.
