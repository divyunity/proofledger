import { canonicalHash, sha256Hex } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import type { PrivateStorage } from "@/lib/storage/private-storage";
import {
  DomainError,
  type AuditEventRecord,
  type ContractRecord,
  type SessionActor,
} from "@/lib/types/domain";

export interface IntegrityCheckResult {
  name: string;
  passed: boolean;
  details: string;
}

export interface ContractIntegrityReport {
  contractId: string;
  valid: boolean;
  checkedAt: string;
  checks: IntegrityCheckResult[];
  mismatches: string[];
}

export async function verifyContractIntegrityService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  contractId: string
): Promise<ContractIntegrityReport> {
  const contract = await repo.getContractById(contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }

  const checks: IntegrityCheckResult[] = [];
  const mismatches: string[] = [];

  const policies = await repo.listAcceptancePolicies(contractId);
  for (const pol of policies) {
    const refs = await repo.getReferenceItems(contractId, pol.version);
    for (const ref of refs) {
      const expectedRefHash = canonicalHash({
        contractId: ref.contractId,
        policyVersion: ref.policyVersion,
        sourceId: ref.sourceId,
        billableIdentity: ref.billableIdentity,
        expectedLabel: ref.expectedLabel,
      });
      if (expectedRefHash !== ref.referenceHash) {
        mismatches.push(`Reference item ${ref.id} hash mismatch`);
      }
    }
    const recomputedRefSetHash = canonicalHash(
      refs
        .slice()
        .sort((a, b) => a.billableIdentity.localeCompare(b.billableIdentity))
        .map((r) => ({
          billableIdentity: r.billableIdentity,
          referenceHash: r.referenceHash,
        }))
    );
    const recomputedPolicyHash = canonicalHash({
      contractId: pol.contractId,
      version: pol.version,
      rules: pol.rules,
      referenceDatasetHash: recomputedRefSetHash,
    });

    const ok =
      recomputedRefSetHash === pol.referenceDatasetHash &&
      recomputedPolicyHash === pol.policyHash;
    if (!ok) {
      mismatches.push(`Policy v${pol.version} or reference dataset hash mismatch`);
    }
    checks.push({
      name: `Policy v${pol.version} & reference manifest`,
      passed: ok,
      details: ok ? "Policy and reference manifest hashes match" : "Policy/reference tampered",
    });
  }

  const submissions = await repo.listSubmissions(contractId);
  for (const sub of submissions) {
    let ok = false;
    let detail = "";
    try {
      const bytes = await storage.getObject(sub.storageKey);
      const actualHash = sha256Hex(bytes);
      ok = actualHash === sub.fileHash;
      detail = ok
        ? `File ${sub.fileName} SHA-256 verified`
        : `File ${sub.fileName} hash mismatch (stored=${sub.fileHash.slice(0, 12)}, actual=${actualHash.slice(0, 12)})`;
    } catch (err) {
      ok = false;
      detail = err instanceof Error ? err.message : "Missing storage object";
    }
    if (!ok) mismatches.push(detail);
    checks.push({ name: `Submission #${sub.submissionNumber}`, passed: ok, details: detail });
  }

  const deliverables = await repo.listDeliverables(contractId);
  const deliverableMap = new Map(deliverables.map((d) => [d.id, d]));
  let deliverableMismatches = 0;
  for (const d of deliverables) {
    const recomputed = canonicalHash({
      sourceId: d.sourceId,
      billableIdentity: d.billableIdentity,
      version: d.version,
      payload: d.payload,
    });
    if (recomputed !== d.contentHash) {
      deliverableMismatches += 1;
      mismatches.push(`Deliverable ${d.id} content_hash mismatch`);
    }
  }
  checks.push({
    name: `Deliverable records (${deliverables.length})`,
    passed: deliverableMismatches === 0,
    details:
      deliverableMismatches === 0
        ? `All ${deliverables.length} deliverable hashes verified`
        : `${deliverableMismatches} deliverable hash mismatch(es)`,
  });

  const receipts = await repo.listVerificationReceipts(contractId, true);
  const receiptMap = new Map(receipts.map((r) => [r.id, r]));
  let receiptMismatches = 0;
  for (const r of receipts) {
    const deliv = deliverableMap.get(r.deliverableId);
    if (!deliv) {
      receiptMismatches += 1;
      mismatches.push(`Receipt ${r.id} references missing deliverable ${r.deliverableId}`);
      continue;
    }
    const recomputed = canonicalHash({
      contractId: r.contractId,
      submissionId: r.submissionId,
      deliverableId: r.deliverableId,
      deliverableContentHash: deliv.contentHash,
      billableIdentity: r.billableIdentity,
      policyId: r.policyId,
      policyVersion: r.policyVersion,
      verdict: r.verdict,
      reasonCodes: r.reasonCodes,
      verificationMethod: r.verificationMethod,
      reviewerId: r.reviewerId,
      reviewJustification: r.reviewJustification,
      billableAmountMinor: r.billableAmountMinor,
    });
    if (recomputed !== r.evidenceHash) {
      receiptMismatches += 1;
      mismatches.push(`Receipt ${r.id} evidence_hash mismatch`);
    }
  }
  checks.push({
    name: `Verification receipts (${receipts.length})`,
    passed: receiptMismatches === 0,
    details:
      receiptMismatches === 0
        ? `All ${receipts.length} receipt hashes verified`
        : `${receiptMismatches} receipt hash mismatch(es)`,
  });

  const settlements = await repo.listSettlements(contractId);
  let snapshotMismatches = 0;
  for (const s of settlements) {
    const items = await repo.listSettlementItems(s.id);
    const computedAmount = items.reduce((acc, item) => acc + item.billableAmountMinor, 0);
    const snapshotHash = canonicalHash({
      contractId: s.contractId,
      currency: s.currency,
      approvedAmountMinor: computedAmount,
      excludedUnresolvedCount: s.excludedUnresolvedCount,
      items: items
        .slice()
        .sort((a, b) => a.verificationReceiptId.localeCompare(b.verificationReceiptId))
        .map((item) => {
          const rec = receiptMap.get(item.verificationReceiptId);
          return {
            receiptId: item.verificationReceiptId,
            billableIdentity: item.billableIdentity,
            evidenceHash: rec ? rec.evidenceHash : "MISSING",
            billableAmountMinor: item.billableAmountMinor,
          };
        }),
    });

    if (computedAmount !== s.approvedAmountMinor || snapshotHash !== s.receiptSnapshotHash) {
      snapshotMismatches += 1;
      mismatches.push(`Settlement ${s.id} snapshot integrity mismatch`);
    }
  }
  checks.push({
    name: `Settlement snapshots (${settlements.length})`,
    passed: snapshotMismatches === 0,
    details:
      snapshotMismatches === 0
        ? `All ${settlements.length} settlement snapshot hashes verified`
        : `${snapshotMismatches} settlement snapshot mismatch(es)`,
  });

  const auditEvents = await repo.listAuditEvents(contractId);
  const auditOk = verifyAuditChain(auditEvents, mismatches);
  checks.push({
    name: `Audit hash chain (${auditEvents.length} events)`,
    passed: auditOk,
    details: auditOk
      ? `Linear hash chain verified from sequence 1..${auditEvents.length}`
      : "Audit hash chain mismatch detected",
  });

  return {
    contractId,
    valid: mismatches.length === 0,
    checkedAt: new Date().toISOString(),
    checks,
    mismatches,
  };
}

