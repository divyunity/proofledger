"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ExternalLink, Loader2, RefreshCw, Wallet } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ConnectTransferPayoutRecord, OrganisationProfile } from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

export default function VendorPayoutsPage() {
  const { actor } = useSession();
  const [organisation, setOrganisation] = useState<OrganisationProfile | null>(null);
  const [transfers, setTransfers] = useState<ConnectTransferPayoutRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<{
    eligible?: boolean;
    message: string;
    onboardingUrl?: string | null;
  } | null>(null);

  async function refresh(liveRefresh = false) {
    const res = await fetch(
      `/api/connect${liveRefresh ? "?refresh=1" : ""}`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const json = await res.json();
      setOrganisation(json.organisation);
      setTransfers(json.transfers ?? []);
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const res = await fetch("/api/connect", { cache: "no-store" });
        if (res.ok && active) {
          const json = await res.json();
          setOrganisation(json.organisation);
          setTransfers(json.transfers ?? []);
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

  async function startConnectOnboarding() {
    setBusy(true);
    setResultMsg(null);
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "onboard" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setResultMsg({
          eligible: false,
          message: json?.error?.message || "Failed to check Stripe Connect eligibility.",
        });
        return;
      }
      setResultMsg(json);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-500">
        Loading payout status…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">
          Vendor Payouts &amp; Stripe Connect
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Check platform Stripe Connect eligibility, Express onboarding state, and transfer
          reconciliation.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-slate-100 flex items-center justify-center">
              <Wallet className="h-5 w-5 text-[#635BFF]" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900">
                {organisation?.name || actor?.organisationId}
              </div>
              <div className="text-xs text-slate-500 font-mono-tech">
                Connect Account: {organisation?.stripeConnectAccountId || "Not provisioned"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <StatusBadge status={organisation?.connectStatus || "NOT_STARTED"} />
            {organisation?.stripeConnectAccountId && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await refresh(true);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh Status
              </button>
            )}
            <button
              disabled={busy}
              onClick={startConnectOnboarding}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Check Eligibility &amp; Onboard
            </button>
            <Link
              href="/stripe"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Corridor &amp; Capabilities
            </Link>
          </div>
        </div>

        {resultMsg && (
          <div
            className={`rounded-lg border p-3.5 text-xs space-y-2 ${
              resultMsg.eligible
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-amber-50 border-amber-200 text-amber-900"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {!resultMsg.eligible && <AlertTriangle className="h-4 w-4 text-amber-600" />}
              {resultMsg.message}
            </div>
            {resultMsg.onboardingUrl && (
              <a
                href={resultMsg.onboardingUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[#635BFF] hover:underline"
              >
                Open Stripe Express Onboarding <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100">
          <h2 className="text-sm font-semibold text-slate-900">
            Transfer &amp; Payout Ledger ({transfers.length})
          </h2>
        </div>
        {transfers.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No Connect transfers or payouts attempted yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 text-xs">
            {transfers.map((t) => (
              <div key={t.id} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="font-mono-tech font-semibold text-slate-900">
                    Gross {formatUsdMinor(t.grossAmountMinor)} · Fee{" "}
                    {formatUsdMinor(t.platformFeeMinor)} · Net{" "}
                    {formatUsdMinor(t.netAmountMinor)}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Contract {t.contractId} · Transfer {t.stripeTransferId || "—"} ·{" "}
                    {formatTimestamp(t.createdAt)}
                  </div>
                  {t.errorMessage && (
                    <div className="text-amber-700 mt-1">{t.errorMessage}</div>
                  )}
                </div>
                <StatusBadge status={t.status} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
