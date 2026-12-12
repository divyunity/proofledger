"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { BarChart3, Download, Filter } from "lucide-react";
import type { AnalyticsSnapshot } from "@/lib/analytics/reporting";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { RefundOrAdjustmentRecord } from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

export default function BuyerReportsPage() {
  const { actor } = useSession();
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [refunds, setRefunds] = useState<RefundOrAdjustmentRecord[]>([]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loading, setLoading] = useState(true);

  async function refreshWithFilter() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set("from", fromDate);
      if (toDate) qs.set("to", toDate);
      const [aRes, rRes] = await Promise.all([
        fetch(`/api/analytics?${qs.toString()}`, { cache: "no-store" }),
        fetch("/api/refunds", { cache: "no-store" }),
      ]);
      if (aRes.ok) setAnalytics(await aRes.json());
      if (rRes.ok) {
        const rJson = await rRes.json();
        setRefunds(rJson.refundsAndAdjustments ?? []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const [aRes, rRes] = await Promise.all([
          fetch("/api/analytics", { cache: "no-store" }),
          fetch("/api/refunds", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (aRes.ok) setAnalytics(await aRes.json());
        if (rRes.ok) {
          const rJson = await rRes.json();
          setRefunds(rJson.refundsAndAdjustments ?? []);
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

  const csvUrl = `/api/analytics?format=csv${fromDate ? `&from=${encodeURIComponent(fromDate)}` : ""}${toDate ? `&to=${encodeURIComponent(toDate)}` : ""}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Financial &amp; Quality Analytics
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Real database-derived contract performance, acceptance yields, settlements,
            and post-settlement refunds.
          </p>
        </div>

        <a
          href={csvUrl}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          <Download className="h-3.5 w-3.5" />
          Download CSV Report
        </a>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-end gap-3 text-xs">
        <div>
          <label className="block text-slate-500 mb-1">From ISO Date</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5"
          />
        </div>
        <div>
          <label className="block text-slate-500 mb-1">To ISO Date</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5"
          />
        </div>
        <button
          onClick={refreshWithFilter}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
        >
          <Filter className="h-3.5 w-3.5" />
          Apply Filter
        </button>
      </div>

      {loading || !analytics ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Computing live analytics…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Acceptance Rate</div>
              <div className="font-mono-tech text-xl font-semibold text-emerald-700 mt-1">
                {analytics.qualityRates.acceptanceRatePct}%
              </div>
              <div className="text-[11px] text-slate-500">
                {analytics.qualityRates.acceptedCount} /{" "}
                {analytics.qualityRates.totalEvaluatedRecords} evaluated
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Rejection &amp; Dup Rate</div>
              <div className="font-mono-tech text-xl font-semibold text-red-600 mt-1">
                {analytics.qualityRates.rejectionRatePct}% /{" "}
                {analytics.qualityRates.duplicateRatePct}%
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Outstanding Value</div>
              <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
                {formatUsdMinor(analytics.totals.outstandingBalanceMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Refunds / Adjustments</div>
              <div className="font-mono-tech text-xl font-semibold text-amber-700 mt-1">
                {formatUsdMinor(analytics.totals.totalRefundedMinor)}
              </div>
              <div className="text-[11px] text-slate-500">
                Adjustments: {formatUsdMinor(analytics.totals.totalAdjustmentsMinor)}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2 text-sm font-semibold text-slate-900">
              <BarChart3 className="h-4 w-4 text-[#635BFF]" />
              Per-Contract Financial &amp; QA Performance
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Contract</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Max</th>
                    <th className="px-4 py-2.5">Verified</th>
                    <th className="px-4 py-2.5">Settled</th>
                    <th className="px-4 py-2.5">Refunded</th>
                    <th className="px-4 py-2.5">Accept %</th>
                    <th className="px-4 py-2.5">Disputes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analytics.contractPerformance.map((row) => (
                    <tr key={row.contractId}>
                      <td className="px-4 py-2.5 font-medium">
                        <Link
                          href={`/contracts/${row.contractId}`}
                          className="text-[#635BFF] hover:underline"
                        >
                          {row.title}
                        </Link>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={row.status} />
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech">
                        {formatUsdMinor(row.maximumAmountMinor)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech">
                        {formatUsdMinor(row.verifiedValueMinor)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech text-emerald-700">
                        {formatUsdMinor(row.settledMinor)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech text-red-600">
                        {formatUsdMinor(row.refundedMinor)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech">
                        {row.acceptanceRatePct}%
                      </td>
                      <td className="px-4 py-2.5 font-mono-tech">{row.disputeCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h2 className="text-sm font-semibold text-slate-900">
                Refunds &amp; Financial Adjustments ({refunds.length})
              </h2>
            </div>
            {refunds.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No refunds or credit/debit adjustments recorded.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {refunds.map((r) => (
                  <div key={r.id} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-semibold text-slate-900">
                        {r.kind} · {formatUsdMinor(r.amountMinor)}
                      </div>
                      <div className="text-slate-500 mt-0.5">{r.reason}</div>
                      <div className="font-mono-tech text-[11px] text-slate-400 mt-0.5">
                        {r.contractId} · {r.stripeRefundId ?? r.id} ·{" "}
                        {formatTimestamp(r.createdAt)}
                      </div>
                    </div>
                    <StatusBadge status={r.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