function verifyAuditChain(events: AuditEventRecord[], mismatches: string[]): boolean {
  let prevHash = "GENESIS";
  let valid = true;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.sequenceNo !== i + 1) {
      valid = false;
      mismatches.push(`Audit event ${ev.id} sequence gap (expected ${i + 1}, got ${ev.sequenceNo})`);
    }
    if (ev.previousHash !== prevHash) {
      valid = false;
      mismatches.push(`Audit event #${ev.sequenceNo} previousHash mismatch`);
    }
    const expectedHash = canonicalHash({
      contractId: ev.contractId,
      sequenceNo: ev.sequenceNo,
      actorId: ev.actorId,
      actorRole: ev.actorRole,
      eventType: ev.eventType,
      payload: ev.payload,
      previousHash: ev.previousHash,
    });
    if (expectedHash !== ev.eventHash) {
      valid = false;
      mismatches.push(`Audit event #${ev.sequenceNo} eventHash tampered`);
    }
    prevHash = ev.eventHash;
  }
  return valid;
}

export interface ReleasedDatasetExport {
  contractId: string;
  contractTitle: string;
  settlementId: string;
  stripePaymentIntentId: string;
  capturedAmountMinor: number;
  currency: string;
  receiptSnapshotHash: string;
  releasedAt: string;
  recordCount: number;
  records: Array<{
    billableIdentity: string;
    deliverableId: string;
    receiptId: string;
    evidenceHash: string;
    billableAmountMinor: number;
    payload: Record<string, unknown>;
  }>;
  evidenceManifest: {
    policyId: string | null;
    policyVersion: number;
    policyHash: string | null;
    integrityVerifiedAt: string;
  };
}

