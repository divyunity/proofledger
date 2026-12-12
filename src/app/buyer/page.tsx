"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Download, FileSpreadsheet, Plus, Users } from "lucide-react";
import type { AnalyticsSnapshot } from "@/lib/analytics/reporting";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord } from "@/lib/types/domain";
import { formatUsdMinor } from "@/lib/utils";

interface ContractListItem extends ContractRecord {
  metrics: {
    acceptedCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
    capturedAmountMinor: number;
  };
}

export default function BuyerPortalPage() {
  const { actor, setSelectedContractId } = useSession();
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [contracts, setContracts] = useState<ContractListItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const [aRes, cRes] = await Promise.all([
          fetch("/api/analytics", { cache: "no-store" }),
          fetch("/api/contracts", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (aRes.ok) setAnalytics(await aRes.json());
        if (cRes.ok) {
          const cJson = await cRes.json();
          setContracts(cJson.contracts ?? []);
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

  if (actor && actor.role !== "BUYER" && actor.role !== "ADMIN") {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 max-w-xl text-sm text-slate-600">
        The Buyer Procurement Portal requires the <strong>BUYER</strong> role.
      </div>
    );
  }

  const awaitingAuth = contracts.filter(
    (c) => c.status === "DRAFT" || c.status === "AWAITING_AUTHORISATION"
  );
  const readyForSettlement = contracts.filter(
    (c) => c.status === "VERIFIED" || c.status === "REVIEW_REQUIRED" || c.status === "APPROVED"
  );
  const settledDownloadable = contracts.filter(
    (c) => c.status === "SETTLED" || c.status === "RELEASED"
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Buyer Procurement Portal
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Create contracts, lock private reference ground truth, authorise payments, and
            release reconciled datasets.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/buyer/vendors"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Users className="h-3.5 w-3.5" />
            Vendor Directory
          </Link>
          <a
            href="/api/analytics?format=csv"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export Analytics CSV
          </a>
          <Link
            href="/contracts/new"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Contract
          </Link>
        </div>
      </div>

      {/* Live DB Analytics */}
      {analytics && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Contracted Value</div>
            <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
              {formatUsdMinor(analytics.totals.totalContractedMinor)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {analytics.totals.totalContracts} contract(s)
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Verified Billable Value</div>
            <div className="font-mono-tech text-xl font-semibold text-[#635BFF] mt-1">
              {formatUsdMinor(analytics.totals.totalVerifiedBillableMinor)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {analytics.qualityRates.acceptanceRatePct}% acceptance rate
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Settled / Captured</div>
            <div className="font-mono-tech text-xl font-semibold text-emerald-700 mt-1">
              {formatUsdMinor(analytics.totals.totalSettledMinor)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Refunded: {formatUsdMinor(analytics.totals.totalRefundedMinor)}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500">Open Disputes &amp; Reviews</div>
            <div className="font-mono-tech text-xl font-semibold text-amber-600 mt-1">
              {analytics.operational.openDisputesCount} /{" "}
              {analytics.qualityRates.reviewRequiredCount}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {analytics.operational.invoicesCount} invoice(s) issued
            </div>
          </div>
        </div>
      )}

      {/* Action Queues */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {[
          {
            title: "Draft & Awaiting Authorisation",
            items: awaitingAuth,
            empty: "No contracts awaiting negotiation or payment hold.",
            cta: "Authorise / Negotiate",
            suffix: "",
          },
          {
            title: "Ready for Settlement Approval",
            items: readyForSettlement,
            empty: "No verified contracts pending capture.",
            cta: "Review Settlement",
            suffix: "/settlement",
          },
          {
            title: "Settled & Dataset Downloads",
            items: settledDownloadable,
            empty: "No reconciled settlements unlocked yet.",
            cta: "Download & Evidence",
            suffix: "/deliverables",
          },
        ].map((bucket) => (
          <div
            key={bucket.title}
            className="bg-white rounded-xl border border-slate-200 overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                {bucket.title} ({bucket.items.length})
              </h2>
            </div>
            {loading ? (
              <div className="p-6 text-xs text-slate-400">Loading…</div>
            ) : bucket.items.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">{bucket.empty}</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {bucket.items.map((c) => (
                  <div key={c.id} className="p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 truncate">
                        {c.title}
                      </span>
                      <StatusBadge status={c.status} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="font-mono-tech">
                        Verified: {formatUsdMinor(c.metrics.verifiedValueMinor)}
                      </span>
                      <Link
                        href={`/contracts/${c.id}${bucket.suffix}`}
                        onClick={() => setSelectedContractId(c.id)}
                        className="inline-flex items-center gap-1 font-medium text-[#635BFF] hover:underline"
                      >
                        {bucket.cta} <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Contract Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <FileSpreadsheet className="h-4 w-4 text-[#635BFF]" />
            All Buyer Contracts ({contracts.length})
          </div>
          <Link href="/contracts" className="text-xs text-[#635BFF] hover:underline">
            Full filter view →
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Contract</th>
                <th className="px-4 py-2.5 font-medium">Mode</th>
                <th className="px-4 py-2.5 font-medium">Max Value</th>
                <th className="px-4 py-2.5 font-medium">Settled</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {contracts.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2.5 font-medium text-slate-900">{c.title}</td>
                  <td className="px-4 py-2.5 font-mono-tech">{c.settlementMode}</td>
                  <td className="px-4 py-2.5 font-mono-tech">
                    {formatUsdMinor(c.maximumAmountMinor)}
                  </td>
                  <td className="px-4 py-2.5 font-mono-tech text-emerald-700">
                    {formatUsdMinor(c.metrics.capturedAmountMinor)}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={c.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={`/contracts/${c.id}`}
                      onClick={() => setSelectedContractId(c.id)}
                      className="font-medium text-[#635BFF] hover:underline"
                    >
                      Open →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
