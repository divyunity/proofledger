"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, ClipboardCheck, Loader2 } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord, VerificationReceiptRecord } from "@/lib/types/domain";
import { formatUsdMinor } from "@/lib/utils";

interface QueueItem {
  contract: ContractRecord;
  receipt: VerificationReceiptRecord;
}

export default function ReviewerPortalPage() {
  const { actor, setSelectedContractId, refreshNotifications } = useSession();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [openDisputesCount, setOpenDisputesCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [justifications, setJustifications] = useState<Record<string, string>>({});
  const [busyReceipt, setBusyReceipt] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadQueue = useCallback(async () => {
    const [cRes, dRes] = await Promise.all([
      fetch("/api/contracts", { cache: "no-store" }),
      fetch("/api/disputes", { cache: "no-store" }),
    ]);
    if (dRes.ok) {
      const dJson = await dRes.json();
      const disputes = (dJson.disputes ?? []) as Array<{ status: string }>;
      setOpenDisputesCount(
        disputes.filter((d) => ["OPEN", "UNDER_REVIEW", "BUYER_RESPONDED"].includes(d.status))
          .length
      );
    }
    if (cRes.ok) {
      const cJson = await cRes.json();
      const contracts: ContractRecord[] = cJson.contracts ?? [];
      const items = await Promise.all(
        contracts.map(async (c) => {
          const vRes = await fetch(
            `/api/contracts/${c.id}/verification?verdict=REVIEW_REQUIRED`,
            { cache: "no-store" }
          );
          if (!vRes.ok) return [];
          const vJson = await vRes.json();
          return ((vJson.receipts ?? []) as VerificationReceiptRecord[]).map((receipt) => ({
            contract: c,
            receipt,
          }));
        })
      );
      setQueue(items.flat());
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        await loadQueue();
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, loadQueue]);

  async function decide(receiptId: string, decision: "ACCEPTED" | "REJECTED") {
    const justification = (justifications[receiptId] || "").trim();
    if (justification.length < 5) {
      setMsg({
        type: "err",
        text: "Reviewer justification (at least 5 characters) is mandatory.",
      });
      return;
    }
    setBusyReceipt(receiptId);
    setMsg(null);
    try {
      const res = await fetch(`/api/receipts/${receiptId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, justification }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to record review." });
        return;
      }
      setMsg({ type: "ok", text: `Recorded ${decision} review for ${receiptId}.` });
      await loadQueue();
      await refreshNotifications();
    } finally {
      setBusyReceipt(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Quality Reviewer Queue
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Adjudicate uncertain deliverables with evidence-backed justifications and manage
            escalated disputes.
          </p>
        </div>

        <Link
          href="/reviewer/disputes"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          Disputes &amp; Escalations ({openDisputesCount} open)
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {msg && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-red-50 border-red-200 text-red-900"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ClipboardCheck className="h-4 w-4 text-[#635BFF]" />
          Pending Human QA Records ({queue.length})
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading assigned review queue…
          </div>
        ) : queue.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            <CheckCircle2 className="h-6 w-6 text-emerald-500 mx-auto mb-2" />
            All current records across assigned contracts have been adjudicated.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {queue.map(({ contract, receipt }) => (
              <div key={receipt.id} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      {receipt.billableIdentity} ·{" "}
                      <span className="text-slate-500 font-normal">{contract.title}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {receipt.reasonSummary} · Potential value{" "}
                      {formatUsdMinor(contract.unitPriceMinor)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={receipt.verdict} />
                    <Link
                      href={`/contracts/${contract.id}/verification`}
                      onClick={() => setSelectedContractId(contract.id)}
                      className="text-xs text-[#635BFF] hover:underline"
                    >
                      Open Workspace →
                    </Link>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={justifications[receipt.id] ?? ""}
                    onChange={(e) =>
                      setJustifications((prev) => ({
                        ...prev,
                        [receipt.id]: e.target.value,
                      }))
                    }
                    placeholder="Enter evidence-backed reviewer justification…"
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
                  />
                  <button
                    disabled={actor?.role !== "REVIEWER" || busyReceipt === receipt.id}
                    onClick={() => decide(receipt.id, "ACCEPTED")}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40"
                  >
                    {busyReceipt === receipt.id && (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    )}
                    Accept (Billable)
                  </button>
                  <button
                    disabled={actor?.role !== "REVIEWER" || busyReceipt === receipt.id}
                    onClick={() => decide(receipt.id, "REJECTED")}
                    className="inline-flex items-center justify-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40"
                  >
                    Reject ($0.00)
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
