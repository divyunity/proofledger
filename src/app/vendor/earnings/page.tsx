"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Wallet } from "lucide-react";
import type { AnalyticsSnapshot } from "@/lib/analytics/reporting";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { RefundOrAdjustmentRecord, StripeInvoiceRecord } from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

export default function VendorEarningsPage() {
  const { actor } = useSession();
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot | null>(null);
  const [invoices, setInvoices] = useState<StripeInvoiceRecord[]>([]);
  const [adjustments, setAdjustments] = useState<RefundOrAdjustmentRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const [aRes, rRes, cRes] = await Promise.all([
          fetch("/api/analytics", { cache: "no-store" }),
          fetch("/api/refunds", { cache: "no-store" }),
          fetch("/api/contracts", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (aRes.ok) setAnalytics(await aRes.json());
        if (rRes.ok) {
          const rJson = await rRes.json();
          setAdjustments(rJson.refundsAndAdjustments ?? []);
        }
        if (cRes.ok) {
          const cJson = await cRes.json();
          const contracts: Array<{ id: string }> = cJson.contracts ?? [];
          const invLists = await Promise.all(
            contracts.slice(0, 10).map(async (c) => {
              const bRes = await fetch(`/api/contracts/${c.id}/billing`, {
                cache: "no-store",
              });
              if (!bRes.ok) return [];
              const bJson = await bRes.json();
              return (bJson.invoices ?? []) as StripeInvoiceRecord[];
            })
          );
          if (active) setInvoices(invLists.flat());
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Vendor Earnings &amp; Invoices
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track verified deliverable earnings, settled tranches, metered usage invoices,
            and financial adjustments.
          </p>
        </div>
        <Link
          href="/vendor/payouts"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          <Wallet className="h-3.5 w-3.5" />
          Manage Payouts &amp; Connect
        </Link>
      </div>

      {loading || !analytics ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Loading vendor earnings…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Gross Verified Value</div>
              <div className="font-mono-tech text-xl font-semibold text-slate-900 mt-1">
                {formatUsdMinor(analytics.totals.totalVerifiedBillableMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Settled / Captured Total</div>
              <div className="font-mono-tech text-xl font-semibold text-[#635BFF] mt-1">
                {formatUsdMinor(analytics.totals.totalSettledMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Net Vendor Earnings</div>
              <div className="font-mono-tech text-xl font-semibold text-emerald-700 mt-1">
                {formatUsdMinor(analytics.totals.vendorNetEarningsMinor)}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h2 className="text-sm font-semibold text-slate-900">
                Stripe Usage Invoices ({invoices.length})
              </h2>
            </div>
            {invoices.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No recurring metered usage invoices issued yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {invoices.map((inv) => (
                  <div key={inv.id} className="p-4 flex items-center justify-between">
                    <div>
                      <div className="font-mono-tech font-semibold text-slate-900">
                        {inv.stripeInvoiceId} · {formatUsdMinor(inv.amountDueMinor)}
                      </div>
                      <div className="text-slate-500">
                        Contract {inv.contractId} · Paid{" "}
                        {formatUsdMinor(inv.amountPaidMinor)} ·{" "}
                        {formatTimestamp(inv.createdAt)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={inv.status} />
                      {inv.hostedInvoiceUrl && (
                        <a
                          href={inv.hostedInvoiceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#635BFF] hover:underline font-medium"
                        >
                          View Invoice
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h2 className="text-sm font-semibold text-slate-900">
                Refunds &amp; Post-Settlement Adjustments ({adjustments.length})
              </h2>
            </div>
            {adjustments.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No post-settlement refunds or credit/debit adjustments recorded.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {adjustments.map((adj) => (
                  <div key={adj.id} className="p-4 flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-slate-900">
                        {adj.kind} · {formatUsdMinor(adj.amountMinor)}
                      </div>
                      <div className="text-slate-500">{adj.reason}</div>
                    </div>
                    <StatusBadge status={adj.status} />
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
