"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, Cpu, Gavel, Loader2, Sparkles } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { VerificationReceiptRecord } from "@/lib/types/domain";
import type { BackgroundJobRecord } from "@/lib/types/v2";
import { formatTimestamp } from "@/lib/utils";

export function VerificationV2Panel({
  contractId,
  receipts,
  onVerified,
}: {
  contractId: string;
  receipts: VerificationReceiptRecord[];
  onVerified: () => Promise<void>;
}) {
  const { actor } = useSession();
  const [jobs, setJobs] = useState<BackgroundJobRecord[]>([]);
  const [aiResult, setAiResult] = useState<{
    status: string;
    advisoryVerdict?: string | null;
    notes?: string;
    deliverableId?: string;
  } | null>(null);

  const [disputeReceiptId, setDisputeReceiptId] = useState("");
  const [disputeReason, setDisputeReason] = useState("CONTESTED_GROUND_TRUTH_VERDICT");
  const [disputeDesc, setDisputeDesc] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  useEffect(() => {
    let active = true;
    async function init() {
      const res = await fetch(`/api/contracts/${contractId}/jobs`, {
        cache: "no-store",
      });
      if (res.ok && active) {
        const json = await res.json();
        setJobs(json.jobs ?? []);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [contractId]);

  async function runBatchJob() {
    setBusy("job");
    setFeedback(null);
    try {
      const res = await fetch(`/api/contracts/${contractId}/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error?.message || "Batch job failed." });
        return;
      }
      setJobs((prev) => [json.job, ...prev]);
      setFeedback({ type: "ok", text: `Batch job ${json.job.id} completed (100%).` });
      await onVerified();
    } finally {
      setBusy(null);
    }
  }

  async function runAiAdvisory() {
    setBusy("ai");
    setFeedback(null);
    try {
      const res = await fetch(`/api/contracts/${contractId}/ai-advisory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error?.message || "AI advisory call failed." });
        return;
      }
      setAiResult({
        deliverableId: json.deliverableId,
        ...json.advisory,
      });
    } finally {
      setBusy(null);
    }
  }

  async function openDispute(e: React.FormEvent) {
    e.preventDefault();
    const targetReceiptId = disputeReceiptId || receipts[0]?.id;
    if (!targetReceiptId) {
      setFeedback({ type: "err", text: "Select a verification receipt to dispute." });
      return;
    }
    setBusy("dispute");
    setFeedback(null);
    try {
      const res = await fetch("/api/disputes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contractId,
          verificationReceiptId: targetReceiptId,
          reasonCode: disputeReason,
          description: disputeDesc,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error?.message || "Failed to open dispute." });
        return;
      }
      setDisputeDesc("");
      setFeedback({
        type: "ok",
        text: `Opened dispute ${json.dispute.id}. Manage escalation under Reviewer -> Disputes.`,
      });
    } finally {
      setBusy(null);
    }
  }

  const disputableReceipts = receipts.filter((r) => r.isCurrent);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Batch Worker, AI Advisory &amp; Disputes
          </h2>
          <p className="text-xs text-slate-500">
            AI advisory never authorises financial settlement. Disputes escalate rejected or
            uncertain receipts for formal QA adjudication.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            disabled={busy !== null}
            onClick={runBatchJob}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {busy === "job" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Cpu className="h-3.5 w-3.5 text-[#635BFF]" />
            )}
            Run Tracked Batch Job
          </button>

          {(actor?.role === "BUYER" || actor?.role === "REVIEWER") && (
            <button
              disabled={busy !== null || receipts.length === 0}
              onClick={runAiAdvisory}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              {busy === "ai" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
              )}
              Run OpenAI Advisory
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            feedback.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {aiResult && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">
              AI Advisory Output (Non-Authoritative · Status: {aiResult.status})
            </div>
            <div className="mt-0.5">
              {aiResult.notes || aiResult.advisoryVerdict || "Advisory evaluation completed."}
            </div>
          </div>
        </div>
      )}

      {jobs.length > 0 && (
        <div className="space-y-1.5 text-xs border-t border-slate-100 pt-3">
          <div className="font-semibold text-slate-600">Recent Verification Jobs</div>
          {jobs.slice(0, 3).map((j) => (
            <div
              key={j.id}
              className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5"
            >
              <span className="font-mono-tech text-slate-700">
                {j.id} · {j.jobType} ({j.progressPct}%)
              </span>
              <div className="flex items-center gap-2">
                <StatusBadge status={j.status} />
                <span className="text-[10px] text-slate-400">
                  {formatTimestamp(j.createdAt)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {(actor?.role === "BUYER" || actor?.role === "VENDOR") &&
        disputableReceipts.length > 0 && (
          <form
            onSubmit={openDispute}
            className="border-t border-slate-100 pt-4 space-y-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-semibold text-slate-700">
              <Gavel className="h-3.5 w-3.5 text-[#635BFF]" />
              Raise Dispute on Receipt Verdict
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={disputeReceiptId || disputableReceipts[0]?.id || ""}
                onChange={(e) => setDisputeReceiptId(e.target.value)}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 bg-white font-mono-tech"
              >
                {disputableReceipts.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.billableIdentity} ({r.verdict})
                  </option>
                ))}
              </select>
              <input
                required
                minLength={2}
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value)}
                placeholder="Reason code"
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono-tech"
              />
              <button
                type="submit"
                disabled={busy !== null}
                className="rounded-lg bg-[#0B1120] px-3 py-1.5 font-medium text-white hover:bg-slate-800"
              >
                {busy === "dispute" ? "Submitting…" : "Open Dispute"}
              </button>
            </div>
            <input
              required
              minLength={10}
              value={disputeDesc}
              onChange={(e) => setDisputeDesc(e.target.value)}
              placeholder="Detailed evidence description explaining why verdict should be re-evaluated (min 10 chars)…"
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5"
            />
          </form>
        )}
    </div>
  );
}
