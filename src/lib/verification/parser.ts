import { parseCsvRows } from "@/lib/domain/contracts";
import { DomainError, MAX_DEMO_RECORDS, MAX_UPLOAD_BYTES } from "@/lib/types/domain";

export interface ParsedSubmissionDataset {
  format: "json" | "csv";
  rawBytes: Buffer;
  records: Record<string, unknown>[];
}

export function parseSubmissionFile(
  fileName: string,
  rawInput: Buffer | string,
  maxRecords: number = MAX_DEMO_RECORDS
): ParsedSubmissionDataset {
  const rawBytes = typeof rawInput === "string" ? Buffer.from(rawInput, "utf8") : rawInput;
  if (rawBytes.byteLength === 0) {
    throw new DomainError("EMPTY_FILE", 400, "Uploaded dataset file is empty.");
  }
  if (rawBytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new DomainError(
      "FILE_TOO_LARGE",
      413,
      `Uploaded dataset exceeds the 5MB limit (${rawBytes.byteLength} bytes).`
    );
  }

  const lowerName = fileName.toLowerCase();
  const format: "json" | "csv" | null = lowerName.endsWith(".json")
    ? "json"
    : lowerName.endsWith(".csv")
      ? "csv"
      : null;

  if (!format) {
    throw new DomainError(
      "UNSUPPORTED_FILE_FORMAT",
      400,
      "Only .json and .csv dataset files are supported."
    );
  }

  const text = rawBytes.toString("utf8").replace(/^\uFEFF/, "").trim();
  if (!text) {
    throw new DomainError("EMPTY_DATASET", 400, "Dataset contains no records.");
  }
  if (text.includes("\u0000")) {
    throw new DomainError("INVALID_DATASET_ENCODING", 400, "Dataset contains invalid null bytes.");
  }

  let records: Record<string, unknown>[];

  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new DomainError("INVALID_JSON", 400, "Dataset file is not valid JSON.");
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as Record<string, unknown>).records)
        ? ((parsed as Record<string, unknown>).records as unknown[])
        : null;
    if (!list) {
      throw new DomainError(
        "INVALID_DATASET_STRUCTURE",
        400,
        "JSON dataset must be an array of objects or { records: [...] }."
      );
    }
    records = list.map((item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { _invalidRawValue: item }
    );
  } else {
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      throw new DomainError(
        "EMPTY_CSV_DATASET",
        400,
        "CSV dataset must include a header row and at least one record row."
      );
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    if (headers.length === 0 || headers.every((h) => !h)) {
      throw new DomainError("INVALID_CSV_HEADER", 400, "CSV header row is invalid.");
    }
    records = rows.slice(1).map((cols) => {
      const row: Record<string, unknown> = {};
      headers.forEach((header, idx) => {
        if (!header) return;
        const val = cols[idx] !== undefined ? cols[idx].trim() : "";
        if (header === "confidence" && val !== "") {
          const num = Number(val);
          row[header] = Number.isNaN(num) ? val : num;
        } else if (header === "metadata" && val !== "") {
          try {
            row[header] = JSON.parse(val);
          } catch {
            row[header] = val;
          }
        } else if (val !== "") {
          row[header] = val;
        }
      });
      return row;
    });
  }

  if (records.length === 0) {
    throw new DomainError("EMPTY_DATASET", 400, "Dataset contains zero deliverable records.");
  }

  const effectiveLimit = Math.min(Math.max(1, maxRecords), 10_000);
  if (records.length > effectiveLimit) {
    throw new DomainError(
      "RECORD_LIMIT_EXCEEDED",
      400,
      `Submission contains ${records.length} records, exceeding limit of ${effectiveLimit}.`
    );
  }

  return {
    format,
    rawBytes,
    records,
  };
}
