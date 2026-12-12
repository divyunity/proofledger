import type { CreateContractRequest } from "@/lib/domain/contracts";

export interface GeneratedFixtureBundle {
  key: "benchmark_a" | "benchmark_b" | "zero_acceptance" | "sub_minimum";
  name: string;
  description: string;
  contractInput: CreateContractRequest;
  submissionFileName: string;
  submissionJson: string;
  correctionFileName?: string;
  correctionJson?: string;
  expectedSummary: {
    orderedQuantity: number;
    unitPriceMinor: number;
    maxAmountMinor: number;
    accepted: number;
    rejected: number;
    duplicate: number;
    reviewRequired: number;
    expectedSettlementMinor: number;
  };
}

export function buildBenchmarkAFixture(): GeneratedFixtureBundle {
  const labels = ["SENTIMENT_POSITIVE", "SENTIMENT_NEGATIVE", "SENTIMENT_NEUTRAL"];
  const referenceItems: Array<{ sourceId: string; expectedLabel: string | null }> = [];
  const submissionRecords: Array<Record<string, unknown>> = [];

  // 100 trusted buyer manifest items:
  // item-001..item-097 have gold labels; item-098..item-100 have null expectedLabel -> REVIEW_REQUIRED
  for (let i = 1; i <= 100; i += 1) {
    const padded = String(i).padStart(3, "0");
    const sourceId = `item-${padded}`;
    const expectedLabel = i <= 97 ? labels[i % 3] : null;
    referenceItems.push({ sourceId, expectedLabel });
  }

  // 1..85: Valid matching records -> 85 ACCEPTED
  for (let i = 1; i <= 85; i += 1) {
    const padded = String(i).padStart(3, "0");
    const sourceId = `item-${padded}`;
    submissionRecords.push({
      record_id: `rec-${padded}`,
      source_id: sourceId,
      label: labels[i % 3],
      confidence: 0.96,
      metadata: { batch: "benchmark-a", annotator: `ann-${(i % 4) + 1}` },
    });
  }

  // 86..90: Known reference label mismatch -> 5 REJECTED
  for (let i = 86; i <= 90; i += 1) {
    const padded = String(i).padStart(3, "0");
    const wrongLabel = labels[(i + 1) % 3];
    submissionRecords.push({
      record_id: `rec-${padded}`,
      source_id: `item-${padded}`,
      label: wrongLabel,
      confidence: 0.91,
      metadata: { batch: "benchmark-a" },
    });
  }

  // 91: Unsupported label -> 1 REJECTED
  submissionRecords.push({
    record_id: "rec-091",
    source_id: "item-091",
    label: "INVALID_SENTIMENT_TAG",
    confidence: 0.93,
  });

  // 92: Unknown source identity (not in buyer manifest) -> 1 REJECTED
  submissionRecords.push({
    record_id: "rec-092",
    source_id: "unregistered-source-999",
    label: "SENTIMENT_POSITIVE",
    confidence: 0.95,
  });

  // 93: Invalid schema (missing required label) -> 1 REJECTED (Total Rejected = 8)
  submissionRecords.push({
    record_id: "rec-093",
    source_id: "item-093",
    label: "",
    confidence: 0.89,
  });

  // 94..97: Duplicate billable identities repeating item-001..item-004 -> 4 DUPLICATE
  for (let i = 1; i <= 4; i += 1) {
    const padded = String(i).padStart(3, "0");
    submissionRecords.push({
      record_id: `rec-dup-${padded}`,
      source_id: `item-${padded}`,
      label: labels[i % 3],
      confidence: 0.97,
      metadata: { duplicate_retry: true },
    });
  }

  // 98..100: Missing reference label -> 3 REVIEW_REQUIRED
  for (let i = 98; i <= 100; i += 1) {
    const padded = String(i).padStart(3, "0");
    submissionRecords.push({
      record_id: `rec-${padded}`,
      source_id: `item-${padded}`,
      label: labels[i % 3],
      confidence: 0.85,
      metadata: { batch: "benchmark-a", note: "spot-check-unlabeled" },
    });
  }

  // Correction patch fixing the 5 mismatched records (item-086..item-090)
  const correctionRecords = [86, 87, 88, 89, 90].map((i) => {
    const padded = String(i).padStart(3, "0");
    return {
      record_id: `rec-fix-${padded}`,
      source_id: `item-${padded}`,
      label: labels[i % 3],
      confidence: 0.98,
      metadata: { batch: "benchmark-a-correction-v2" },
    };
  });

  return {
    key: "benchmark_a",
    name: "Benchmark A — Sentiment Dataset (100 units @ $0.20)",
    description:
      "Mandatory PRD benchmark: 100 ordered units ($20.00 max). Produces 85 accepted ($17.00), 8 rejected, 4 duplicate, and 3 review-required.",
    contractInput: {
      title: "Customer Support Sentiment Batch #A1",
      description:
        "100-record sentiment classification contract with locked manifest and partial gold-standard coverage.",
      vendorId: "usr-vendor-demo",
      reviewerId: "usr-reviewer-demo",
      orderedQuantity: 100,
      unitPriceMinor: 20,
      currency: "usd",
      settlementMode: "MANUAL_CAPTURE",
      workspaceScope: "DEMO",
      rules: {
        permittedLabels: labels,
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 200,
        allowCorrectionsBeforeApproval: true,
      },
      referenceItems,
    },
    submissionFileName: "benchmark_a_submission.json",
    submissionJson: JSON.stringify(submissionRecords, null, 2),
    correctionFileName: "benchmark_a_correction_v2.json",
    correctionJson: JSON.stringify(correctionRecords, null, 2),
    expectedSummary: {
      orderedQuantity: 100,
      unitPriceMinor: 20,
      maxAmountMinor: 2000,
      accepted: 85,
      rejected: 8,
      duplicate: 4,
      reviewRequired: 3,
      expectedSettlementMinor: 1700,
    },
  };
}

