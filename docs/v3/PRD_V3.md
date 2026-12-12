# ProofLedger PRD v3.0

Date: 12 December 2026. Status: expansion requirements accepted for implementation; release acceptance pending.

## Product

ProofLedger is an independent pre-payment financial auditing platform for international outsourcing. It connects contractual entitlement, assigned work, vendor invoices, historical payments, discrepancy investigations and reconciled settlement. Every payment. Verified. Justified. Proven.

The v2 application remains the foundation. Its authentication, organisation membership, role portals, contract negotiation, verification, corrections, receipt review, disputes, manual capture, usage billing, refunds, adjustments and evidence modules must remain operational. The v3 scope is not satisfied by a synthetic dashboard or by API types without persisted workflows.

## Authoritative financial rules

1. Persist money in currency-aware integer minor units. Represent exchange rates as exact decimal strings/rational values with explicit rounding; no binary floating-point authoritative conversion.
2. Preserve original invoice amounts, currency and document hashes. Converted reporting amounts are additional values, not replacements.
3. Distinguish contract, invoice, settlement and payout currency; reject unsupported exponents and block conversions without an authorised rate.
4. A repeated source is not automatically duplicate billing. Assignment manifest, billing scope, independent annotation and authorised replication determine entitlement.
5. Findings are proposed discrepancies until an authorised decision confirms them. Similarity and AI cannot independently authorise deductions.
6. Allocate deductions to invoice-line monetary portions. Overlapping findings may share evidence, but cannot deduct the same portion twice. Deduction total cannot exceed eligible line amount.
7. Separate potential exposure, confirmed discrepancy, confirmed deduction, approved credit/debit, recovered funds, verified payable, actual settled and outstanding balance.
8. Freeze the invoice lines, adjustments, rate snapshots and approvals used by settlement. Capture and payment reconciliation reference that snapshot.
9. Signed provider reconciliation is required for paid status and release. A transfer to a connected account does not prove bank payout.
10. Only authorised buyer-organisation records may participate in cross-vendor matching or reporting. Preserve private reference labels.

## Functional requirements and acceptance criteria

| ID | Requirement | Acceptance criterion |
|---|---|---|
| V3-01 | Registration, organisation establishment and membership | New buyer registers, verifies identity through configured delivery, creates/switches organisation; other organisations cannot read its records. Preserve existing v2 flows. |
| V3-02 | International vendor directory | Buyer onboards at least three vendor organisations with country, jurisdiction, capabilities and assigned contracts; vendor sees only its authorised records. |
| V3-03 | Procurement projects and purchase orders | Persist project, buyer, vendors, purchase orders and simultaneous contract links; quantities/rates/approval are inspectable through UI and API. |
| V3-04 | Assignment manifests and scope | Persist canonical work identity, assignment, vendor allocation, billable unit and allowed replication; independent annotations on one source can both remain eligible. |
| V3-05 | Deliverable/verification linkage | Actual submitted/corrected work and versioned receipts link to assignments and invoice lines while preserving private ground truth and historical versions. |
| V3-06 | Audit cases | Buyer creates a case spanning vendors/contracts/invoices/submissions/payment history and explicit audit policy; lifecycle is independently validated. |
| V3-07 | Detection execution | All sixteen rules below execute on authorised persisted data; findings contain evidence, version, related IDs, severity, confidence where relevant, exposure, status, decision and timestamps. |
| V3-08 | External invoice sources | Upload PDF/image/CSV/JSON or create manually. Preserve original bytes/hash, source provenance, extraction confidence and human field corrections. OCR is exercised on an image invoice. |
| V3-09 | Invoice arithmetic and normalisation | Validate invoice number/vendor/dates/PO/contract/currency, line quantity/unit price, discounts/taxes/fees and total; inconsistent arithmetic blocks approval. |
| V3-10 | Invoice entitlement comparison | Compare lines to PO, contract rates, assigned/accepted quantities, prior billed/paid work and currency terms; generate an evidence-linked per-invoice report. |
| V3-11 | Human investigations | Risk-ranked/filterable queue supports reviewer assignment, notes, vendor responses, attachments, false-positive dismissal, confirmation and dispute escalation. Material decisions record actor/reason/time. |
| V3-12 | Non-overlapping adjustment allocation | Explicit allocations derive verified payable; a line flagged duplicate and previously paid is deducted once. Credits/debits and partially eligible lines reconcile exactly. |
| V3-13 | Currency metadata | Supported ISO currency catalogue validates exponents including zero and three decimals; unsupported currency fails explicitly. |
| V3-14 | FX records | Record agreed, historical and provider rates with source/time, direction, rounding, fee and preserved original amounts; missing rate blocks dependent calculations. |
| V3-15 | FX reconciliation | Compare agreed versus actual provider conversion, fees and rounding; report variance in a declared currency without silently changing agreed rates. |
| V3-16 | Historical payment import | Import Stripe/CSV/manual bank/external payments with provider, reference, dates, currency, amount, provenance and deduplication. |
| V3-17 | Historical allocation/matching | Match payments to invoice lines, assignments and settlements; handle partial payments; ambiguous matches require review and cannot silently reduce balance. |
| V3-18 | Audit approval | Authorised buyer approves a frozen, balanced snapshot only after mandatory investigations; approval cannot mutate underlying entitlements or reuse allocated value. |
| V3-19 | Audited settlement | Allocate real supported sandbox payments across approved invoices; preserve manual/usage exclusivity, refunds, credits/debits, failure recovery and exact reconciliation. |
| V3-20 | International Connect/payouts | Check actual platform/vendor capabilities and country/currency support; unsupported routes remain blocked. Persist transfer versus payout status separately; provider fees reconcile. |
| V3-21 | Expanded evidence | Canonically hash project, assignment, contract, document/extraction, receipt, finding, decision, FX snapshot, payment, deduction and settlement evidence. Serialize organisation/case chains transactionally and detect changes. |
| V3-22 | Evidence exports | Authorised user exports case and organisation reports with provenance, allocations, rate snapshots, chain verification and paid accepted-only work release. |
| V3-23 | External APIs | Document and implement contract, assignment, deliverable, invoice, historical payment ingestion; audit execution; findings, verification, settlement status and evidence retrieval. |
| V3-24 | Integration security | Scoped/revocable API keys, tenant checks, idempotency, rate limits, authenticated webhook signatures and persisted activity logs are exercised with replay and denial tests. |
| V3-25 | Import/export | Validated CSV/JSON ingestion/export works through actual interfaces; errors identify offending fields without partial silent success. Unimplemented third-party connectors are not shown active. |
| V3-26 | Workspace UX | Functional overview, audit creation/centre, projects, vendors, intelligence/investigations, invoice viewer/reconciliation, payment registry, FX, deductions, consolidated settlement, ledger, reports, integrations and settings use persisted data with role/loading/error/empty/responsive states. |
| V3-27 | Analytics | Database-derived invoiced/payable/exposure/discrepancy/deduction/recovery values, rule counts, vendor quality/dispute rates, processing durations and reconciliation accuracy; no overlapping-finding or reporting-period double counting. |
| V3-28 | Flagship fixture | Three vendors (India/Vietnam/Philippines), actual documents, assignments, accepted work, historical payments and multiple rates derive USD-equivalent 100,000 invoiced, 13,000 confirmed non-overlapping deductions and 87,000 payable. |
| V3-29 | Unseen fixture | Independently generated vendors/currencies/amounts/discrepancy mix produces computed expected results without engine constants for either benchmark. |
| V3-30 | Runtime verification | Automated financial/security/concurrency/integrity tests and browser international journey pass; persisted data and real supported Stripe sandbox calls are checked, with exact evidence and external blockers recorded. |

