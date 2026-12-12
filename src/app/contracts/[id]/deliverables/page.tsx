"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowRight,
  Download,
  FileUp,
  Loader2,
  Lock,
  Unlock,
} from "lucide-react";
import { ContractContextHeader } from "@/components/contract-context-header";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type {
  ContractRecord,
  SettlementRecord,
  SubmissionRecord,
} from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

export default function DeliverablesPage() {
  const params = useParams<{ id: string }>();
  const { actor, refreshNotifications } = useSession();

  const [contract, setContract] = useState<ContractRecord | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);
  const [verifiedValueMinor, setVerifiedValueMinor] = useState(0);
  const [loading, setLoading] = useState(true);

  const [fileName, setFileName] = useState("submission.json");
  const [rawContent, setRawContent] = useState("");
  const [previewRows, setPreviewRows] = useState<Record<string, unknown>[]>([]);
  const [isCorrection, setIsCorrection] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, sRes] = await Promise.all([
        fetch(`/api/contracts/${params.id}`, { cache: "no-store" }),
        fetch(`/api/contracts/${params.id}/submissions`, { cache: "no-store" }),
      ]);
      if (cRes.ok) {
        const cJson = await cRes.json();
        setContract(cJson.contract);
        setSettlements(cJson.settlements ?? []);
        setVerifiedValueMinor(cJson.summary?.verifiedValueMinor ?? 0);
      }
      if (sRes.ok) {
        const sJson = await sRes.json();
        setSubmissions(sJson.submissions ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor || !params.id) return;
      try {
        const [cRes, sRes] = await Promise.all([
          fetch(`/api/contracts/${params.id}`, { cache: "no-store" }),
          fetch(`/api/contracts/${params.id}/submissions`, { cache: "no-store" }),
        ]);
        if (!active) return;
        if (cRes.ok) {
          const cJson = await cRes.json();
          setContract(cJson.contract);
          setSettlements(cJson.settlements ?? []);
          setVerifiedValueMinor(cJson.summary?.verifiedValueMinor ?? 0);
        }
        if (sRes.ok) {
          const sJson = await sRes.json();
          setSubmissions(sJson.submissions ?? []);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, params.id]);

  function computePreview(name: string, text: string) {
    try {
      if (name.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.records)
            ? parsed.records
            : [];
        setPreviewRows(list.slice(0, 8));
      } else {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length > 1) {
          const headers = lines[0].split(",").map((h) => h.trim());
          const rows = lines.slice(1, 9).map((line) => {
            const cols = line.split(",");
            const row: Record<string, unknown> = {};
            headers.forEach((h, i) => (row[h] = (cols[i] || "").trim()));
            return row;
          });
          setPreviewRows(rows);
        } else {
          setPreviewRows([]);
        }
      }
    } catch {
      setPreviewRows([]);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setFileName(file.name);
    setRawContent(text);
    computePreview(file.name, text);
  }

  function loadSampleCorrection() {
    const labels = [
      "SENTIMENT_POSITIVE",
      "SENTIMENT_NEGATIVE",
      "SENTIMENT_NEUTRAL",
    ] as const;
    const sample = [86, 87, 88, 89, 90].map((i) => ({
      record_id: `rec-fix-0${i}`,
      source_id: `item-0${i}`,
      label: labels[i % 3],
      confidence: 0.98,
      metadata: { batch: "correction-v2" },
    }));
    const json = JSON.stringify(sample, null, 2);
    setFileName("benchmark_a_correction_v2.json");
    setRawContent(json);
    setIsCorrection(true);
    computePreview("benchmark_a_correction_v2.json", json);
  }

  async function handleSubmitDataset(e: React.FormEvent) {
    e.preventDefault();
    setUploading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/contracts/${params.id}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName,
          content: rawContent,
          isCorrection,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json?.error?.message || "Failed to upload dataset.",
        });
        return;
      }
      setFeedback({
        type: "ok",
        text: `Submission #${json.submission.submissionNumber} recorded (${json.deliverableCount} deliverable rows, ${json.supersededCount} superseded). Proceed to Verification.`,
      });
      setRawContent("");
      setPreviewRows([]);
      await loadData();
      await refreshNotifications();
    } finally {
      setUploading(false);
    }
  }

  if (loading && !contract) {
    return <div className="p-8 text-sm text-slate-500">Loading deliverables…</div>;
  }
  if (!contract) {
    return (
      <div className="p-6 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        Contract not found or inaccessible.
      </div>
    );
  }

  const settled = settlements.find(
    (s) =>
      s.status === "SETTLED" &&
      s.reconciledAt !== null &&
      s.capturedAmountMinor === s.approvedAmountMinor &&
      s.capturedAmountMinor > 0
  );
  const downloadUnlocked = Boolean(settled && contract.status !== "RECONCILIATION_REQUIRED");
  const isVendor = actor?.role === "VENDOR";
  const isBuyer = actor?.role === "BUYER";

  return (
    <div>
      <ContractContextHeader
        contract={contract}
        verifiedValueMinor={verifiedValueMinor}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Vendor Upload & Preview */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Submit Deliverable Dataset (JSON or CSV)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Canonical fields: <code className="font-mono-tech">record_id</code>,{" "}
                  <code className="font-mono-tech">source_id</code>,{" "}
                  <code className="font-mono-tech">label</code>, optional{" "}
                  <code className="font-mono-tech">confidence</code> &amp;{" "}
                  <code className="font-mono-tech">metadata</code>. Max 5MB.
                </p>
              </div>
              {isVendor && (
                <button
                  type="button"
                  onClick={loadSampleCorrection}
                  className="text-xs font-medium text-[#635BFF] hover:underline"
                >
                  Fill Benchmark A Correction Patch
                </button>
              )}
            </div>

            {!isVendor ? (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600">
                Switch to the <strong>Vendor</strong> role in the header to submit initial
                or corrected deliverables.
              </div>
            ) : (
              <form onSubmit={handleSubmitDataset} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-2.5 text-xs font-medium text-slate-700 hover:border-[#635BFF] cursor-pointer">
                    <FileUp className="h-4 w-4 text-[#635BFF]" />
                    Choose .json or .csv file
                    <input
                      type="file"
                      accept=".json,.csv"
                      onChange={handleFileSelect}
                      className="hidden"
                    />
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={isCorrection}
                      onChange={(e) => setIsCorrection(e.target.checked)}
                    />
                    Versioned correction (replaces prior REJECTED / REVIEW_REQUIRED)
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      File Name
                    </label>
                    <input
                      required
                      type="text"
                      value={fileName}
                      onChange={(e) => {
                        setFileName(e.target.value);
                        computePreview(e.target.value, rawContent);
                      }}
                      className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-mono-tech"
                    />
                  </div>
                </div>

                <textarea
                  rows={7}
                  required
                  placeholder="Paste JSON array or CSV rows here, or choose a file above…"
                  value={rawContent}
                  onChange={(e) => {
                    setRawContent(e.target.value);
                    computePreview(fileName, e.target.value);
                  }}
                  className="w-full rounded-lg border border-slate-200 p-3 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
                />

                {previewRows.length > 0 && (
                  <div className="rounded-lg border border-slate-200 overflow-hidden">
                    <div className="bg-slate-50 px-3 py-2 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                      Pre-Submission Preview (first {previewRows.length} rows)
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-white border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-3 py-1.5">record_id</th>
                            <th className="px-3 py-1.5">source_id</th>
                            <th className="px-3 py-1.5">label</th>
                            <th className="px-3 py-1.5">confidence</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono-tech">
                          {previewRows.map((r, i) => (
                            <tr key={i}>
                              <td className="px-3 py-1.5">{String(r.record_id ?? "—")}</td>
                              <td className="px-3 py-1.5">{String(r.source_id ?? "—")}</td>
                              <td className="px-3 py-1.5">{String(r.label ?? "—")}</td>
                              <td className="px-3 py-1.5">{String(r.confidence ?? "—")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {feedback && (
                  <div
                    className={`rounded-lg px-4 py-2.5 text-xs border ${
                      feedback.type === "ok"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-red-50 border-red-200 text-red-700"
                    }`}
                  >
                    {feedback.text}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <Link
                    href={`/contracts/${contract.id}/verification`}
                    className="text-xs font-medium text-[#635BFF] hover:underline inline-flex items-center gap-1"
                  >
                    Go to Verification Workspace <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="submit"
                    disabled={uploading || !rawContent.trim()}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
                  >
                    {uploading && <Loader2 className="h-4 w-4 animate-spin" />}
                    Submit Deliverable Dataset
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Submission History */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-slate-900">
                Submission History (Private Evidence Storage)
              </h3>
            </div>
            {submissions.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">
                No datasets submitted yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">#</th>
                      <th className="px-4 py-2.5 font-medium">File</th>
                      <th className="px-4 py-2.5 font-medium">Rows</th>
                      <th className="px-4 py-2.5 font-medium">SHA-256 File Hash</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Submitted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {submissions.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-2.5 font-mono-tech">
                          #{s.submissionNumber} {s.isCorrection ? "(Fix)" : ""}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {s.fileName}
                        </td>
                        <td className="px-4 py-2.5 font-mono-tech">{s.rawRecordCount}</td>
                        <td className="px-4 py-2.5 font-mono-tech text-[11px] text-slate-500">
                          {shortHash(s.fileHash, 12)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={s.status} />
                        </td>
                        <td className="px-4 py-2.5 text-slate-500">
                          {formatTimestamp(s.submittedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right: Payment-Gated Verified Dataset Download */}
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              {downloadUnlocked ? (
                <Unlock className="h-4 w-4 text-emerald-600" />
              ) : (
                <Lock className="h-4 w-4 text-amber-600" />
              )}
              Payment-Gated Dataset Release
            </div>

            {downloadUnlocked && settled ? (
              <div className="space-y-3">
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900">
                  Payment reconciled ({formatUsdMinor(settled.capturedAmountMinor)}).
                  Only settled <strong>ACCEPTED</strong> records are exported; rejected,
                  duplicate, and unresolved records are excluded.
                </div>

                {isBuyer ? (
                  <div className="space-y-2">
                    <a
                      href={`/api/contracts/${contract.id}/download?format=json`}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#5249f5]"
                    >
                      <Download className="h-4 w-4" />
                      Download Verified JSON + Evidence Manifest
                    </a>
                    <a
                      href={`/api/contracts/${contract.id}/download?format=csv`}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-4 w-4" />
                      Download Accepted Records (CSV)
                    </a>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Dataset export is restricted to the contract <strong>Buyer</strong>.
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 space-y-2">
                <div className="font-semibold text-slate-800">Download Locked</div>
                <p>
                  {contract.status === "RECONCILIATION_REQUIRED"
                    ? "Reconciliation mismatch detected. Dataset release remains blocked until resolved."
                    : "Verified dataset downloads remain locked until the Buyer completes settlement approval, capture, and payment reconciliation."}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