export function buildBenchmarkBFixture(): GeneratedFixtureBundle {
  const labels = ["BILLING", "TECHNICAL", "ACCOUNT", "FRAUD"];
  const referenceItems: Array<{ sourceId: string; expectedLabel: string | null }> = [];
  const submissionRecords: Array<Record<string, unknown>> = [];

  for (let i = 101; i <= 140; i += 1) {
    const sourceId = `case-${i}`;
    // case-139 missing expectedLabel -> REVIEW_REQUIRED
    const expectedLabel = i === 139 ? null : labels[i % 4];
    referenceItems.push({ sourceId, expectedLabel });
  }

  // 30 ACCEPTED (case-101..case-130)
  for (let i = 101; i <= 130; i += 1) {
    submissionRecords.push({
      record_id: `tkt-${i}`,
      source_id: `case-${i}`,
      label: labels[i % 4],
      confidence: 0.92,
    });
  }

  // 2 REFERENCE_MISMATCH (case-131..case-132)
  for (let i = 131; i <= 132; i += 1) {
    submissionRecords.push({
      record_id: `tkt-${i}`,
      source_id: `case-${i}`,
      label: labels[(i + 1) % 4],
      confidence: 0.91,
    });
  }

  // 1 INVALID_PERMITTED_LABEL (case-133)
  submissionRecords.push({
    record_id: "tkt-133",
    source_id: "case-133",
    label: "LEGAL_OTHER",
    confidence: 0.88,
  });

  // 1 UNKNOWN_SOURCE_IDENTITY
  submissionRecords.push({
    record_id: "tkt-134",
    source_id: "case-unknown-777",
    label: "FRAUD",
    confidence: 0.95,
  });

  // 1 INVALID_SCHEMA (missing record_id) -> total 5 REJECTED
  submissionRecords.push({
    record_id: "",
    source_id: "case-135",
    label: "ACCOUNT",
    confidence: 0.9,
  });

  // 3 DUPLICATE (repeat case-101..case-103)
  for (let i = 101; i <= 103; i += 1) {
    submissionRecords.push({
      record_id: `tkt-dup-${i}`,
      source_id: `case-${i}`,
      label: labels[i % 4],
      confidence: 0.93,
    });
  }

  // 2 REVIEW_REQUIRED: case-139 (missing reference) + case-140 (low confidence 0.61 < 0.80)
  submissionRecords.push({
    record_id: "tkt-139",
    source_id: "case-139",
    label: "FRAUD",
    confidence: 0.94,
  });
  submissionRecords.push({
    record_id: "tkt-140",
    source_id: "case-140",
    label: labels[140 % 4],
    confidence: 0.61,
  });

  return {
    key: "benchmark_b",
    name: "Benchmark B — Triage Classification (40 units @ $0.35)",
    description:
      "Second independent fixture (40 units @ $0.35 = $14.00 max): 30 accepted ($10.50), 5 rejected, 3 duplicate, 2 review-required.",
    contractInput: {
      title: "Support Ticket Triage Batch #B2",
      description: "Independent multi-class support triage verification fixture.",
      vendorId: "usr-vendor-demo",
      reviewerId: "usr-reviewer-demo",
      orderedQuantity: 40,
      unitPriceMinor: 35,
      currency: "usd",
      settlementMode: "MANUAL_CAPTURE",
      workspaceScope: "DEMO",
      rules: {
        permittedLabels: labels,
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 100,
        allowCorrectionsBeforeApproval: true,
      },
      referenceItems,
    },
    submissionFileName: "benchmark_b_submission.json",
    submissionJson: JSON.stringify(submissionRecords, null, 2),
    expectedSummary: {
      orderedQuantity: 40,
      unitPriceMinor: 35,
      maxAmountMinor: 1400,
      accepted: 30,
      rejected: 5,
      duplicate: 3,
      reviewRequired: 2,
      expectedSettlementMinor: 1050,
    },
  };
}

