"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord } from "@/lib/types/domain";
import { cn, formatUsdMinor, shortHash } from "@/lib/utils";

export function ContractContextHeader({
  contract,
  verifiedValueMinor,
}: {
  contract: ContractRecord;
  verifiedValueMinor?: number;
}) {
  const pathname = usePathname();
  const { setSelectedContractId } = useSession();

  useEffect(() => {
    setSelectedContractId(contract.id);
  }, [contract.id, setSelectedContractId]);

  const tabs = [
    {
      href: `/contracts/${contract.id}`,
      label: "1. Overview & Auth",
      active: pathname === `/contracts/${contract.id}`,
    },
    {
      href: `/contracts/${contract.id}/deliverables`,
      label: "2. Deliverables",
      active: pathname.endsWith("/deliverables"),
    },
    {
      href: `/contracts/${contract.id}/verification`,
      label: "3. Verification",
      active: pathname.endsWith("/verification"),
    },
    {
      href: `/contracts/${contract.id}/settlement`,
      label: "4. Settlement",
      active: pathname.endsWith("/settlement"),
    },
    {
      href: `/contracts/${contract.id}/evidence`,
      label: "5. Evidence Ledger",
      active: pathname.endsWith("/evidence"),
    },
  ];

  return (
    <div className="mb-6 space-y-4">
      <div className="flex items-center gap-1.5 text-xs text-slate-500">
        <Link href="/contracts" className="hover:text-slate-800">
          Contracts
        </Link>
        <ChevronRight className="h-3.5 w-3.5" />
        <span className="font-mono-tech text-slate-700">{contract.id}</span>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold text-slate-900">
                {contract.title}
              </h1>
              <StatusBadge status={contract.status} />
            </div>
            {contract.description && (
              <p className="text-sm text-slate-500 mt-1">{contract.description}</p>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-right md:text-left">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Ordered
              </div>
              <div className="font-mono-tech text-sm font-semibold text-slate-900">
                {contract.orderedQuantity} × {formatUsdMinor(contract.unitPriceMinor)}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Max Contract
              </div>
              <div className="font-mono-tech text-sm font-semibold text-slate-900">
                {formatUsdMinor(contract.maximumAmountMinor)}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Authorised
              </div>
              <div className="font-mono-tech text-sm font-semibold text-emerald-700">
                {formatUsdMinor(contract.authorisedAmountMinor)}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Verified Billable
              </div>
              <div className="font-mono-tech text-sm font-semibold text-[#635BFF]">
                {formatUsdMinor(verifiedValueMinor ?? 0)}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-4">
            <span>
              Policy:{" "}
              <span className="font-mono-tech text-slate-700">
                v{contract.policyVersion} ({shortHash(contract.activePolicyId, 8)})
              </span>
            </span>
            <span>
              PaymentIntent:{" "}
              <span className="font-mono-tech text-slate-700">
                {contract.stripePaymentIntentId ?? "Not initiated"}
              </span>
            </span>
            <span>
              Gateway:{" "}
              <span className="font-mono-tech text-slate-700">
                {contract.paymentGateway ?? "Unassigned"}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Contextual Workflow Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabs.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            className={cn(
              "px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors",
              tab.active
                ? "bg-[#14213D] text-white border-[#14213D]"
                : "bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:text-slate-900"
            )}
          >
            {tab.label}
          </Link>
        ))}
      </div>
    </div>
  );
}