export async function releaseVerifiedDatasetService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  actor: SessionActor,
  contractId: string,
  v2?: V2EcosystemStore
): Promise<ReleasedDatasetExport> {
  if (actor.role !== "BUYER") {
    throw new DomainError(
      "FORBIDDEN_DOWNLOAD",
      403,
      "Only the authorised Buyer may download settled verified deliverables."
    );
  }

  const contract: ContractRecord | null = await repo.getContractById(contractId);
  if (!contract) {
    throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
  }
  if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo accounts cannot download non-demo contracts."
    );
  }

  if (contract.buyerId !== actor.userId && contract.buyerOrgId !== actor.organisationId) {
    throw new DomainError(
      "FORBIDDEN_CONTRACT_ACCESS",
      403,
      "Buyer organisation does not own this contract."
    );
  }

  if (contract.status === "RECONCILIATION_REQUIRED") {
    throw new DomainError(
      "RECONCILIATION_REQUIRED",
      409,
      "Dataset remains locked because payment reconciliation detected a mismatch."
    );
  }

  const settlements = await repo.listSettlements(contract.id);
  const settled = settlements.filter(
    (s) =>
      s.status === "SETTLED" &&
      s.reconciledAt !== null &&
      s.capturedAmountMinor === s.approvedAmountMinor &&
      s.capturedAmountMinor > 0
  );

  if (settled.length === 0) {
    throw new DomainError(
      "PAYMENT_NOT_RECONCILED",
      403,
      "Dataset download is gated until verified payment capture reconciliation succeeds."
    );
  }

  // Enforce post-refund download policy: full 100% refunds block NEW downloads;
  // partial refunds retain download access for remaining settled payment (previous exports remain historical).
  const store =
    v2 ?? (await (await import("@/lib/db/v2-store")).getDefaultV2Store());
  const refunds = (await store.listRefundsAndAdjustments(contract.id)).filter(
    (r) => r.kind === "REFUND" && r.status === "SUCCEEDED"
  );
  const refundedBySettlement = new Map<string, number>();
  for (const r of refunds) {
    refundedBySettlement.set(
      r.settlementId,
      (refundedBySettlement.get(r.settlementId) ?? 0) + r.amountMinor
    );
  }

  const releasableSettlements = settled.filter((s) => {
    const refunded = refundedBySettlement.get(s.id) ?? 0;
    return s.capturedAmountMinor - refunded > 0;
  });
  if (releasableSettlements.length === 0) {
    throw new DomainError(
      "DATASET_REFUNDED_ACCESS_REVOKED",
      403,
      "Dataset download is locked because all settled charges on this contract have been fully refunded."
    );
  }

  const integrity = await verifyContractIntegrityService(repo, storage, contract.id);
  if (!integrity.valid) {
    throw new DomainError(
      "EVIDENCE_INTEGRITY_MISMATCH",
      409,
      `Evidence integrity verification failed: ${integrity.mismatches.join("; ")}`,
      { mismatches: integrity.mismatches }
    );
  }

  const receipts = new Map(
    (await repo.listVerificationReceipts(contract.id, true)).map((r) => [r.id, r])
  );
  const deliverables = new Map(
    (await repo.listDeliverables(contract.id)).map((d) => [d.id, d])
  );

  const records: ReleasedDatasetExport["records"] = [];
  for (const st of releasableSettlements) {
    const items = await repo.listSettlementItems(st.id);
    for (const item of items) {
      const receipt = receipts.get(item.verificationReceiptId);
      if (!receipt || receipt.verdict !== "ACCEPTED") {
        throw new DomainError(
          "SETTLED_RECEIPT_INVALID",
          409,
          `Settled receipt ${item.verificationReceiptId} is missing or not ACCEPTED.`
        );
      }
      const deliverable = deliverables.get(receipt.deliverableId);
      if (!deliverable) {
        throw new DomainError(
          "DELIVERABLE_MISSING",
          409,
          `Deliverable ${receipt.deliverableId} missing.`
        );
      }
      records.push({
        billableIdentity: item.billableIdentity,
        deliverableId: deliverable.id,
        receiptId: receipt.id,
        evidenceHash: receipt.evidenceHash,
        billableAmountMinor: item.billableAmountMinor,
        payload: deliverable.payload,
      });
    }
  }

  const primarySettled = releasableSettlements[0];
  const policy = contract.activePolicyId
    ? await repo.getAcceptancePolicyById(contract.activePolicyId)
    : null;
  const releasedAt = new Date().toISOString();

  await repo.updateContractStatus({
    contractId: contract.id,
    status: "RELEASED",
    actor: { id: actor.userId, role: actor.role },
    eventType: "DATASET_DOWNLOADED",
    auditPayload: {
      settlementId: primarySettled.id,
      recordCount: records.length,
      receiptSnapshotHash: primarySettled.receiptSnapshotHash,
      integrityVerifiedAt: integrity.checkedAt,
    },
  });

  await repo.createNotification({
    contractId: contract.id,
    recipientUserId: contract.buyerId,
    recipientRole: "BUYER",
    eventType: "DATASET_RELEASED",
    title: "Verified dataset downloaded",
    message: `${records.length} settled records exported with evidence manifest for ${contract.title}.`,
    destinationPath: `/contracts/${contract.id}/deliverables`,
    dedupeKey: `dataset_released:${primarySettled.id}`,
  });

  const totalCapturedMinor = releasableSettlements.reduce(
    (s, row) => s + row.capturedAmountMinor,
    0
  );

  return {
    contractId: contract.id,
    contractTitle: contract.title,
    settlementId: primarySettled.id,
    stripePaymentIntentId: primarySettled.stripePaymentIntentId,
    capturedAmountMinor: totalCapturedMinor,
    currency: primarySettled.currency,
    receiptSnapshotHash: primarySettled.receiptSnapshotHash,
    releasedAt,
    recordCount: records.length,
    records,
    evidenceManifest: {
      policyId: policy?.id ?? null,
      policyVersion: policy?.version ?? contract.policyVersion,
      policyHash: policy?.policyHash ?? null,
      integrityVerifiedAt: integrity.checkedAt,
    },
  };
}
