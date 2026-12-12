"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, AlertTriangle, RefreshCw, ShieldAlert } from "lucide-react";
import { AdminOperationsPanel } from "@/components/admin-operations-panel";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type {
  AuditEventRecord,
  ContractRecord,
  SettlementRecord,
  StripeEventRecord,
} from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

interface AdminOverviewResponse {
  readOnly: boolean;
  paymentMode: string;
  environmentBanner: string;
  metrics: {
    totalContracts: number;
    activeContracts: number;
    totalAuthorisedMinor: number;
    totalVerifiedBillableMinor: number;
    totalCapturedMinor: number;
    failedPaymentsCount: number;
    pendingReviewsCount: number;
    reconciliationExceptionsCount: number;
  };
  contracts: ContractRecord[];
  settlements: SettlementRecord[];
  failedPayments: SettlementRecord[];
  reconciliationExceptions: SettlementRecord[];
  stripeEvents: StripeEventRecord[];
  recentAuditEvents: AuditEventRecord[];
}

export default function AdminMonitorPage() {
  const { actor } = useSession();
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function loadOverview() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/overview", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Failed to load admin overview.");
        setData(null);
        return;
      }
      setData(json);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const res = await fetch("/api/admin/overview", { cache: "no-store" });
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok) {
          setErrorMsg(json?.error?.message || "Failed to load admin overview.");
          setData(null);
          return;
        }
        setData(json);
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor]);

  if (actor && actor.role !== "ADMIN") {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 max-w-xl space-y-2">
        <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <ShieldAlert className="h-5 w-5 text-amber-600" />
          Admin Monitor Access Restricted
        </div>
        <p className="text-sm text-slate-600">
          The Read-Only Operational Monitor requires the <strong>ADMIN</strong> role.
          Switch to Admin in the header if inspecting operational metrics, exceptions, and
          webhook logs. Admin access does not grant payment capture authority.
        </p>
      </div>
    );
  }

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading admin monitor…</div>;
  }

  if (errorMsg || !data) {
    return (
      <div className="p-6 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        {errorMsg || "Admin monitor unavailable."}
      </div>
    );
  }

  const m = data.metrics;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold text-slate-900">
              Admin Operations &amp; Risk Console
            </h1>
            <span className="rounded-full bg-slate-900 text-white px-2.5 py-0.5 text-[11px] font-medium">
              GOVERNED
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            Monitors contract totals, Stripe webhook processing, reconciliation
            exceptions, and audit events without altering financial state.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <Link
            href="/stripe"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#5249f5]"
          >
            Stripe Integration Centre
          </Link>
          <Link
            href="/settlement-plans"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Settlement Plans
          </Link>
          <button
            onClick={loadOverview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs text-slate-500">Total / Active Contracts</div>
          <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
            {m.totalContracts} / {m.activeContracts}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs text-slate-500">Authorised / Verified / Captured</div>
          <div className="font-mono-tech text-sm font-semibold text-slate-900 mt-2">
            {formatUsdMinor(m.totalAuthorisedMinor)} ·{" "}
            <span className="text-[#635BFF]">
              {formatUsdMinor(m.totalVerifiedBillableMinor)}
            </span>{" "}
            ·{" "}
            <span className="text-emerald-700">
              {formatUsdMinor(m.totalCapturedMinor)}
            </span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs text-slate-500">Pending QA Reviews</div>
          <div className="font-mono-tech text-xl font-semibold text-amber-600 mt-1">
            {m.pendingReviewsCount}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <div className="text-xs text-slate-500">Payment &amp; Recon Exceptions</div>
          <div className="font-mono-tech text-xl font-semibold text-red-600 mt-1">
            {m.failedPaymentsCount + m.reconciliationExceptionsCount}
          </div>
        </div>
      </div>

      {/* Operational Exceptions */}
      {(data.failedPayments.length > 0 || data.reconciliationExceptions.length > 0) && (
        <div className="bg-amber-50 rounded-xl border border-amber-200 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            Financial &amp; Reconciliation Exceptions
          </div>
          <div className="space-y-2 text-xs">
            {[...data.reconciliationExceptions, ...data.failedPayments].map((s) => (
              <div
                key={s.id}
                className="bg-white rounded-lg border border-amber-200 p-3 flex items-center justify-between gap-4"
              >
                <div>
                  <span className="font-mono-tech font-semibold">{s.id}</span> · Contract{" "}
                  <Link
                    href={`/contracts/${s.contractId}/settlement`}
                    className="font-mono-tech text-[#635BFF] hover:underline"
                  >
                    {s.contractId}
                  </Link>{" "}
                  · Approved {formatUsdMinor(s.approvedAmountMinor)} / Captured{" "}
                  {formatUsdMinor(s.capturedAmountMinor)}
                </div>
                <StatusBadge status={s.status} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Webhook Log & Recent Audit Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">
              Stripe Webhook Events ({data.stripeEvents.length})
            </h2>
          </div>
          {data.stripeEvents.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              No webhook events received yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
              {data.stripeEvents.map((ev) => (
                <div key={ev.stripeEventId} className="p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-tech font-medium text-slate-900">
                      {ev.eventType}
                    </span>
                    <StatusBadge status={ev.processingStatus} />
                  </div>
                  <div className="font-mono-tech text-[11px] text-slate-500">
                    {ev.stripeEventId} · PI: {ev.paymentIntentId ?? "—"}
                  </div>
                  {ev.errorMessage && (
                    <div className="text-[11px] text-red-600">{ev.errorMessage}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#635BFF]" />
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Audit Activity ({data.recentAuditEvents.length})
            </h2>
          </div>
          {data.recentAuditEvents.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 text-center">
              No audit events recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
              {data.recentAuditEvents.map((ev) => (
                <div key={ev.id} className="p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      #{ev.sequenceNo} {ev.eventType}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatTimestamp(ev.createdAt)}
                    </span>
                  </div>
                  <div className="font-mono-tech text-[11px] text-slate-500">
                    {shortHash(ev.contractId, 8)} · {ev.actorRole} · hash{" "}
                    {shortHash(ev.eventHash, 8)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <AdminOperationsPanel />
    </div>
  );
}
