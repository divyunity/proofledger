import { z } from "zod";
import { canonicalHash, newId } from "@/lib/crypto/hash";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import {
  DomainError,
  USD_MINIMUM_SETTLEMENT_MINOR,
  type AcceptancePolicyRules,
  type AcceptancePolicyVersionRecord,
  type ContractMemberRecord,
  type ContractRecord,
  type ReferenceItemRecord,
  type SessionActor,
  type SettlementMode,
  type WorkspaceScope,
} from "@/lib/types/domain";

export const referenceItemInputSchema = z.object({
  sourceId: z.string().trim().min(1, "sourceId is required"),
  expectedLabel: z.string().trim().min(1).nullable().optional(),
});

export const createContractInputSchema = z.object({
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(160),
  description: z.string().trim().max(1000).optional().default(""),
  vendorId: z.string().trim().min(1).optional(),
  reviewerId: z.string().trim().min(1).nullable().optional(),
  orderedQuantity: z.number().int().positive().max(10000),
  unitPriceMinor: z.number().int().positive().max(10_000_000),
  currency: z
    .string()
    .trim()
    .toLowerCase()
    .refine((val) => val === "usd", "Only USD ('usd') currency is supported"),
  settlementMode: z
    .enum(["MANUAL_CAPTURE", "METERED_BILLING"])
    .optional()
    .default("MANUAL_CAPTURE"),
  startAsDraft: z.boolean().optional().default(false),
  workspaceScope: z.enum(["DEMO", "SANDBOX"]).optional(),
  rules: z.object({
    permittedLabels: z
      .array(z.string().trim().min(1))
      .min(1, "At least one permitted label required"),
    minConfidence: z.number().min(0).max(1).optional().default(0.8),
    requireReferenceMatch: z.boolean().optional().default(true),
    caseSensitiveIdentity: z.boolean().optional().default(true),
    maxUploadRecords: z.number().int().positive().max(10000).optional(),
    allowCorrectionsBeforeApproval: z.boolean().optional().default(true),
  }),
  referenceItems: z
    .array(referenceItemInputSchema)
    .min(
      1,
      "A private buyer source manifest / reference dataset with at least 1 item is required"
    ),
});

export type CreateContractRequest = z.input<typeof createContractInputSchema>;

export function normalizeBillableIdentity(
  sourceId: string,
  caseSensitive: boolean
): string {
  const trimmed = sourceId.trim();
  return caseSensitive ? trimmed : trimmed.toLowerCase();
}

/**
 * RFC 4180 compliant CSV parser handling UTF-8 BOM, quoted multiline values, and escaped quotes ("").
 */
export function parseCsvRows(rawContent: string): string[][] {
  const content = rawContent.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === '"') {
      if (inQuotes && content[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\r" || ch === "\n") && !inQuotes) {
      if (ch === "\r" && content[i + 1] === "\n") {
        i += 1;
      }
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    rows.push(row);
  }
  return rows;
}

export function splitCsvLine(line: string): string[] {
  return parseCsvRows(line)[0] ?? [];
}

export function parseReferenceDatasetText(
  content: string,
  format: "json" | "csv"
): Array<{ sourceId: string; expectedLabel: string | null }> {
  const cleanContent = content.replace(/^\uFEFF/, "").trim();
  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleanContent);
    } catch {
      throw new DomainError("INVALID_REFERENCE_JSON", 400, "Reference file is not valid JSON.");
    }
    const items = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as Record<string, unknown>).records)
        ? ((parsed as Record<string, unknown>).records as unknown[])
        : null;
    if (!items) {
      throw new DomainError(
        "INVALID_REFERENCE_SCHEMA",
        400,
        "Reference JSON must be an array or { records: [...] }."
      );
    }
    return items.map((row, idx) => {
      if (!row || typeof row !== "object") {
        throw new DomainError(
          "INVALID_REFERENCE_ROW",
          400,
          `Reference row ${idx + 1} must be an object.`
        );
      }
      const obj = row as Record<string, unknown>;
      const sourceId = String(obj.source_id ?? obj.sourceId ?? "").trim();
      if (!sourceId) {
        throw new DomainError(
          "INVALID_REFERENCE_ROW",
          400,
          `Reference row ${idx + 1} is missing source_id.`
        );
      }
      const rawExpected = obj.expected_label ?? obj.expectedLabel ?? null;
      const expectedLabel =
        rawExpected === null ||
        rawExpected === undefined ||
        String(rawExpected).trim() === ""
          ? null
          : String(rawExpected).trim();
      return { sourceId, expectedLabel };
    });
  }

  const parsedRows = parseCsvRows(cleanContent);
  if (parsedRows.length < 2) {
    throw new DomainError(
      "INVALID_REFERENCE_CSV",
      400,
      "Reference CSV must include header row and at least one item."
    );
  }
  const headers = parsedRows[0].map((h) => h.trim().toLowerCase());
  const sourceIdx = headers.findIndex((h) => h === "source_id" || h === "sourceid");
  const expectedIdx = headers.findIndex(
    (h) => h === "expected_label" || h === "expectedlabel" || h === "label"
  );
  if (sourceIdx === -1) {
    throw new DomainError(
      "INVALID_REFERENCE_CSV",
      400,
      "Reference CSV must contain a source_id column."
    );
  }
  return parsedRows.slice(1).map((cols, i) => {
    const sourceId = (cols[sourceIdx] ?? "").trim();
    if (!sourceId) {
      throw new DomainError(
        "INVALID_REFERENCE_ROW",
        400,
        `Reference CSV row ${i + 2} is missing source_id.`
      );
    }
    const rawExpected = expectedIdx >= 0 ? (cols[expectedIdx] ?? "").trim() : "";
    return {
      sourceId,
      expectedLabel: rawExpected === "" ? null : rawExpected,
    };
  });
}