### Detection rule catalogue

Each rule must be independently testable, tenant-scoped and versioned. Findings alone do not mutate payment value.

| Rule | Detection target | Required safeguard |
|---|---|---|
| DR-01 | Exact duplicate deliverables | Content fingerprint independent of mutable submission/version metadata; respect authorised replication. |
| DR-02 | Duplicate canonical work identities | Use explicit assignment billing scope. |
| DR-03 | Cross-contract duplicate billing | Search authorised buyer scope and allocate overlapping entitlement once. |
| DR-04 | Cross-vendor duplicate billing | Distinguish independent annotations and quality-control replication. |
| DR-05 | Previously paid work | Use confirmed historical allocations; support partial paid amounts. |
| DR-06 | Duplicate invoices | Vendor/document/number fingerprints plus source provenance and review. |
| DR-07 | Repeated invoice line items | Line identity and entitlement comparison; legitimate repeated units retained. |
| DR-08 | Contract-rate discrepancies | Exact agreed versus invoiced rate comparison. |
| DR-09 | Inflated quantities | Compare to approved assignments and accepted billable units. |
| DR-10 | Unapproved work | Explicit approval evidence required. |
| DR-11 | Unknown assignments | Missing references route to investigation. |
| DR-12 | Suspicious similarity | Advisory confidence/evidence only, never automatic fraud determination. |
| DR-13 | Currency discrepancies | Currency roles, authorised rate and exponent validated. |
| DR-14 | Unexpected fees | Compare contractual fee/tax approvals; preserve arithmetic. |
| DR-15 | Payment-reference mismatches | Ambiguous references never silently treated as paid. |
| DR-16 | Unusual vendor billing patterns | Explain baseline/window and avoid accusation from an anomaly alone. |

## Audit lifecycle

`DRAFT → INGESTING → ANALYSING → REVIEW_REQUIRED → APPROVED → SETTLEMENT_PENDING → RECONCILED → CLOSED`

Cancellation, failed analysis and reconciliation exceptions need explicit recovery transitions. Audit, invoice, contract, dispute and provider payment states remain separate.

## Flagship financial fixture

| Confirmed deduction category | USD equivalent |
|---|---:|
| Duplicate billing | 4,500 |
| Incorrect work | 3,200 |
| Incorrect contract rates | 2,100 |
| Previously paid work | 1,800 |
| Unapproved work | 1,400 |

These are fixture assertions, not permitted engine constants. Line allocations must explain the complete 13,000 deduction and 87,000 balance. Provider sandbox tests may use separate smaller transactions while keeping their relationship to the audit explicit.

## Release gate

All V3 requirements and DR rules need implementation and verification evidence. Existing v2 test reports establish prior evidence only. Credentials, provider eligibility and live infrastructure may be documented external blockers; missing local modules, OCR code, routes, tests or UI are implementation gaps. No production-readiness, fraud accuracy, loss prevention or completed cross-border payment claims without supporting evidence.