export function buildZeroAcceptanceFixture(): GeneratedFixtureBundle {
  const referenceItems = Array.from({ length: 10 }, (_, idx) => ({
    sourceId: `zero-${idx + 1}`,
    expectedLabel: "SAFE",
  }));
  const submissionRecords = Array.from({ length: 10 }, (_, idx) => ({
    record_id: `zr-${idx + 1}`,
    source_id: `zero-${idx + 1}`,
    label: "UNSAFE",
    confidence: 0.95,
  }));

  return {
    key: "zero_acceptance",
    name: "Edge Case — Zero Acceptance ($0.00 -> Cancel Auth)",
    description:
      "10 units @ $0.50 ($5.00 max) where all records fail reference verification -> triggers authorisation cancellation instead of zero capture.",
    contractInput: {
      title: "Safety Moderation Edge Case (Zero Accepted)",
      description: "Verifies AT-18 zero-value settlement cancels authorisation.",
      vendorId: "usr-vendor-demo",
      reviewerId: "usr-reviewer-demo",
      orderedQuantity: 10,
      unitPriceMinor: 50,
      currency: "usd",
      settlementMode: "MANUAL_CAPTURE",
      workspaceScope: "DEMO",
      rules: {
        permittedLabels: ["SAFE", "UNSAFE"],
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 50,
        allowCorrectionsBeforeApproval: true,
      },
      referenceItems,
    },
    submissionFileName: "zero_acceptance_submission.json",
    submissionJson: JSON.stringify(submissionRecords, null, 2),
    expectedSummary: {
      orderedQuantity: 10,
      unitPriceMinor: 50,
      maxAmountMinor: 500,
      accepted: 0,
      rejected: 10,
      duplicate: 0,
      reviewRequired: 0,
      expectedSettlementMinor: 0,
    },
  };
}

export function buildSubMinimumFixture(): GeneratedFixtureBundle {
  const referenceItems = Array.from({ length: 10 }, (_, idx) => ({
    sourceId: `sub-${idx + 1}`,
    expectedLabel: "PASS",
  }));
  const submissionRecords = Array.from({ length: 10 }, (_, idx) => ({
    record_id: `sm-${idx + 1}`,
    source_id: `sub-${idx + 1}`,
    label: idx < 2 ? "PASS" : "FAIL",
    confidence: 0.95,
  }));

  return {
    key: "sub_minimum",
    name: "Edge Case — Sub-Minimum Settlement ($0.40 Blocked)",
    description:
      "10 units @ $0.20 ($2.00 max) with only 2 accepted records ($0.40) -> blocked under $0.50 USD minimum policy.",
    contractInput: {
      title: "Sub-Minimum Threshold Edge Case ($0.40)",
      description: "Verifies positive settlements below 50 cents block capture cleanly.",
      vendorId: "usr-vendor-demo",
      reviewerId: "usr-reviewer-demo",
      orderedQuantity: 10,
      unitPriceMinor: 20,
      currency: "usd",
      settlementMode: "MANUAL_CAPTURE",
      workspaceScope: "DEMO",
      rules: {
        permittedLabels: ["PASS", "FAIL"],
        minConfidence: 0.8,
        requireReferenceMatch: true,
        caseSensitiveIdentity: true,
        maxUploadRecords: 50,
        allowCorrectionsBeforeApproval: true,
      },
      referenceItems,
    },
    submissionFileName: "sub_minimum_submission.json",
    submissionJson: JSON.stringify(submissionRecords, null, 2),
    expectedSummary: {
      orderedQuantity: 10,
      unitPriceMinor: 20,
      maxAmountMinor: 200,
      accepted: 2,
      rejected: 8,
      duplicate: 0,
      reviewRequired: 0,
      expectedSettlementMinor: 40,
    },
  };
}

export function getAllFixtureBundles(): GeneratedFixtureBundle[] {
  return [
    buildBenchmarkAFixture(),
    buildBenchmarkBFixture(),
    buildZeroAcceptanceFixture(),
    buildSubMinimumFixture(),
  ];
}