export async function createContractService(
  repo: ProofLedgerRepository,
  actor: SessionActor,
  rawInput: unknown
): Promise<{
  contract: ContractRecord;
  policy: AcceptancePolicyVersionRecord;
  manifestCount: number;
}> {
  if (actor.role !== "BUYER") {
    throw new DomainError(
      "FORBIDDEN_CONTRACT_CREATE",
      403,
      "Only an authorised Buyer can create a deliverable contract."
    );
  }

  const parsed = createContractInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError("INVALID_CONTRACT_INPUT", 400, "Invalid contract payload.", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;

  // Enforce strict workspace scope boundary: Demo actors can only create DEMO contracts;
  // Non-demo SANDBOX actors cannot create DEMO fixture contracts.
  const workspaceScope: WorkspaceScope = actor.isDemoWorkspace
    ? "DEMO"
    : input.workspaceScope === "DEMO"
      ? (() => {
          throw new DomainError(
            "FORBIDDEN_WORKSPACE_SCOPE",
            403,
            "Authenticated sandbox organisations cannot create isolated DEMO fixture contracts."
          );
        })()
      : "SANDBOX";

  if (actor.isDemoWorkspace && input.workspaceScope === "SANDBOX") {
    throw new DomainError(
      "FORBIDDEN_DEMO_BOUNDARY",
      403,
      "Demo Identity accounts cannot create real SANDBOX contracts."
    );
  }

  const maximumAmountMinor = input.orderedQuantity * input.unitPriceMinor;
  if (!Number.isSafeInteger(maximumAmountMinor) || maximumAmountMinor <= 0) {
    throw new DomainError(
      "INVALID_CONTRACT_VALUE",
      400,
      "Maximum contract amount must be a safe positive integer in minor units."
    );
  }

  if (maximumAmountMinor < USD_MINIMUM_SETTLEMENT_MINOR) {
    throw new DomainError(
      "BELOW_MINIMUM_CONTRACT_VALUE",
      400,
      `Maximum contract value (${maximumAmountMinor} cents) is below the conservative USD minimum of ${USD_MINIMUM_SETTLEMENT_MINOR} cents ($0.50).`
    );
  }

  const resolvedVendorId =
    input.vendorId ?? (actor.isDemoWorkspace ? "usr-vendor-demo" : undefined);
  if (!resolvedVendorId) {
    throw new DomainError(
      "INVALID_VENDOR",
      400,
      "An explicit assigned vendorId is required for sandbox contracts."
    );
  }
  const vendor = await repo.getUserById(resolvedVendorId);
  if (!vendor || vendor.role !== "VENDOR") {
    throw new DomainError("INVALID_VENDOR", 400, "Assigned vendor user not found.");
  }
  const vendorOrg = await repo.getOrganisationById(vendor.organisationId);
  if (!vendorOrg || (workspaceScope === "SANDBOX" && vendorOrg.isDemoWorkspace)) {
    throw new DomainError(
      "FORBIDDEN_DEMO_VENDOR_ON_SANDBOX",
      403,
      "Sandbox contracts cannot assign isolated demo vendor accounts."
    );
  }

  let reviewerId: string | null = null;
  let reviewerOrgId: string | null = null;
  const resolvedReviewerId =
    input.reviewerId !== undefined
      ? input.reviewerId
      : actor.isDemoWorkspace
        ? "usr-reviewer-demo"
        : null;

  if (resolvedReviewerId) {
    const reviewer = await repo.getUserById(resolvedReviewerId);
    if (!reviewer || reviewer.role !== "REVIEWER") {
      throw new DomainError("INVALID_REVIEWER", 400, "Assigned reviewer user not found.");
    }
    const reviewerOrg = await repo.getOrganisationById(reviewer.organisationId);
    if (!reviewerOrg || (workspaceScope === "SANDBOX" && reviewerOrg.isDemoWorkspace)) {
      throw new DomainError(
        "FORBIDDEN_DEMO_REVIEWER_ON_SANDBOX",
        403,
        "Sandbox contracts cannot assign isolated demo reviewer accounts."
      );
    }
    reviewerId = reviewer.id;
    reviewerOrgId = reviewer.organisationId;
  }

  const now = new Date().toISOString();
  const contractId = newId("ctr");
  const policyId = newId("pol");
  const policyVersion = 1;

  const rules: AcceptancePolicyRules = {
    permittedLabels: Array.from(new Set(input.rules.permittedLabels)),
    minConfidence: input.rules.minConfidence,
    requireReferenceMatch: input.rules.requireReferenceMatch,
    caseSensitiveIdentity: input.rules.caseSensitiveIdentity,
    maxUploadRecords:
      input.rules.maxUploadRecords ?? Math.min(10000, Math.max(input.orderedQuantity * 2, 100)),
    allowCorrectionsBeforeApproval: input.rules.allowCorrectionsBeforeApproval,
  };

  const seenIdentities = new Set<string>();
  const referenceItems: ReferenceItemRecord[] = [];
  for (const item of input.referenceItems) {
    const identity = normalizeBillableIdentity(item.sourceId, rules.caseSensitiveIdentity);
    if (seenIdentities.has(identity)) {
      throw new DomainError(
        "DUPLICATE_REFERENCE_IDENTITY",
        400,
        `Duplicate source_id in reference manifest: ${identity}`
      );
    }
    seenIdentities.add(identity);
    const expectedLabel = item.expectedLabel ? item.expectedLabel.trim() : null;
    if (expectedLabel !== null && !rules.permittedLabels.includes(expectedLabel)) {
      throw new DomainError(
        "INVALID_REFERENCE_LABEL",
        400,
        `Reference item ${identity} has expected_label '${expectedLabel}' which is not in permittedLabels.`
      );
    }
    referenceItems.push({
      id: newId("ref"),
      contractId,
      policyVersion,
      sourceId: item.sourceId.trim(),
      billableIdentity: identity,
      expectedLabel,
      referenceHash: canonicalHash({
        contractId,
        policyVersion,
        sourceId: item.sourceId.trim(),
        billableIdentity: identity,
        expectedLabel,
      }),
      createdAt: now,
    });
  }

  const referenceDatasetHash = canonicalHash(
    referenceItems
      .slice()
      .sort((a, b) => a.billableIdentity.localeCompare(b.billableIdentity))
      .map((r) => ({
        billableIdentity: r.billableIdentity,
        referenceHash: r.referenceHash,
      }))
  );
  const policyHash = canonicalHash({
    contractId,
    version: policyVersion,
    rules,
    referenceDatasetHash,
  });

  const policy: AcceptancePolicyVersionRecord = {
    id: policyId,
    contractId,
    version: policyVersion,
    rules,
    policyHash,
    referenceDatasetHash,
    lockedAt: now,
    createdAt: now,
  };

  const members: ContractMemberRecord[] = [
    {
      id: newId("mbr"),
      contractId,
      userId: actor.userId,
      organisationId: actor.organisationId,
      role: "BUYER",
      createdAt: now,
    },
    {
      id: newId("mbr"),
      contractId,
      userId: vendor.id,
      organisationId: vendor.organisationId,
      role: "VENDOR",
      createdAt: now,
    },
  ];
  if (reviewerId && reviewerOrgId) {
    members.push({
      id: newId("mbr"),
      contractId,
      userId: reviewerId,
      organisationId: reviewerOrgId,
      role: "REVIEWER",
      createdAt: now,
    });
  }

  const contract: ContractRecord = {
    id: contractId,
    buyerOrgId: actor.organisationId,
    vendorOrgId: vendor.organisationId,
    buyerId: actor.userId,
    vendorId: vendor.id,
    reviewerId,
    workspaceScope,
    title: input.title,
    description: input.description,
    orderedQuantity: input.orderedQuantity,
    unitPriceMinor: input.unitPriceMinor,
    maximumAmountMinor,
    currency: "usd",
    settlementMode: input.settlementMode as SettlementMode,
    status: input.startAsDraft ? "DRAFT" : "AWAITING_AUTHORISATION",
    policyVersion,
    activePolicyId: policyId,
    stripePaymentIntentId: null,
    authorisedAmountMinor: 0,
    authorisationExpiresAt: null,
    paymentGateway: null,
    createdAt: now,
    updatedAt: now,
  };

  const created = await repo.createContractWithPolicyAndReferences({
    contract,
    policy,
    referenceItems,
    members,
    actor: { id: actor.userId, role: actor.role },
  });

  return {
    contract: created,
    policy,
    manifestCount: referenceItems.length,
  };
}
