import { canonicalHash, newId, sha256Hex } from "@/lib/crypto/hash";
import { normalizeBillableIdentity } from "@/lib/domain/contracts";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import { withEntityLock } from "@/lib/payments/locks";
import type { PrivateStorage } from "@/lib/storage/private-storage";
import {
  DomainError,
  type AcceptancePolicyVersionRecord,
  type ContractRecord,
  type DeliverableRecord,
  type DeliverableStatus,
  type ReasonCode,
  type ReceiptVerdict,
  type ReferenceItemRecord,
  type SessionActor,
  type SubmissionRecord,
  type VerificationReceiptRecord,
} from "@/lib/types/domain";
import { parseSubmissionFile } from "@/lib/verification/parser";

const UPLOADABLE_CONTRACT_STATES = new Set([
  "AUTHORISED",
  "SUBMITTED",
  "VERIFIED",
  "REVIEW_REQUIRED",
]);

export interface SubmitDatasetInput {
  contractId: string;
  fileName: string;
  content: Buffer | string;
  isCorrection?: boolean;
}

export async function submitDatasetService(
  repo: ProofLedgerRepository,
  storage: PrivateStorage,
  actor: SessionActor,
  input: SubmitDatasetInput
): Promise<{
  submission: SubmissionRecord;
  deliverableCount: number;
  supersededCount: number;
}> {
  if (actor.role !== "VENDOR") {
    throw new DomainError(
      "FORBIDDEN_SUBMISSION",
      403,
      "Only the assigned Vendor can submit deliverables."
    );
  }

  return withEntityLock(`submit:${input.contractId}`, async () => {
    const contract = await repo.getContractById(input.contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo vendor cannot submit to non-demo contracts."
      );
    }
    if (contract.vendorId !== actor.userId && contract.vendorOrgId !== actor.organisationId) {
      throw new DomainError(
        "FORBIDDEN_CONTRACT_ACCESS",
        403,
        "Vendor is not assigned to this contract."
      );
    }

    if (!UPLOADABLE_CONTRACT_STATES.has(contract.status)) {
      throw new DomainError(
        "CONTRACT_NOT_OPEN_FOR_SUBMISSION",
        409,
        `Contract cannot receive submissions in status ${contract.status}.`
      );
    }

    const settlements = await repo.listSettlements(contract.id);
    const hasOpenLockedSettlement = settlements.some((s) =>
      ["APPROVED", "CAPTURE_PENDING", "RECONCILIATION_REQUIRED"].includes(s.status)
    );
    const hasSettledManual = settlements.some(
      (s) => s.status === "SETTLED" && s.settlementMode === "MANUAL_CAPTURE"
    );
    if (hasOpenLockedSettlement || hasSettledManual) {
      throw new DomainError(
        "SETTLEMENT_LOCKED",
        409,
        "Deliverables and corrections cannot be submitted after settlement approval or capture."
      );
    }

    const policy = contract.activePolicyId
      ? await repo.getAcceptancePolicyById(contract.activePolicyId)
      : null;
    if (!policy) {
      throw new DomainError("POLICY_MISSING", 500, "Locked acceptance policy not found.");
    }

    const isCorrection = Boolean(input.isCorrection);
    if (isCorrection && !policy.rules.allowCorrectionsBeforeApproval) {
      throw new DomainError(
        "CORRECTIONS_DISABLED",
        403,
        "Contract policy does not allow correction submissions."
      );
    }

    const parsed = parseSubmissionFile(
      input.fileName,
      input.content,
      policy.rules.maxUploadRecords
    );

    if (!isCorrection && parsed.records.length > contract.orderedQuantity) {
      throw new DomainError(
        "EXCEEDS_CONTRACTED_QUANTITY",
        400,
        `Submission contains ${parsed.records.length} records, exceeding contracted orderedQuantity (${contract.orderedQuantity}).`
      );
    }

    const submissionNumber = await repo.getNextSubmissionNumber(contract.id);
    const submissionId = newId("sub");
    const fileHash = sha256Hex(parsed.rawBytes);
    const storageKey = `contracts/${contract.id}/submissions/${submissionId}.${parsed.format}`;

    const existingDeliverables = await repo.listDeliverables(contract.id);
    const activeAllocations = await repo.listActiveAllocations(contract.id);
    const allocatedIdentities = new Set(activeAllocations.map((a) => a.billableIdentity));

    const maxVersionByIdentity = new Map<string, number>();
    const currentByIdentity = new Map<string, DeliverableRecord>();
    for (const d of existingDeliverables) {
      const prevMax = maxVersionByIdentity.get(d.billableIdentity) ?? 0;
      if (d.version > prevMax) {
        maxVersionByIdentity.set(d.billableIdentity, d.version);
      }
      if (d.isCurrent) {
        currentByIdentity.set(d.billableIdentity, d);
      }
    }

    const now = new Date().toISOString();
    const deliverables: DeliverableRecord[] = [];
    const supersededDeliverableIds: string[] = [];
    const seenCurrentInBatch = new Set<string>();

    for (let idx = 0; idx < parsed.records.length; idx += 1) {
      const rawRow = parsed.records[idx];
      const rawSource =
        typeof rawRow.source_id === "string" && rawRow.source_id.trim().length > 0
          ? rawRow.source_id.trim()
          : "";
      const billableIdentity = rawSource
        ? normalizeBillableIdentity(rawSource, policy.rules.caseSensitiveIdentity)
        : `__invalid_schema_${submissionNumber}_${idx + 1}`;

      const prevMax = maxVersionByIdentity.get(billableIdentity) ?? 0;
      const version = prevMax + 1;
      maxVersionByIdentity.set(billableIdentity, version);

      const existingCurrent = currentByIdentity.get(billableIdentity);
      let isCurrent = false;
      let supersedesDeliverableId: string | null = null;

      if (!seenCurrentInBatch.has(billableIdentity)) {
        if (!existingCurrent) {
          isCurrent = true;
          seenCurrentInBatch.add(billableIdentity);
        } else if (
          isCorrection &&
          (existingCurrent.status === "REJECTED" ||
            existingCurrent.status === "REVIEW_REQUIRED" ||
            existingCurrent.status === "PENDING") &&
          !allocatedIdentities.has(billableIdentity)
        ) {
          isCurrent = true;
          supersedesDeliverableId = existingCurrent.id;
          supersededDeliverableIds.push(existingCurrent.id);
          seenCurrentInBatch.add(billableIdentity);
        } else {
          isCurrent = false;
        }
      } else {
        isCurrent = false;
      }

      const contentHash = canonicalHash({
        sourceId: rawSource,
        billableIdentity,
        version,
        payload: rawRow,
      });

      deliverables.push({
        id: newId("del"),
        contractId: contract.id,
        submissionId,
        sourceId: rawSource,
        billableIdentity,
        version,
        isCurrent,
        supersedesDeliverableId,
        payload: rawRow,
        contentHash,
        status: "PENDING",
        createdAt: now,
      });
    }

    // Check unique non-superseded identities against orderedQuantity before storage upload
    const resultingActiveIdentities = new Set<string>(
      existingDeliverables
        .filter((d) => d.isCurrent && !supersededDeliverableIds.includes(d.id))
        .map((d) => d.billableIdentity)
    );
    for (const d of deliverables) {
      if (d.isCurrent && !d.billableIdentity.startsWith("__invalid_schema_")) {
        resultingActiveIdentities.add(d.billableIdentity);
      }
    }
    if (!isCorrection && resultingActiveIdentities.size > contract.orderedQuantity) {
      throw new DomainError(
        "EXCEEDS_CONTRACTED_QUANTITY",
        400,
        `Active unique billable identities (${resultingActiveIdentities.size}) would exceed orderedQuantity (${contract.orderedQuantity}).`
      );
    }

    const submission: SubmissionRecord = {
      id: submissionId,
      contractId: contract.id,
      vendorId: actor.userId,
      submissionNumber,
      fileName: input.fileName,
      fileFormat: parsed.format,
      storageKey,
      fileHash,
      rawRecordCount: parsed.records.length,
      status: "UPLOADED",
      isCorrection,
      submittedAt: now,
    };

    await storage.putObject(storageKey, parsed.rawBytes);
    try {
      const saved = await repo.createSubmissionWithDeliverables({
        submission,
        deliverables,
        supersededDeliverableIds,
        nextContractStatus: "SUBMITTED",
        actor: { id: actor.userId, role: actor.role },
      });

      return {
        submission: saved,
        deliverableCount: deliverables.length,
        supersededCount: supersededDeliverableIds.length,
      };
    } catch (err) {
      await Promise.resolve(storage.deleteObject(storageKey)).catch(() => {});
      throw err;
    }
  });
}

