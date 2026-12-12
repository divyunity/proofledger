"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { ContractContextHeader } from "@/components/contract-context-header";
import { useSession } from "@/components/session-context";
import { SettlementV2Panel } from "@/components/settlement-v2-panel";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord, SettlementRecord } from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

export default function SettlementPage() {
  const params = useParams<{ id: string }>();
  const { actor, refreshNotifications } = useSession();

  const [contract, setContract] = useState<ContractRecord | null>(null);
  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);
  const [summary, setSummary] = useState<{
    acceptedCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [ackUnresolved, setAckUnresolved] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/contracts/${params.id}`, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setContract(json.contract);
        setSettlements(json.settlements ?? []);
        setSummary(json.summary ?? null);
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
        const res = await fetch(`/api/contracts/${params.id}`, { cache: "no-store" });
        if (res.ok && active) {
          const json = await res.json();
          setContract(json.contract);
          setSettlements(json.settlements ?? []);
          setSummary(json.summary ?? null);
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

  async function createSnapshot() {
    setBusy("snapshot");
    setFeedback(null);
    try {
      const res = await fetch(`/api/contracts/${params.id}/settlements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json?.error?.message || "Failed to create settlement snapshot.",
        });
        return;
      }
      setFeedback({
        type: "ok",
        text: `Frozen snapshot ${json.settlement.id} created for ${formatUsdMinor(json.settlement.approvedAmountMinor)}.`,
      });
      await loadData();
    } finally {
      setBusy(null);
    }
  }

  async function approveSnapshot(settlementId: string) {
    setBusy(`approve:${settlementId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settlements/${settlementId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledgeUnresolved: ackUnresolved }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json?.error?.message || "Failed to approve settlement.",
        });
        return;
      }
      setFeedback({
        type: "ok",
        text: `Settlement ${settlementId} approved & frozen. Ready for capture.`,
      });
      await loadData();
      await refreshNotifications();
    } finally {
      setBusy(null);
    }
  }

  async function captureSettlement(settlementId: string) {
    setBusy(`capture:${settlementId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settlements/${settlementId}/capture`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json?.error?.message || "Capture failed.",
        });
        return;
      }
      if (json.cancelledZeroValue) {
        setFeedback({
          type: "ok",
          text: "Zero eligible billable units ($0.00): authorisation cancelled rather than attempting $0 capture.",
        });
      } else {
        setFeedback({
          type: "ok",
          text: `Captured & reconciled ${formatUsdMinor(json.settlement.capturedAmountMinor)}. Verified dataset download is now unlocked.`,
        });
      }
      await loadData();
      await refreshNotifications();
    } finally {
      setBusy(null);
    }
  }

  async function reconcileSettlement(settlementId: string) {
    setBusy(`reconcile:${settlementId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/settlements/${settlementId}/reconcile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({
          type: "err",
          text: json?.error?.message || "Reconciliation failed.",
        });
        return;
      }
      setFeedback({
        type: "ok",
        text: `Gateway reconciliation completed (status: ${json.settlement.status}).`,
      });
      await loadData();
    } finally {
      setBusy(null);
    }
  }

  if (loading && !contract) {
    return <div className="p-8 text-sm text-slate-500">Loading settlement…</div>;
  }
  if (!contract) {
    return (
      <div className="p-6 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        Contract unavailable.
      </div>
    );
  }

  const isBuyer = actor?.role === "BUYER";
  const latestSettlement = settlements[0] ?? null;
  const eligibleMinor = summary?.verifiedValueMinor ?? 0;
  const uncapturedDiffMinor = Math.max(0, contract.authorisedAmountMinor - eligibleMinor);
  const subMinimum = eligibleMinor > 0 && eligibleMinor < 50;

  return (
    <div>
      <ContractContextHeader contract={contract} verifiedValueMinor={eligibleMinor} />

      <div className="space-y-6">
        {/* Financial Summary Panel */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-xs text-slate-500">Authorised Ceiling</div>
            <div className="font-mono-tech text-2xl font-semibold text-slate-900 mt-1">
              {formatUsdMinor(contract.authorisedAmountMinor)}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-xs text-slate-500">Eligible Verified Settlement</div>
            <div className="font-mono-tech text-2xl font-semibold text-[#635BFF] mt-1">
              {formatUsdMinor(eligibleMinor)}
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              {summary?.acceptedCount ?? 0} accepted units
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-xs text-slate-500">Uncaptured / Unbilled</div>
            <div className="font-mono-tech text-2xl font-semibold text-emerald-700 mt-1">
              {formatUsdMinor(uncapturedDiffMinor)}
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Saved from rejected/duplicate/review
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-xs text-slate-500">Excluded Unresolved</div>
            <div className="font-mono-tech text-2xl font-semibold text-amber-600 mt-1">
              {summary?.reviewRequiredCount ?? 0}
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              REVIEW_REQUIRED ($0.00 current)
            </div>
          </div>
        </div>

        {subMinimum && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>Conservative USD Minimum Policy ($0.50):</strong> Current verified
              billable amount ({formatUsdMinor(eligibleMinor)}) is below 50 minor units.
              Capture is blocked until additional deliverables/reviews push the total to
              at least $0.50, or cancel the contract instead.
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={`rounded-lg px-4 py-3 text-xs border flex items-center gap-2 ${
              feedback.type === "ok"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Active Settlement Controls */}
        {contract.settlementMode === "METERED_BILLING" ? (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-5 text-xs text-slate-700 flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Metered Usage Billing Contract
              </div>
              <p className="mt-1 text-slate-500">
                This contract is configured for Stripe Billing Meters &amp; subscription cycle
                invoicing below. Manual capture snapshots are disabled to preserve settlement-mode
                exclusivity.
              </p>
            </div>
            <StatusBadge status={contract.status} />
          </div>
        ) : (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Settlement Snapshot &amp; Partial Capture
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Approved receipt snapshots are cryptographically frozen before calling
                Stripe partial capture with stable idempotency keys.
              </p>
            </div>
            {latestSettlement && <StatusBadge status={latestSettlement.status} />}
          </div>

          {!latestSettlement || latestSettlement.status === "CANCELLED" ? (
            <div className="space-y-3">
              {isBuyer ? (
                <button
                  disabled={busy !== null}
                  onClick={createSnapshot}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
                >
                  {busy === "snapshot" && <Loader2 className="h-4 w-4 animate-spin" />}
                  Create Frozen Settlement Snapshot ({formatUsdMinor(eligibleMinor)})
                </button>
              ) : (
                <p className="text-xs text-slate-500">
                  Switch to <strong>Buyer</strong> role to create and approve the
                  settlement snapshot.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-slate-500">Snapshot ID</div>
                  <div className="font-mono-tech font-medium text-slate-900">
                    {latestSettlement.id}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Approved Amount</div>
                  <div className="font-mono-tech font-semibold text-[#635BFF]">
                    {formatUsdMinor(latestSettlement.approvedAmountMinor)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Captured &amp; Reconciled</div>
                  <div className="font-mono-tech font-semibold text-emerald-700">
                    {formatUsdMinor(latestSettlement.capturedAmountMinor)}
                  </div>
                </div>
                <div className="sm:col-span-3 pt-2 border-t border-slate-200">
                  <div className="text-slate-500">Frozen Receipt Snapshot Hash</div>
                  <div className="font-mono-tech text-[11px] text-slate-700 break-all">
                    {latestSettlement.receiptSnapshotHash}
                  </div>
                </div>
              </div>

              {isBuyer && latestSettlement.status === "SNAPSHOT_CREATED" && (
                <div className="space-y-3">
                  {latestSettlement.excludedUnresolvedCount > 0 && (
                    <label className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
                      <input
                        type="checkbox"
                        checked={ackUnresolved}
                        onChange={(e) => setAckUnresolved(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        I acknowledge that{" "}
                        <strong>
                          {latestSettlement.excludedUnresolvedCount} REVIEW_REQUIRED
                        </strong>{" "}
                        record(s) remain unresolved and contribute $0.00 to this frozen
                        settlement snapshot.
                      </span>
                    </label>
                  )}

                  <button
                    disabled={busy !== null}
                    onClick={() => approveSnapshot(latestSettlement.id)}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
                  >
                    {busy === `approve:${latestSettlement.id}` && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}
                    Approve Settlement Snapshot
                  </button>
                </div>
              )}

              {isBuyer &&
                (latestSettlement.status === "APPROVED" ||
                  latestSettlement.status === "PAYMENT_FAILED") && (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      disabled={busy !== null}
                      onClick={() => captureSettlement(latestSettlement.id)}
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {busy === `capture:${latestSettlement.id}` && (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      )}
                      {latestSettlement.approvedAmountMinor === 0
                        ? "Cancel Authorisation ($0.00 Eligible)"
                        : `Capture ${formatUsdMinor(latestSettlement.approvedAmountMinor)}`}
                    </button>
                  </div>
                )}

              {(latestSettlement.status === "CAPTURE_PENDING" ||
                latestSettlement.status === "RECONCILIATION_REQUIRED") &&
                (isBuyer || actor?.role === "ADMIN") && (
                  <button
                    disabled={busy !== null}
                    onClick={() => reconcileSettlement(latestSettlement.id)}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reconcile from Payment Gateway
                  </button>
                )}

              {latestSettlement.status === "SETTLED" && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-emerald-900">
                    <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                    <span>
                      Reconciled at {formatTimestamp(latestSettlement.reconciledAt)}.{" "}
                      Verified dataset download is unlocked.
                    </span>
                  </div>
                  <Link
                    href={`/contracts/${contract.id}/deliverables`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800"
                  >
                    Download Verified Dataset <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
        )}

        {/* All Settlements History */}
        {settlements.length > 0 && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h3 className="text-sm font-semibold text-slate-900">
                Settlement Ledger History
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Settlement ID</th>
                    <th className="px-4 py-2.5 font-medium">Gateway</th>
                    <th className="px-4 py-2.5 font-medium">Approved</th>
                    <th className="px-4 py-2.5 font-medium">Captured</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Snapshot Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {settlements.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2.5 font-mono-tech">{s.id}</td>
                      <td className="px-4 py-2.5 font-mono-tech">{s.paymentGateway}</td>
                      <td className="px-4 py-2.5 font-mono-tech">
                        {formatUsdMinor(s.approvedAmountMinor)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech text-emerald-700">
                        {formatUsdMinor(s.capturedAmountMinor)}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={s.status} />
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech text-[11px] text-slate-500">
                        {shortHash(s.receiptSnapshotHash, 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <SettlementV2Panel
          contract={contract}
          settlements={settlements}
          onChanged={loadData}
        />
      </div>
    </div>
  );
}
