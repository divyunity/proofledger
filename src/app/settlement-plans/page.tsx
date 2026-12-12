"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Globe2,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type {
  FinancialOperationJobRecord,
  RiskAssessmentRecord,
  SettlementPlanAllocationRecord,
  SettlementPlanRecord,
} from "@/lib/types/stripe-first";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

interface PlanSummaryEntry {
  plan: SettlementPlanRecord;
  allocations: SettlementPlanAllocationRecord[];
}

interface PlanDetailResponse {
  plan: SettlementPlanRecord;
  allocations: SettlementPlanAllocationRecord[];
  latestRiskAssessment: RiskAssessmentRecord | null;
  operationJobs: FinancialOperationJobRecord[];
}

export default function SettlementPlansPage() {
  const { actor, paymentMode } = useSession();
  const [plans, setPlans] = useState<PlanSummaryEntry[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PlanDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [reversalAllocId, setReversalAllocId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState("");

  async function loadPlans(keepPlanId?: string | null) {
    const res = await fetch("/api/stripe/plans", { cache: "no-store" });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      setErrorMsg(json?.error?.message || "Failed to load settlement plans.");
      return;
    }
    const json = (await res.json()) as { plans: PlanSummaryEntry[] };
    setPlans(json.plans);
    const nextId = keepPlanId || selectedPlanId || json.plans[0]?.plan.id || null;
    if (nextId) {
      setSelectedPlanId(nextId);
      await loadPlanDetail(nextId);
    } else {
      setDetail(null);
    }
  }

  async function loadPlanDetail(planId: string) {
    const res = await fetch(`/api/stripe/plans/${planId}`, { cache: "no-store" });
    if (res.ok) {
      setDetail((await res.json()) as PlanDetailResponse);
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const res = await fetch("/api/stripe/plans", { cache: "no-store" });
        if (res.ok && active) {
          const json = (await res.json()) as { plans: PlanSummaryEntry[] };
          setPlans(json.plans);
          const first = json.plans[0]?.plan.id ?? null;
          if (first) {
            setSelectedPlanId(first);
            const dRes = await fetch(`/api/stripe/plans/${first}`, { cache: "no-store" });
            if (dRes.ok && active) {
              setDetail((await dRes.json()) as PlanDetailResponse);
            }
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor]);

  async function provisionBenchmark(preset: "USD_10K_BENCHMARK" | "USD_10_SANDBOX") {
    setBusyAction(preset);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/stripe/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PROVISION_BENCHMARK", preset }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Failed to provision multi-vendor benchmark.");
        return;
      }
      setNoticeMsg(
        `Provisioned real multi-vendor settlement plan (${json.plan.title}) across US, UK, and Canada contracts.`
      );
      await loadPlans(json.plan.id);
    } finally {
      setBusyAction(null);
    }
  }

  async function runPlanAction(
    action: "AUTHORIZE" | "APPROVE" | "OVERRIDE_RISK",
    extra?: Record<string, unknown>
  ) {
    if (!detail) return;
    setBusyAction(action);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/stripe/plans/${detail.plan.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || `Action ${action} failed.`);
        return;
      }
      setNoticeMsg(`Plan ${action.toLowerCase()} completed successfully.`);
      setOverrideReason("");
      await loadPlans(detail.plan.id);
    } finally {
      setBusyAction(null);
    }
  }

  async function executePlan(retryOnlyFailed = false) {
    if (!detail) return;
    setBusyAction(retryOnlyFailed ? "RETRY" : "EXECUTE");
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(`/api/stripe/plans/${detail.plan.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retryOnlyFailed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Settlement plan execution failed.");
        return;
      }
      setDetail(json as PlanDetailResponse);
      setNoticeMsg(
        `Execution finished in state ${(json as PlanDetailResponse).plan.status}.`
      );
      await loadPlans(detail.plan.id);
    } finally {
      setBusyAction(null);
    }
  }

  async function refreshRisk() {
    if (!detail) return;
    setBusyAction("RISK");
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/stripe/plans/${detail.plan.id}/risk`, {
        method: "POST",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Risk evaluation failed.");
        return;
      }
      await loadPlanDetail(detail.plan.id);
    } finally {
      setBusyAction(null);
    }
  }

  async function submitReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversalAllocId) return;
    setBusyAction("REVERSAL");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/stripe/reversals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          allocationId: reversalAllocId,
          reason: reversalReason,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Transfer reversal failed.");
        return;
      }
      setNoticeMsg(
        `Reversal status: ${json.reversal.status}${json.reversal.errorMessage ? ` (${json.reversal.errorMessage})` : ""}`
      );
      setReversalAllocId(null);
      setReversalReason("");
      if (detail) await loadPlanDetail(detail.plan.id);
    } finally {
      setBusyAction(null);
    }
  }

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-500">
        Loading programmable multi-vendor settlement engine…
      </div>
    );
  }

  const canBuy = actor?.role === "BUYER" || actor?.role === "ADMIN";
  const plan = detail?.plan ?? null;
  const risk = detail?.latestRiskAssessment ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#635BFF]">
            <Layers className="h-3.5 w-3.5" />
            Programmable Settlement Engine
          </div>
          <h1 className="text-2xl font-semibold text-slate-900 mt-1">
            Verified Multi-Vendor Settlement Plans
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Allocate one authorised buyer PaymentIntent dynamically across verified vendor
            deliverables with Dual-Layer Risk screening and durable Separate Charges &amp; Transfers.
          </p>
        </div>

        {canBuy && (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void provisionBenchmark("USD_10K_BENCHMARK")}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5249f5] disabled:opacity-50"
            >
              {busyAction === "USD_10K_BENCHMARK" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Provision $10,000 → $8,000 3-Vendor Plan
            </button>
            <button
              type="button"
              onClick={() => void provisionBenchmark("USD_10_SANDBOX")}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {busyAction === "USD_10_SANDBOX" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe2 className="h-3.5 w-3.5 text-[#635BFF]" />
              )}
              Provision $10.00 Sandbox Tranche
            </button>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{noticeMsg}</span>
        </div>
      )}

      {plans.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-3">
          <Layers className="h-10 w-10 text-slate-300 mx-auto" />
          <div className="text-base font-semibold text-slate-900">
            No multi-vendor settlement plans created yet
          </div>
          <p className="text-sm text-slate-500 max-w-lg mx-auto">
            {canBuy
              ? "Provision the 3-Vendor US / UK / Canada benchmark above or build a settlement plan from verified contracts."
              : "Multi-vendor settlement plans assigned to your organisation will appear here."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Left selector list */}
          <div className="xl:col-span-4 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Persisted Plans ({plans.length})
            </div>
            {plans.map((entry) => {
              const active = entry.plan.id === selectedPlanId;
              return (
                <button
                  key={entry.plan.id}
                  type="button"
                  onClick={() => {
                    setSelectedPlanId(entry.plan.id);
                    void loadPlanDetail(entry.plan.id);
                  }}
                  className={`w-full text-left rounded-xl border p-4 transition-colors ${
                    active
                      ? "border-[#635BFF] bg-indigo-50/40 shadow-sm"
                      : "border-slate-200 bg-white hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-sm font-semibold text-slate-900 line-clamp-2">
                      {entry.plan.title}
                    </div>
                    <StatusBadge status={entry.plan.status} />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
                    <span>{entry.allocations.length} vendor(s)</span>
                    <span className="font-mono-tech text-slate-900 font-semibold">
                      {formatUsdMinor(entry.plan.verifiedCaptureMinor)} /{" "}
                      {formatUsdMinor(entry.plan.authorisedAmountMinor)}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] font-mono-tech text-slate-400 truncate">
                    {entry.plan.transferGroup} · {entry.plan.paymentGateway}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right active plan workspace */}
          <div className="xl:col-span-8 space-y-6">
            {plan && detail && (
              <>
                {/* Summary KPI Strip */}
                <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={plan.status} />
                        <span className="text-xs font-mono-tech bg-slate-100 text-slate-700 px-2 py-0.5 rounded">
                          {plan.paymentGateway}
                        </span>
                        {plan.stripePaymentIntentId && (
                          <span className="text-xs font-mono-tech text-slate-500">
                            PI: {plan.stripePaymentIntentId}
                          </span>
                        )}
                      </div>
                      <h2 className="text-lg font-semibold text-slate-900 mt-1.5">
                        {plan.title}
                      </h2>
                      <div className="text-xs text-slate-500 font-mono-tech mt-0.5">
                        Snapshot Hash: {shortHash(plan.snapshotHash || "")} · Transfer Group:{" "}
                        {plan.transferGroup}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-lg border border-slate-200 p-3.5 bg-slate-50/70">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500">
                        Authorised Pool
                      </div>
                      <div className="text-xl font-bold font-mono-tech text-slate-900 mt-1">
                        {formatUsdMinor(plan.authorisedAmountMinor)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-emerald-200 p-3.5 bg-emerald-50/60">
                      <div className="text-[11px] uppercase tracking-wider text-emerald-700">
                        Verified Capture
                      </div>
                      <div className="text-xl font-bold font-mono-tech text-emerald-800 mt-1">
                        {formatUsdMinor(plan.verifiedCaptureMinor)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-amber-200 p-3.5 bg-amber-50/60">
                      <div className="text-[11px] uppercase tracking-wider text-amber-800">
                        Uncaptured Hold
                      </div>
                      <div className="text-xl font-bold font-mono-tech text-amber-900 mt-1">
                        {formatUsdMinor(plan.uncapturedAuthorisationMinor)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-3.5 bg-slate-50/70">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500">
                        Provider Fee (Actual)
                      </div>
                      <div className="text-xl font-bold font-mono-tech text-slate-900 mt-1">
                        {plan.providerFeeMinor > 0
                          ? formatUsdMinor(plan.providerFeeMinor)
                          : "Pending sync"}
                      </div>
                    </div>
                  </div>

                  {/* Lifecycle Action Strip */}
                  {canBuy && (
                    <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100">
                      {!plan.stripePaymentIntentId && (
                        <button
                          type="button"
                          onClick={() =>
                            void runPlanAction("AUTHORIZE", {
                              confirmTestCard: paymentMode === "STRIPE_TEST_SANDBOX",
                            })
                          }
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {busyAction === "AUTHORIZE" && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          )}
                          1. Authorise PaymentIntent
                        </button>
                      )}

                      {!plan.approvedAt && plan.status !== "RISK_HOLD" && (
                        <button
                          type="button"
                          onClick={() => void runPlanAction("APPROVE")}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {busyAction === "APPROVE" && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          )}
                          2. Approve &amp; Freeze Snapshot
                        </button>
                      )}

                      {(plan.status === "APPROVED" || plan.status === "CAPTURED_DISTRIBUTING") && (
                        <button
                          type="button"
                          onClick={() => void executePlan(false)}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5249f5] disabled:opacity-50"
                        >
                          {busyAction === "EXECUTE" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          3. Capture &amp; Distribute Vendor Transfers
                        </button>
                      )}

                      {plan.status === "PARTIALLY_DISTRIBUTED" && (
                        <button
                          type="button"
                          onClick={() => void executePlan(true)}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          {busyAction === "RETRY" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          Retry Failed / Blocked Transfers Only
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Vendor Allocation Waterfall */}
                <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Multi-Vendor Separate Charges &amp; Transfers Breakdown
                      </h3>
                      <p className="text-xs text-slate-500">
                        Each transfer is strictly bounded by verified receipts and Connect readiness.
                      </p>
                    </div>
                    <span className="text-xs font-mono-tech text-slate-500">
                      Net Distributable: {formatUsdMinor(plan.netDistributableMinor)}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                        <tr>
                          <th className="px-4 py-3 text-left">Vendor / Region</th>
                          <th className="px-4 py-3 text-right">Invoiced</th>
                          <th className="px-4 py-3 text-right">Verified Payout</th>
                          <th className="px-4 py-3 text-right">Eligible %</th>
                          <th className="px-4 py-3 text-left">Transfer Status</th>
                          <th className="px-4 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {detail.allocations.map((alloc) => (
                          <tr key={alloc.id}>
                            <td className="px-4 py-3.5">
                              <div className="font-medium text-slate-900">{alloc.vendorName}</div>
                              <div className="text-xs text-slate-500 font-mono-tech">
                                {alloc.vendorCountry} · Contract {alloc.contractId.slice(0, 12)} ·{" "}
                                {alloc.evidenceReceiptIds.length} receipts
                              </div>
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono-tech text-slate-600">
                              {formatUsdMinor(alloc.invoicedMinor)}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono-tech font-semibold text-slate-900">
                              {formatUsdMinor(alloc.netTransferMinor)}
                              {alloc.reversedMinor > 0 && (
                                <div className="text-[11px] text-amber-700">
                                  Reversed: {formatUsdMinor(alloc.reversedMinor)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3.5 text-right font-mono-tech text-slate-700">
                              {(alloc.eligibilityPctBps / 100).toFixed(1)}%
                            </td>
                            <td className="px-4 py-3.5">
                              <StatusBadge status={alloc.transferStatus} />
                              {alloc.stripeTransferId && (
                                <div className="text-[11px] font-mono-tech text-slate-500 mt-1">
                                  {alloc.stripeTransferId}
                                </div>
                              )}
                              {alloc.errorMessage && (
                                <div className="text-[11px] text-amber-700 mt-1 max-w-xs">
                                  {alloc.errorMessage}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3.5 text-right">
                              {canBuy &&
                                (alloc.transferStatus === "SUCCEEDED" ||
                                  alloc.transferStatus === "PARTIALLY_REVERSED") && (
                                  <button
                                    type="button"
                                    onClick={() => setReversalAllocId(alloc.id)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Reverse
                                  </button>
                                )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Inline Reversal Form */}
                {reversalAllocId && (
                  <form
                    onSubmit={submitReversal}
                    className="bg-amber-50 border border-amber-200 rounded-xl p-5 space-y-3"
                  >
                    <div className="text-sm font-semibold text-amber-950">
                      Create Vendor Transfer Reversal ({reversalAllocId})
                    </div>
                    <div className="flex flex-col sm:flex-row gap-3">
                      <input
                        type="text"
                        required
                        minLength={5}
                        value={reversalReason}
                        onChange={(e) => setReversalReason(e.target.value)}
                        placeholder="Reversal justification (min 5 chars)..."
                        className="flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={busyAction !== null}
                        className="rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                      >
                        Confirm Reversal
                      </button>
                      <button
                        type="button"
                        onClick={() => setReversalAllocId(null)}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium text-amber-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {/* Dual-Layer Fraud & Risk Engine Panel */}
                <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      {risk?.combinedDecision === "ALLOW" || risk?.combinedDecision === "ADJUST_AMOUNT" ? (
                        <ShieldCheck className="h-5 w-5 text-emerald-600" />
                      ) : (
                        <ShieldAlert className="h-5 w-5 text-amber-600" />
                      )}
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">
                          Dual-Layer Fraud &amp; Risk Decision Engine
                        </h3>
                        <p className="text-xs text-slate-500">
                          Combines real Stripe Radar charge outcomes with ProofLedger deliverable
                          &amp; invoice-audit intelligence.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {risk && <StatusBadge status={risk.combinedDecision} />}
                      <button
                        type="button"
                        onClick={() => void refreshRisk()}
                        disabled={busyAction !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Re-evaluate
                      </button>
                    </div>
                  </div>

                  {risk && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="rounded-lg border border-slate-200 p-4 space-y-1.5 text-xs">
                        <div className="font-semibold text-slate-900 uppercase tracking-wider text-[11px]">
                          Layer 1 · Stripe Radar Payment Signal
                        </div>
                        <div>
                          Available: <strong>{risk.stripeRadar.available ? "Yes" : "Pending / Not Assessed"}</strong>
                        </div>
                        <div>
                          Risk Level: <strong className="font-mono-tech">{risk.stripeRadar.riskLevel ?? "not_assessed"}</strong>{" "}
                          {risk.stripeRadar.riskScore !== null && `(Score: ${risk.stripeRadar.riskScore})`}
                        </div>
                        <div>
                          Network Status: <strong className="font-mono-tech">{risk.stripeRadar.networkStatus ?? "n/a"}</strong>
                        </div>
                        <div>
                          Review State: <strong className="font-mono-tech">{risk.stripeRadar.reviewState}</strong>
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 p-4 space-y-1.5 text-xs">
                        <div className="font-semibold text-slate-900 uppercase tracking-wider text-[11px]">
                          Layer 2 · ProofLedger Work &amp; Audit Signal
                        </div>
                        <div>
                          Rejected / Duplicate Receipts:{" "}
                          <strong className="font-mono-tech">
                            {risk.proofLedgerSignals.rejectedReceiptsCount} /{" "}
                            {risk.proofLedgerSignals.duplicateReceiptsCount}
                          </strong>
                        </div>
                        <div>
                          Pending Human Reviews:{" "}
                          <strong className="font-mono-tech">
                            {risk.proofLedgerSignals.unresolvedReviewCount}
                          </strong>
                        </div>
                        <div>
                          Open Audit Exposure:{" "}
                          <strong className="font-mono-tech">
                            {formatUsdMinor(risk.proofLedgerSignals.openAuditExposureMinor)}
                          </strong>
                        </div>
                        <div>
                          Cross-Vendor / Prior-Paid Flags:{" "}
                          <strong className="font-mono-tech">
                            {risk.proofLedgerSignals.crossVendorOverlapCount} /{" "}
                            {risk.proofLedgerSignals.previouslyPaidFlagsCount}
                          </strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {risk && risk.decisionReasons.length > 0 && (
                    <ul className="text-xs text-slate-600 space-y-1 list-disc pl-5">
                      {risk.decisionReasons.map((r, idx) => (
                        <li key={idx}>{r}</li>
                      ))}
                    </ul>
                  )}

                  {canBuy && risk?.combinedDecision === "HOLD_FOR_REVIEW" && (
                    <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="Explicit justification (>= 10 chars) to clear HOLD_FOR_REVIEW..."
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void runPlanAction("OVERRIDE_RISK", { reason: overrideReason })
                        }
                        disabled={overrideReason.trim().length < 10 || busyAction !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        Override Risk Hold <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Durable Financial Operation Jobs */}
                {detail.operationJobs.length > 0 && (
                  <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Financial Operation Orchestrator Jobs
                    </h3>
                    <div className="space-y-2">
                      {detail.operationJobs.map((job) => (
                        <div
                          key={job.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <span className="font-mono-tech font-semibold text-slate-900">
                              {job.operationType}
                            </span>{" "}
                            <span className="text-slate-500">· {job.idempotencyKey}</span>
                            {job.lastError && (
                              <div className="text-amber-700 mt-0.5">{job.lastError}</div>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <StatusBadge status={job.state} />
                            <span className="text-slate-400">{formatTimestamp(job.updatedAt)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
