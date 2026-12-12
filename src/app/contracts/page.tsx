"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Plus, Search } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord } from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

interface ContractListItem extends ContractRecord {
  metrics: {
    acceptedCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
    capturedAmountMinor: number;
  };
}

export default function ContractsPage() {
  const { actor, setSelectedContractId } = useSession();
  const [contracts, setContracts] = useState<ContractListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  useEffect(() => {
    async function load() {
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
    }
    if (actor) load();
  }, [actor]);

  const filtered = contracts.filter((c) => {
    const matchesSearch =
      !search.trim() ||
      c.title.toLowerCase().includes(search.toLowerCase()) ||
      c.id.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === "ALL" || c.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Contracts</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Locked deliverable agreements with versioned acceptance policies and Stripe
            payment authorisations.
          </p>
        </div>

        {actor?.role === "BUYER" && (
          <Link
            href="/contracts/new"
            className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5]"
          >
            <Plus className="h-4 w-4" />
            New Contract
          </Link>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by contract title or ID…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
        >
          <option value="ALL">All Statuses</option>
          <option value="AWAITING_AUTHORISATION">Awaiting Authorisation</option>
          <option value="AUTHORISED">Authorised</option>
          <option value="SUBMITTED">Submitted</option>
          <option value="VERIFIED">Verified</option>
          <option value="APPROVED">Approved</option>
          <option value="SETTLED">Settled</option>
          <option value="RELEASED">Released</option>
          <option value="CANCELLED">Cancelled</option>
          <option value="RECONCILIATION_REQUIRED">Reconciliation Required</option>
        </select>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Loading contracts…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No matching contracts found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3 font-medium">Title / ID</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Quantity &amp; Rate</th>
                  <th className="px-4 py-3 font-medium">Max Authorised</th>
                  <th className="px-4 py-3 font-medium">Verified Value</th>
                  <th className="px-4 py-3 font-medium">Captured</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                  <th className="px-5 py-3 font-medium text-right">Workflow</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-semibold text-slate-900">{c.title}</div>
                      <div className="font-mono-tech text-[11px] text-slate-400">
                        {c.id}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-slate-700">
                      {c.orderedQuantity} × {formatUsdMinor(c.unitPriceMinor)}
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-slate-700">
                      {formatUsdMinor(c.maximumAmountMinor)}
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-[#635BFF] font-medium">
                      {formatUsdMinor(c.metrics.verifiedValueMinor)}
                    </td>
                    <td className="px-4 py-3.5 font-mono-tech text-emerald-700 font-medium">
                      {formatUsdMinor(c.metrics.capturedAmountMinor)}
                    </td>
                    <td className="px-4 py-3.5 text-slate-500">
                      {formatTimestamp(c.createdAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Link
                        href={`/contracts/${c.id}`}
                        onClick={() => setSelectedContractId(c.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        Open <ArrowRight className="h-3 w-3" />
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
