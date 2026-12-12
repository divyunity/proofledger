"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  Database,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord } from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

interface ContractListItem extends ContractRecord {
  metrics: {
    acceptedCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
    capturedAmountMinor: number;
  };
}

export default function OverviewPage() {
  const { actor, setSelectedContractId, refreshNotifications } = useSession();
  const [contracts, setContracts] = useState<ContractListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [fixtureBusy, setFixtureBusy] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const loadContracts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/contracts", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setContracts(data.contracts ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const res = await fetch("/api/contracts", { cache: "no-store" });
        if (res.ok && active) {
          const data = await res.json();
          setContracts(data.contracts ?? []);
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

  async function runFixtureAction(
    action:
      | "load_benchmark_a"
      | "load_benchmark_b"
      | "load_zero_acceptance"
      | "load_sub_minimum"
      | "reset_demo"
  ) {
    setFixtureBusy(action);
    setBannerMsg(null);
    try {
      const res = await fetch("/api/demo/fixtures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBannerMsg({
          type: "err",
          text: data?.error?.message || "Fixture action failed.",
        });
        return;
      }

      if (action === "reset_demo") {
        setSelectedContractId(null);
        setBannerMsg({
          type: "ok",
          text: `Reset ${data.deletedContracts} demo contract(s). Preserved ${data.preservedSandboxContracts} real Stripe sandbox contract(s).`,
        });
      } else if (data?.contract?.id) {
        setSelectedContractId(data.contract.id);
        const s = data.verificationSummary;
        setBannerMsg({
          type: "ok",
          text: s
            ? `Loaded ${data.fixture.name} (${data.contract.id}): ${s.accepted} accepted, ${s.rejected} rejected, ${s.duplicate} duplicate, ${s.reviewRequired} review-required.`
            : `Created ${data.fixture.name} (${data.contract.id}). Proceed to Contract Details to authorise Stripe test-mode payment.`,
        });
      }
      await loadContracts();
      await refreshNotifications();
    } finally {
      setFixtureBusy(null);
    }
  }

  const totalAuthorisedMinor = contracts.reduce(
    (sum, c) => sum + c.authorisedAmountMinor,
    0
  );
  const totalVerifiedMinor = contracts.reduce(
    (sum, c) => sum + c.metrics.verifiedValueMinor,
    0
  );
  const totalSettledMinor = contracts.reduce(
    (sum, c) => sum + c.metrics.capturedAmountMinor,
    0
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Operations Overview
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Real-time Proof of Billable Work ledger linking acceptance policies, verified
            receipts, and Stripe settlements.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {actor?.role === "BUYER" && (
            <Link
              href="/contracts/new"
              className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white shadow-xs hover:bg-[#5249f5] transition-colors"
            >
              <Plus className="h-4 w-4" />
              Create Contract
            </Link>
          )}
        </div>
      </div>

      {/* Live Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="text-xs font-medium text-slate-500">Total Contracts</div>
          <div className="font-mono-tech text-2xl font-semibold text-slate-900 mt-1.5">
            {contracts.length}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Scoped to {actor?.role} workspace
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="text-xs font-medium text-slate-500">Authorised Holds</div>
          <div className="font-mono-tech text-2xl font-semibold text-slate-900 mt-1.5">
            {formatUsdMinor(totalAuthorisedMinor)}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Manual-capture ceiling
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="text-xs font-medium text-slate-500">Verified Billable Value</div>
          <div className="font-mono-tech text-2xl font-semibold text-[#635BFF] mt-1.5">
            {formatUsdMinor(totalVerifiedMinor)}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Unique accepted receipts
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="text-xs font-medium text-slate-500">
            Verified Settled Value
          </div>
          <div className="font-mono-tech text-2xl font-semibold text-emerald-600 mt-1.5">
            {formatUsdMinor(totalSettledMinor)}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Reconciled &amp; captured funds
          </div>
        </div>
      </div>

      {/* Synthetic Demo Fixtures Panel */}
      {actor?.isDemoWorkspace && (actor.role === "BUYER" || actor.role === "ADMIN") && (
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#635BFF]" />
                Synthetic Demonstration Fixtures
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Generates deterministic contracts, private buyer reference manifests, and
                submissions. Resets affect demo fixtures only and preserve real Stripe
                history.
              </p>
            </div>
            <button
              disabled={fixtureBusy !== null}
              onClick={() => runFixtureAction("reset_demo")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 self-start"
            >
              {fixtureBusy === "reset_demo" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              Reset Demo Fixtures
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {[
              {
                action: "load_benchmark_a" as const,
                title: "Benchmark A ($20 → $17)",
                desc: "100 records: 85 accepted, 8 rejected, 4 dup, 3 review required",
              },
              {
                action: "load_benchmark_b" as const,
                title: "Benchmark B ($14 → $10.50)",
                desc: "40 records @ $0.35: 30 accepted, 5 rejected, 3 dup, 2 review",
              },
              {
                action: "load_zero_acceptance" as const,
                title: "Edge: Zero Acceptance",
                desc: "All 10 records rejected ($0.00) -> cancels authorisation",
              },
              {
                action: "load_sub_minimum" as const,
                title: "Edge: Sub-Minimum ($0.40)",
                desc: "2 accepted ($0.40) -> blocked under $0.50 USD policy",
              },
            ].map((item) => (
              <button
                key={item.action}
                disabled={fixtureBusy !== null}
                onClick={() => runFixtureAction(item.action)}
                className="text-left rounded-xl border border-slate-200 p-3.5 hover:border-[#635BFF] hover:bg-indigo-50/30 transition-all disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    {item.title}
                  </span>
                  {fixtureBusy === item.action && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#635BFF]" />
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                  {item.desc}
                </p>
              </button>
            ))}
          </div>

          {bannerMsg && (
            <div
              className={`mt-4 rounded-lg px-4 py-2.5 text-xs border flex items-center gap-2 ${
                bannerMsg.type === "ok"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-red-50 border-red-200 text-red-800"
              }`}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{bannerMsg.text}</span>
            </div>
          )}
        </div>
      )}

      {/* Contracts Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Recent Contracts</h2>
          <Link
            href="/contracts"
            className="text-xs font-medium text-[#635BFF] hover:underline flex items-center gap-1"
          >
            View all <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Loading persisted contracts…
          </div>
        ) : contracts.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Database className="h-8 w-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-700">
              No contracts in this workspace yet
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Load Benchmark A above or create a custom deliverable contract with a locked
              acceptance policy and private buyer reference dataset.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3 font-medium">Contract</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Units / Max</th>
                  <th className="px-4 py-3 font-medium">Verified</th>
                  <th className="px-4 py-3 font-medium">Settled</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-5 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {contracts.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-slate-900">{c.title}</div>
                      <div className="font-mono-tech text-[11px] text-slate-400">
                        {shortHash(c.id, 10)}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-slate-700">
                      {c.orderedQuantity} · {formatUsdMinor(c.maximumAmountMinor)}
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-[#635BFF] font-medium">
                      {c.metrics.acceptedCount} ({formatUsdMinor(c.metrics.verifiedValueMinor)})
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-emerald-700 font-medium">
                      {formatUsdMinor(c.metrics.capturedAmountMinor)}
                    </td>
                    <td className="px-4 py-3.5 text-slate-500">
                      {formatTimestamp(c.updatedAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Link
                        href={`/contracts/${c.id}`}
                        onClick={() => setSelectedContractId(c.id)}
                        className="inline-flex items-center gap-1 font-medium text-[#635BFF] hover:underline"
                      >
                        Open <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