export interface VerificationSummary {
  contractId: string;
  submissionId: string;
  totalProcessed: number;
  accepted: number;
  rejected: number;
  duplicate: number;
  reviewRequired: number;
  totalAcceptedContractUnits: number;
  eligibleSettlementMinor: number;
  acceptanceRate: number;
}

function validateCanonicalSchema(
  payload: Record<string, unknown>
):
  | { valid: true; recordId: string; sourceId: string; label: string; confidence?: number }
  | { valid: false; reason: string } {
  const recordId = payload.record_id;
  const sourceId = payload.source_id;
  const label = payload.label;
  const confidence = payload.confidence;

  if (typeof recordId !== "string" || recordId.trim().length === 0) {
    return { valid: false, reason: "Missing or invalid required field: record_id" };
  }
  if (typeof sourceId !== "string" || sourceId.trim().length === 0) {
    return { valid: false, reason: "Missing or invalid required field: source_id" };
  }
  if (typeof label !== "string" || label.trim().length === 0) {
    return { valid: false, reason: "Missing or invalid required field: label" };
  }
  if (confidence !== undefined && confidence !== null && confidence !== "") {
    if (
      typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      return {
        valid: false,
        reason: "Optional field confidence must be a number between 0 and 1",
      };
    }
  }
  if (
    payload.metadata !== undefined &&
    payload.metadata !== null &&
    payload.metadata !== "" &&
    (typeof payload.metadata !== "object" || Array.isArray(payload.metadata))
  ) {
    return { valid: false, reason: "Optional field metadata must be a JSON object" };
  }

  return {
    valid: true,
    recordId: recordId.trim(),
    sourceId: sourceId.trim(),
    label: label.trim(),
    confidence: typeof confidence === "number" ? confidence : undefined,
  };
}

