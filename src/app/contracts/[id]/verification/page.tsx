"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRight, CheckCircle2, Eye, Loader2, Play, X } from "lucide-react";
import { ContractContextHeader } from "@/components/contract-context-header";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import { VerificationV2Panel } from "@/components/verification-v2-panel";
import type { ContractRecord, VerificationReceiptRecord } from "@/lib/types/domain";
import { formatUsdMinor, shortHash } from "@/lib/utils";

interface EnrichedReceipt extends VerificationReceiptRecord {
  deliverableVersion: number;
  deliverableContentHash: string | null;
  deliverablePayload: Record<string, unknown> | null;
}

interface VerificationResponse {
  contractId: string;
  summary: {
    totalRecords: number;
    accepted: number;
    rejected: number;
    duplicate: number;
    reviewRequired: number;
    eligibleSettlementMinor: number;
    acceptanceRate: number;
  };
  receipts: EnrichedReceipt[];
}

export default function VerificationPage() {
  const params = useParams<{ id: string }>();
  const { actor, refreshNotifications } = useSession();

  const [contract, setContract] = useState<ContractRecord | null>(null);
  const [verification, setVerification] = useState<VerificationResponse | null>(null);
  const [verdictFilter, setVerdictFilter] = useState<string>("ALL");
  const [includeHistory, setIncludeHistory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<EnrichedReceipt | null>(null);

  const [reviewDecision, setReviewDecision] = useState<"ACCEPTED" | "REJECTED">("ACCEPTED");
  const [justification, setJustification] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, vRes] = await Promise.all([
        fetch(`/api/contracts/${params.id}`, { cache: "no-store" }),
        fetch(
          `/api/contracts/${params.id}/verification?verdict=${verdictFilter}&history=${includeHistory}`,
          { cache: "no-store" }
        ),
      ]);
      if (cRes.ok) {
        const cJson = await cRes.json();
        setContract(cJson.contract);
      }
      if (vRes.ok) {
        const vJson = await vRes.json();
        setVerification(vJson);
      }
    } finally {
      setLoading(false);
    }
  }, [params.id, verdictFilter, includeHistory]);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor || !params.id) return;
      try {
        const [cRes, vRes] = await Promise.all([
          fetch(`/api/contracts/${params.id}`, { cache: "no-store" }),
          fetch(
            `/api/contracts/${params.id}/verification?verdict=${verdictFilter}&history=${includeHistory}`,
            { cache: "no-store" }
          ),
        ]);
        if (!active) return;
        if (cRes.ok) {
          const cJson = await cRes.json();
          setContract(cJson.contract);
        }
        if (vRes.ok) {
          const vJson = await vRes.json();
          setVerification(vJson);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, params.id, verdictFilter, includeHistory]);

  async function handleRunVerification() {
    setRunning(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/contracts/${params.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({
          type: "err",
          text: json?.error?.message || "Verification run failed.",
        });
        return;
      }
      const s = json.summary;
      setMsg({
        type: "ok",
        text: `Deterministic verification completed: ${s.accepted} accepted, ${s.rejected} rejected, ${s.duplicate} duplicate, ${s.reviewRequired} review-required.`,
      });
      await loadData();
      await refreshNotifications();
    } finally {
      setRunning(false);
    }
  }

  async function handleHumanReview(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedReceipt) return;
    setReviewBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/receipts/${selectedReceipt.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: reviewDecision,
          justification,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({
          type: "err",
          text: json?.error?.message || "Failed to record review decision.",
        });
        return;
      }
      setMsg({
        type: "ok",
        text: `Reviewer decision recorded on ${selectedReceipt.billableIdentity}: ${reviewDecision}.`,
      });
      setJustification("");
      setSelectedReceipt(null);
      await loadData();
      await refreshNotifications();
    } finally {
      setReviewBusy(false);
    }
  }

  if (loading && !contract) {
    return <div className="p-8 text-sm text-slate-500">Loading verification workspace…</div>;
  }
  if (!contract) {
    return (
      <div className="p-6 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        Contract unavailable.
      </div>
    );
  }

  const summary = verification?.summary;
  const receipts = verification?.receipts ?? [];

  return (
    <div>
      <ContractContextHeader
        contract={contract}
        verifiedValueMinor={summary?.eligibleSettlementMinor ?? 0}
      />

      <div className="space-y-6">
        {/* Actions & Metrics */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {["ALL", "ACCEPTED", "REJECTED", "DUPLICATE", "REVIEW_REQUIRED"].map((v) => (
              <button
                key={v}
                onClick={() => setVerdictFilter(v)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors ${
                  verdictFilter === v
                    ? "bg-[#635BFF] text-white border-[#635BFF]"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
              >
                {v.replace("_", " ")}
              </button>
            ))}

            <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(e) => setIncludeHistory(e.target.checked)}
              />
              Show superseded history
            </label>
          </div>

          <div className="flex items-center gap-2.5">
            {actor?.role !== "ADMIN" && (
              <button
                disabled={running}
                onClick={handleRunVerification}
                className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
              >
                {running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Run Verification
              </button>
            )}
            <Link
              href={`/contracts/${contract.id}/settlement`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#14213D] px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Proceed to Settlement <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {msg && (
          <div
            className={`rounded-lg px-4 py-2.5 text-xs border flex items-center gap-2 ${
              msg.type === "ok"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{msg.text}</span>
          </div>
        )}

        {/* Summary Cards */}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Accepted</div>
              <div className="font-mono-tech text-xl font-semibold text-emerald-600 mt-1">
                {summary.accepted}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Rejected</div>
              <div className="font-mono-tech text-xl font-semibold text-red-600 mt-1">
                {summary.rejected}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Duplicate</div>
              <div className="font-mono-tech text-xl font-semibold text-amber-600 mt-1">
                {summary.duplicate}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Review Required</div>
              <div className="font-mono-tech text-xl font-semibold text-amber-700 mt-1">
                {summary.reviewRequired}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Acceptance Rate</div>
              <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
                {summary.acceptanceRate}%
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] text-slate-500">Eligible Value</div>
              <div className="font-mono-tech text-xl font-semibold text-[#635BFF] mt-1">
                {formatUsdMinor(summary.eligibleSettlementMinor)}
              </div>
            </div>
          </div>
        )}

        {/* Verification Receipts Table */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {receipts.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No verification receipts match this filter yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-medium">Billable Identity</th>
                    <th className="px-4 py-3 font-medium">Verdict</th>
                    <th className="px-4 py-3 font-medium">Reason</th>
                    <th className="px-4 py-3 font-medium">Method</th>
                    <th className="px-4 py-3 font-medium">Value</th>
                    <th className="px-4 py-3 font-medium">Evidence Hash</th>
                    <th className="px-4 py-3 font-medium text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receipts.map((r) => (
                    <tr
                      key={r.id}
                      className={`hover:bg-slate-50/80 ${
                        !r.isCurrent && r.verdict !== "DUPLICATE" ? "opacity-60" : ""
                      }`}
                    >
                      <td className="px-4 py-3 font-mono-tech text-slate-900">
                        {r.billableIdentity}{" "}
                        <span className="text-[10px] text-slate-400">
                          v{r.deliverableVersion}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          status={
                            !r.isCurrent && r.supersededByReceiptId
                              ? "SUPERSEDED"
                              : r.verdict
                          }
                        />
                      </td>
                      <td className="px-4 py-3 max-w-xs truncate text-slate-600">
                        {r.reasonSummary}
                      </td>
                      <td className="px-4 py-3 text-[11px] font-medium text-slate-600">
                        {r.verificationMethod}
                      </td>
                      <td className="px-4 py-3 font-mono-tech font-medium text-slate-900">
                        {formatUsdMinor(r.billableAmountMinor)}
                      </td>
                      <td className="px-4 py-3 font-mono-tech text-[11px] text-slate-400">
                        {shortHash(r.evidenceHash, 10)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => setSelectedReceipt(r)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          {r.verdict === "REVIEW_REQUIRED" &&
                          r.isCurrent &&
                          actor?.role === "REVIEWER"
                            ? "Review"
                            : "Inspect"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <VerificationV2Panel
          contractId={contract.id}
          receipts={receipts}
          onVerified={loadData}
        />
      </div>

      {/* Evidence Detail & Human Review Slide-Over Drawer */}
      {selectedReceipt && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setSelectedReceipt(null)}
          />
          <div className="relative z-10 w-full max-w-lg bg-white h-full overflow-y-auto shadow-2xl border-l border-slate-200 p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#635BFF]">
                  Verification Receipt
                </div>
                <div className="font-mono-tech text-sm font-semibold text-slate-900">
                  {selectedReceipt.id}
                </div>
              </div>
              <button
                onClick={() => setSelectedReceipt(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex items-center justify-between">
              <StatusBadge status={selectedReceipt.verdict} />
              <span className="font-mono-tech text-sm font-semibold text-slate-900">
                Billable: {formatUsdMinor(selectedReceipt.billableAmountMinor)}
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-slate-700">Reason Summary</div>
              <p className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-slate-700">
                {selectedReceipt.reasonSummary}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {selectedReceipt.reasonCodes.map((code) => (
                  <span
                    key={code}
                    className="font-mono-tech text-[11px] bg-slate-100 px-2 py-0.5 rounded border border-slate-200"
                  >
                    {code}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-slate-700">Cryptographic Hashes</div>
              <div className="rounded-lg bg-slate-900 text-slate-100 p-3 font-mono-tech text-[11px] space-y-1.5 break-all">
                <div>
                  <span className="text-slate-400">Receipt Evidence:</span>{" "}
                  {selectedReceipt.evidenceHash}
                </div>
                <div>
                  <span className="text-slate-400">Deliverable Content:</span>{" "}
                  {selectedReceipt.deliverableContentHash}
                </div>
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-slate-700">Submitted Deliverable Payload</div>
              <pre className="rounded-lg bg-slate-50 border border-slate-200 p-3 font-mono-tech text-[11px] overflow-x-auto">
                {JSON.stringify(selectedReceipt.deliverablePayload, null, 2)}
              </pre>
            </div>

            {/* Reviewer Adjudication Form */}
            {selectedReceipt.verdict === "REVIEW_REQUIRED" && selectedReceipt.isCurrent && (
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Human QA Adjudication
                </h3>
                {actor?.role !== "REVIEWER" ? (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                    Only an assigned <strong>Reviewer</strong> can adjudicate uncertain
                    records. Switch to Reviewer role in the header to evaluate.
                  </p>
                ) : (
                  <form onSubmit={handleHumanReview} className="space-y-3">
                    <div className="flex gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={reviewDecision === "ACCEPTED"}
                          onChange={() => setReviewDecision("ACCEPTED")}
                        />
                        Accept (Billable)
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={reviewDecision === "REJECTED"}
                          onChange={() => setReviewDecision("REJECTED")}
                        />
                        Reject ($0.00)
                      </label>
                    </div>
                    <textarea
                      required
                      minLength={5}
                      rows={3}
                      placeholder="Provide evidence-backed reviewer justification (required)…"
                      value={justification}
                      onChange={(e) => setJustification(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
                    />
                    <button
                      type="submit"
                      disabled={reviewBusy}
                      className="w-full rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
                    >
                      {reviewBusy ? "Recording Decision…" : "Submit Reviewer Decision"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
