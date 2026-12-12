"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, FileCheck2, Wallet } from "lucide-react";
import type { AnalyticsSnapshot } from "@/lib/analytics/reporting";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord } from "@/lib/types/domain";
import type { ContractV2Metadata } from "@/lib/types/v2";
import { formatUsdMinor } from "@/lib/utils";

interface VendorContractItem extends ContractRecord {
  v2Metadata: ContractV2Metadata;
  metrics: {
    acceptedCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
    capturedAmountMinor: number;
  };
}

export default function VendorPortalPage() {
  const { actor, setSelectedContractId } = useSession();
  const [contracts, setContracts] = useState<VendorContractItem[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const reload = useCallback(async () => {
    const [cRes, aRes] = await Promise.all([
      fetch("/api/contracts", { cache: "no-store" }),
      fetch("/api/analytics", { cache: "no-store" }),
    ]);
    if (cRes.ok) {
      const cJson = await cRes.json();
      setContracts(cJson.contracts ?? []);
    }
    if (aRes.ok) setAnalytics(await aRes.json());
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const [cRes, aRes] = await Promise.all([
          fetch("/api/contracts", { cache: "no-store" }),
          fetch("/api/analytics", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (cRes.ok) {
          const cJson = await cRes.json();
          setContracts(cJson.contracts ?? []);
        }
        if (aRes.ok) setAnalytics(await aRes.json());
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor]);

  async function acceptTerms(contractId: string) {
    setBusyId(contractId);
    setMsg(null);
    try {
      const res = await fetch(`/api/contracts/${contractId}/negotiate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ACCEPT",
          message: "Vendor reviewed commercial terms and accepted deliverable SLA.",
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to accept contract." });
        return;
      }
      setMsg({ type: "ok", text: `Accepted commercial terms on ${contractId}.` });
      await reload();
    } finally {
      setBusyId(null);
    }
  }

  if (actor && actor.role !== "VENDOR" && actor.role !== "ADMIN") {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 max-w-xl text-sm text-slate-600">
        The Vendor Portal requires the <strong>VENDOR</strong> role. Private buyer ground
        truth labels are strictly isolated from vendor workspaces.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Vendor Portal</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Negotiate assigned contracts, upload deliverables, submit versioned corrections,
            and track earnings.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/vendor/earnings"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Earnings &amp; Invoices
          </Link>
          <Link
            href="/vendor/payouts"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
          >
            <Wallet className="h-3.5 w-3.5" />
            Payouts &amp; Connect
          </Link>
        </div>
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

      {analytics && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Assigned Contracts</div>
            <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
              {analytics.totals.totalContracts}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Verified Work Value</div>
            <div className="font-mono-tech text-xl font-semibold text-[#635BFF] mt-1">
              {formatUsdMinor(analytics.totals.totalVerifiedBillableMinor)}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Net Settled Earnings</div>
            <div className="font-mono-tech text-xl font-semibold text-emerald-700 mt-1">
              {formatUsdMinor(analytics.totals.vendorNetEarningsMinor)}
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100">
          <h2 className="text-sm font-semibold text-slate-900">
            Assigned Contracts &amp; Deliverables ({contracts.length})
          </h2>
        </div>
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading assigned contracts…
          </div>
        ) : contracts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No contracts assigned to your vendor organisation yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {contracts.map((c) => (
              <div
                key={c.id}
                className="p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{c.title}</span>
                    <StatusBadge status={c.status} />
                    <StatusBadge status={c.v2Metadata?.negotiationStatus || "MUTUALLY_ACCEPTED"} />
                  </div>
                  <div className="text-xs text-slate-500 font-mono-tech">
                    {c.orderedQuantity} units @ {formatUsdMinor(c.unitPriceMinor)} ={" "}
                    {formatUsdMinor(c.maximumAmountMinor)} · Accepted:{" "}
                    {c.metrics.acceptedCount} · Settled:{" "}
                    {formatUsdMinor(c.metrics.capturedAmountMinor)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {c.v2Metadata?.negotiationStatus === "PENDING_VENDOR" && (
                    <button
                      disabled={busyId === c.id}
                      onClick={() => acceptTerms(c.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Accept Contract Terms
                    </button>
                  )}
                  <Link
                    href={`/contracts/${c.id}/deliverables`}
                    onClick={() => setSelectedContractId(c.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#635BFF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5]"
                  >
                    <FileCheck2 className="h-3.5 w-3.5" />
                    Submit / Correct Deliverables
                  </Link>
                  <Link
                    href={`/contracts/${c.id}/verification`}
                    onClick={() => setSelectedContractId(c.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Results <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