export function evaluateDeliverableDeterministically(params: {
  contract: ContractRecord;
  policy: AcceptancePolicyVersionRecord;
  deliverable: DeliverableRecord;
  referenceByIdentity: Map<string, ReferenceItemRecord>;
  isDuplicate: boolean;
  remainingAcceptedCapacity: number;
}): {
  verdict: ReceiptVerdict;
  deliverableStatus: DeliverableStatus;
  reasonCodes: ReasonCode[];
  reasonSummary: string;
  billableAmountMinor: number;
} {
  const {
    contract,
    policy,
    deliverable,
    referenceByIdentity,
    isDuplicate,
    remainingAcceptedCapacity,
  } = params;

  const schemaCheck = validateCanonicalSchema(deliverable.payload);
  if (!schemaCheck.valid) {
    return {
      verdict: "REJECTED",
      deliverableStatus: "REJECTED",
      reasonCodes: ["INVALID_SCHEMA"],
      reasonSummary: schemaCheck.reason,
      billableAmountMinor: 0,
    };
  }

  const refItem = referenceByIdentity.get(deliverable.billableIdentity);
  if (!refItem) {
    return {
      verdict: "REJECTED",
      deliverableStatus: "REJECTED",
      reasonCodes: ["UNKNOWN_SOURCE_IDENTITY"],
      reasonSummary: `Source identity '${schemaCheck.sourceId}' is not present in the locked buyer source manifest.`,
      billableAmountMinor: 0,
    };
  }

  if (isDuplicate) {
    return {
      verdict: "DUPLICATE",
      deliverableStatus: "DUPLICATE",
      reasonCodes: ["DUPLICATE_BILLABLE_IDENTITY"],
      reasonSummary: `Duplicate submission for billable identity '${deliverable.billableIdentity}'; excluded from billing.`,
      billableAmountMinor: 0,
    };
  }

  if (!policy.rules.permittedLabels.includes(schemaCheck.label)) {
    return {
      verdict: "REJECTED",
      deliverableStatus: "REJECTED",
      reasonCodes: ["INVALID_PERMITTED_LABEL"],
      reasonSummary: `Submitted label '${schemaCheck.label}' is outside the contract permitted label set.`,
      billableAmountMinor: 0,
    };
  }

  if (refItem.expectedLabel !== null && schemaCheck.label !== refItem.expectedLabel) {
    return {
      verdict: "REJECTED",
      deliverableStatus: "REJECTED",
      reasonCodes: ["REFERENCE_MISMATCH"],
      reasonSummary: "Submitted label did not satisfy locked acceptance reference criteria.",
      billableAmountMinor: 0,
    };
  }

  const missingRef = policy.rules.requireReferenceMatch && refItem.expectedLabel === null;
  const lowConfidence =
    schemaCheck.confidence !== undefined && schemaCheck.confidence < policy.rules.minConfidence;

  if (missingRef || lowConfidence) {
    const codes: ReasonCode[] = [];
    const parts: string[] = [];
    if (missingRef) {
      codes.push("MISSING_REFERENCE_EVIDENCE");
      parts.push("no reference label available for automated verification");
    }
    if (lowConfidence) {
      codes.push("LOW_ADVISORY_CONFIDENCE");
      parts.push(
        `advisory confidence ${schemaCheck.confidence} is below policy threshold ${policy.rules.minConfidence}`
      );
    }
    return {
      verdict: "REVIEW_REQUIRED",
      deliverableStatus: "REVIEW_REQUIRED",
      reasonCodes: codes,
      reasonSummary: `Routed to human review: ${parts.join("; ")}.`,
      billableAmountMinor: 0,
    };
  }

  if (remainingAcceptedCapacity <= 0) {
    return {
      verdict: "REJECTED",
      deliverableStatus: "REJECTED",
      reasonCodes: ["CAPACITY_EXCEEDED"],
      reasonSummary: `Contract accepted quantity cap (${contract.orderedQuantity}) has already been reached.`,
      billableAmountMinor: 0,
    };
  }

  return {
    verdict: "ACCEPTED",
    deliverableStatus: "ACCEPTED",
    reasonCodes: ["VALID_REFERENCE_MATCH"],
    reasonSummary: "Satisfied schema, trusted manifest, label policy, and reference match criteria.",
    billableAmountMinor: contract.unitPriceMinor,
  };
}

export async function runVerificationService(
  repo: ProofLedgerRepository,
  actor: SessionActor,
  contractId: string,
  submissionId?: string
): Promise<VerificationSummary> {
  if (!["BUYER", "REVIEWER", "VENDOR"].includes(actor.role)) {
    throw new DomainError(
      "FORBIDDEN_VERIFICATION",
      403,
      "User role is not permitted to run verification."
    );
  }

  return withEntityLock(`verify:${contractId}`, async () => {
    const contract = await repo.getContractById(contractId);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    if (actor.isDemoWorkspace && contract.workspaceScope !== "DEMO") {
      throw new DomainError(
        "FORBIDDEN_DEMO_BOUNDARY",
        403,
        "Demo accounts cannot verify non-demo contracts."
      );
    }

    const isOwner =
      (actor.role === "BUYER" &&
        (contract.buyerId === actor.userId || contract.buyerOrgId === actor.organisationId)) ||
      (actor.role === "VENDOR" &&
        (contract.vendorId === actor.userId || contract.vendorOrgId === actor.organisationId)) ||
      (actor.role === "REVIEWER" && contract.reviewerId === actor.userId);
    if (!isOwner) {
      throw new DomainError("FORBIDDEN_CONTRACT_ACCESS", 403, "Access denied to contract.");
    }

    const policy = contract.activePolicyId
      ? await repo.getAcceptancePolicyById(contract.activePolicyId)
      : null;
    if (!policy) {
      throw new DomainError("POLICY_MISSING", 500, "Contract acceptance policy missing.");
    }

    const submissions = await repo.listSubmissions(contract.id);
    const targetSubmission = submissionId
      ? submissions.find((s) => s.id === submissionId)
      : submissions[0];
    if (!targetSubmission) {
      throw new DomainError("SUBMISSION_NOT_FOUND", 404, "No submission found to verify.");
    }

    const allDeliverables = await repo.listDeliverables(contract.id);
    const targetDeliverables = allDeliverables.filter(
      (d) => d.submissionId === targetSubmission.id
    );
    if (targetDeliverables.length === 0) {
      throw new DomainError("NO_DELIVERABLES", 400, "Target submission has no deliverables.");
    }

    const existingReceiptsAll = await repo.listVerificationReceipts(contract.id, true);
    const existingReceiptsByDeliverable = new Map<string, VerificationReceiptRecord[]>();
    const currentReceiptByIdentity = new Map<string, VerificationReceiptRecord>();

    for (const r of existingReceiptsAll) {
      const arr = existingReceiptsByDeliverable.get(r.deliverableId) ?? [];
      arr.push(r);
      existingReceiptsByDeliverable.set(r.deliverableId, arr);
      if (r.isCurrent) {
        currentReceiptByIdentity.set(r.billableIdentity, r);
      }
    }

    // Track already accepted current receipts (including any prior partial run in this submission)
    let totalAcceptedSoFar = Array.from(currentReceiptByIdentity.values()).filter(
      (r) => r.verdict === "ACCEPTED"
    ).length;

    const referenceItems = await repo.getReferenceItems(contract.id, contract.policyVersion);
    const referenceByIdentity = new Map<string, ReferenceItemRecord>(
      referenceItems.map((r) => [r.billableIdentity, r])
    );

    const deliverableUpdates: Array<{ id: string; status: DeliverableStatus }> = [];
    const receiptsToInsert: VerificationReceiptRecord[] = [];
    const supersededReceiptUpdates: Array<{ id: string; supersededByReceiptId: string }> = [];
    const supersededIdsSet = new Set<string>();

    let accepted = 0;
    let rejected = 0;
    let duplicate = 0;
    let reviewRequired = 0;

    const now = new Date().toISOString();

    for (const deliverable of targetDeliverables) {
      const existingForDeliverable = existingReceiptsByDeliverable.get(deliverable.id);
      if (existingForDeliverable && existingForDeliverable.length > 0) {
        const latest = existingForDeliverable[existingForDeliverable.length - 1];
        if (latest.verdict === "ACCEPTED") accepted += 1;
        else if (latest.verdict === "REJECTED") rejected += 1;
        else if (latest.verdict === "DUPLICATE") duplicate += 1;
        else if (latest.verdict === "REVIEW_REQUIRED") reviewRequired += 1;
        continue;
      }

      const isDuplicate = !deliverable.isCurrent;
      const priorSuperseded = deliverable.supersedesDeliverableId
        ? existingReceiptsByDeliverable
            .get(deliverable.supersedesDeliverableId)
            ?.find((r) => r.isCurrent) ?? currentReceiptByIdentity.get(deliverable.billableIdentity)
        : undefined;
      const priorAcceptedFreed =
        priorSuperseded && priorSuperseded.verdict === "ACCEPTED" ? 1 : 0;

      const remainingCapacity = Math.max(
        0,
        contract.orderedQuantity - (totalAcceptedSoFar - priorAcceptedFreed)
      );

      const outcome = evaluateDeliverableDeterministically({
        contract,
        policy,
        deliverable,
        referenceByIdentity,
        isDuplicate,
        remainingAcceptedCapacity: remainingCapacity,
      });

      if (outcome.verdict === "ACCEPTED") {
        accepted += 1;
        totalAcceptedSoFar += 1 - priorAcceptedFreed;
      } else {
        if (outcome.verdict === "REJECTED") rejected += 1;
        else if (outcome.verdict === "DUPLICATE") duplicate += 1;
        else if (outcome.verdict === "REVIEW_REQUIRED") reviewRequired += 1;
        totalAcceptedSoFar -= priorAcceptedFreed;
      }

      const receiptId = newId("rcp");
      const evidenceHash = canonicalHash({
        contractId: contract.id,
        submissionId: targetSubmission.id,
        deliverableId: deliverable.id,
        deliverableContentHash: deliverable.contentHash,
        billableIdentity: deliverable.billableIdentity,
        policyId: policy.id,
        policyVersion: policy.version,
        verdict: outcome.verdict,
        reasonCodes: outcome.reasonCodes,
        verificationMethod: "DETERMINISTIC",
        reviewerId: null,
        reviewJustification: null,
        billableAmountMinor: outcome.billableAmountMinor,
      });

      if (
        deliverable.supersedesDeliverableId &&
        priorSuperseded &&
        priorSuperseded.isCurrent &&
        !supersededIdsSet.has(priorSuperseded.id)
      ) {
        supersededIdsSet.add(priorSuperseded.id);
        supersededReceiptUpdates.push({
          id: priorSuperseded.id,
          supersededByReceiptId: receiptId,
        });
      }

      deliverableUpdates.push({ id: deliverable.id, status: outcome.deliverableStatus });
      receiptsToInsert.push({
        id: receiptId,
        contractId: contract.id,
        submissionId: targetSubmission.id,
        deliverableId: deliverable.id,
        billableIdentity: deliverable.billableIdentity,
        policyId: policy.id,
        policyVersion: policy.version,
        verdict: outcome.verdict,
        reasonCodes: outcome.reasonCodes,
        reasonSummary: outcome.reasonSummary,
        evidenceHash,
        verificationMethod: "DETERMINISTIC",
        reviewerId: null,
        reviewJustification: null,
        billableAmountMinor: outcome.billableAmountMinor,
        isCurrent: deliverable.isCurrent,
        supersededByReceiptId: null,
        createdAt: now,
      });
    }

    const totalContractAccepted = Math.max(0, totalAcceptedSoFar);
    const eligibleSettlementMinor = totalContractAccepted * contract.unitPriceMinor;
    const totalProcessed = targetDeliverables.length;
    const acceptanceRate =
      totalProcessed > 0 ? Math.round((accepted / totalProcessed) * 10000) / 100 : 0;

    const nextContractStatus =
      reviewRequired > 0 && accepted === 0 ? "REVIEW_REQUIRED" : "VERIFIED";

    if (receiptsToInsert.length > 0 || targetSubmission.status !== "VERIFIED") {
      await repo.saveVerificationRun({
        contractId: contract.id,
        submissionId: targetSubmission.id,
        submissionStatus: "VERIFIED",
        deliverableUpdates,
        receiptsToInsert,
        supersededReceiptUpdates,
        nextContractStatus,
        actor: { id: actor.userId, role: actor.role },
        summary: {
          totalProcessed,
          accepted,
          rejected,
          duplicate,
          reviewRequired,
          totalAcceptedContractUnits: totalContractAccepted,
          eligibleSettlementMinor,
        },
      });
    }

    return {
      contractId: contract.id,
      submissionId: targetSubmission.id,
      totalProcessed,
      accepted,
      rejected,
      duplicate,
      reviewRequired,
      totalAcceptedContractUnits: totalContractAccepted,
      eligibleSettlementMinor,
      acceptanceRate,
    };
  });
}
