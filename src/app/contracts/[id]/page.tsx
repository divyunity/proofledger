"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRight, Ban, Lock, RefreshCw, ShieldCheck } from "lucide-react";
import { ContractContextHeader } from "@/components/contract-context-header";
import { ContractNegotiationPanel } from "@/components/contract-negotiation-panel";
import { useSession } from "@/components/session-context";
import { AuthorisationPaymentPanel } from "@/components/stripe-elements-box";
import { StatusBadge } from "@/components/ui/badges";
import type {
  AcceptancePolicyVersionRecord,
  ContractRecord,
  StripePaymentAttemptRecord,
} from "@/lib/types/domain";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

interface ContractDetailResponse {
  contract: ContractRecord;
  policy: AcceptancePolicyVersionRecord | null;
  manifestStats: {
    totalManifestItems: number;
    referenceCoverageCount: number;
    blindSpotCheckCount: number;
  };
  summary: {
    acceptedCount: number;
    rejectedCount: number;
    duplicateCount: number;
    reviewRequiredCount: number;
    verifiedValueMinor: number;
  };
  paymentAttempts: StripePaymentAttemptRecord[];
}

export default function ContractDetailPage() {
  const params = useParams<{ id: string }>();
  const { actor, paymentMode, publishableKey, refreshNotifications } = useSession();

  const [data, setData] = useState<ContractDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/contracts/${params.id}`, { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Failed to load contract.");
        setData(null);
        return;
      }
      setData(json);
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor || !params.id) return;
      try {
        const res = await fetch(`/api/contracts/${params.id}`, { cache: "no-store" });
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok) {
          setErrorMsg(json?.error?.message || "Failed to load contract.");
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
  }, [actor, params.id]);

  async function initStripeOrRefresh(nextClientSecret?: string | null) {
    if (nextClientSecret) {
      setClientSecret(nextClientSecret);
    }
    await loadDetail();
    await refreshNotifications();
  }

  async function handleCancel() {
    setCancelling(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/contracts/${params.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Cancelled by buyer from contract details" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Failed to cancel contract.");
        return;
      }
      await loadDetail();
      await refreshNotifications();
    } finally {
      setCancelling(false);
    }
  }

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading contract details…</div>;
  }

  if (!data) {
    return (
      <div className="rounded-xl bg-red-50 border border-red-200 p-6 text-sm text-red-800">
        {errorMsg || "Contract unavailable."}
      </div>
    );
  }

  const { contract, policy, manifestStats, summary, paymentAttempts } = data;
  const isBuyer = actor?.role === "BUYER";
  const needsAuth = [
    "DRAFT",
    "AWAITING_AUTHORISATION",
    "PAYMENT_FAILED",
    "AUTHORISATION_EXPIRED",
  ].includes(contract.status);
  const isReauth = ["PAYMENT_FAILED", "AUTHORISATION_EXPIRED"].includes(contract.status);
  const canCancel = !["SETTLED", "RELEASED", "CANCELLED"].includes(contract.status);

  return (
    <div>
      <ContractContextHeader
        contract={contract}
        verifiedValueMinor={summary.verifiedValueMinor}
      />

      {errorMsg && (
        <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Authorisation / Payment Card */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                {contract.settlementMode === "METERED_BILLING"
                  ? "Stripe Usage-Based Billing Setup"
                  : "Payment Authorisation (Manual Capture Ceiling)"}
              </h2>
              <StatusBadge status={contract.status} />
            </div>

            {contract.status === "DRAFT" ? (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-xs text-amber-900">
                <strong>Contract in DRAFT Negotiation:</strong> Complete mutual acceptance in
                the negotiation panel below before locking payment authorisation.
              </div>
            ) : needsAuth && contract.settlementMode === "METERED_BILLING" ? (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="text-xs text-slate-700">
                  <div className="font-semibold text-slate-900">
                    Metered Usage Billing Contract
                  </div>
                  <div className="mt-0.5 text-slate-500">
                    Provision Stripe Billing Meter, Price, and Subscription to activate
                    deliverable submissions.
                  </div>
                </div>
                {isBuyer && (
                  <button
                    onClick={async () => {
                      setErrorMsg(null);
                      const res = await fetch(`/api/contracts/${contract.id}/billing`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "provision_billing" }),
                      });
                      const json = await res.json().catch(() => null);
                      if (!res.ok) {
                        setErrorMsg(json?.error?.message || "Failed to provision Stripe Billing.");
                        return;
                      }
                      await loadDetail();
                    }}
                    className="rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5] shrink-0"
                  >
                    Provision Stripe Billing &amp; Activate
                  </button>
                )}
              </div>
            ) : needsAuth ? (
              <AuthorisationPaymentPanel
                contractId={contract.id}
                amountMinor={contract.maximumAmountMinor}
                paymentMode={paymentMode}
                publishableKey={publishableKey}
                clientSecret={clientSecret}
                paymentIntentId={contract.stripePaymentIntentId}
                isBuyer={isBuyer}
                isReauth={isReauth}
                onSuccess={initStripeOrRefresh}
                onError={(m) => setErrorMsg(m)}
              />
            ) : (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-emerald-900">
                    Authorisation Confirmed ({formatUsdMinor(contract.authorisedAmountMinor)} hold)
                  </div>
                  <div className="font-mono-tech text-[11px] text-emerald-700 mt-0.5">
                    Intent: {contract.stripePaymentIntentId} · Gateway: {contract.paymentGateway}
                  </div>
                </div>

                <Link
                  href={`/contracts/${contract.id}/deliverables`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
                >
                  Continue to Deliverables <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            )}

            {isBuyer && canCancel && (
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <span className="text-xs text-slate-500">
                  Authorisation is a manual hold, not escrow. Cancel anytime before capture.
                </span>
                <button
                  disabled={cancelling}
                  onClick={handleCancel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Ban className="h-3.5 w-3.5" />
                  Cancel Contract
                </button>
              </div>
            )}
          </div>

          {/* Payment Attempts */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Payment Attempts &amp; Idempotency Keys
              </h3>
              <button
                onClick={loadDetail}
                className="text-xs text-slate-500 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>
            {paymentAttempts.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">
                No payment gateway attempts recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Operation</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Amount</th>
                      <th className="px-4 py-2.5 font-medium">Idempotency Key</th>
                      <th className="px-4 py-2.5 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paymentAttempts.map((a) => (
                      <tr key={a.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {a.operation}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={a.status} />
                        </td>
                        <td className="px-4 py-2.5 font-mono-tech">
                          {formatUsdMinor(a.amountMinor)}
                        </td>
                        <td className="px-4 py-2.5 font-mono-tech text-[11px] text-slate-500">
                          {a.idempotencyKey}
                        </td>
                        <td className="px-4 py-2.5 text-slate-500">
                          {formatTimestamp(a.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <ContractNegotiationPanel contractId={contract.id} onUpdated={loadDetail} />
        </div>

        {/* Right: Locked Acceptance Policy & Manifest Coverage */}
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Lock className="h-4 w-4 text-[#635BFF]" />
              Locked Policy v{policy?.version ?? contract.policyVersion}
            </div>

            {policy && (
              <div className="space-y-3 text-xs">
                <div>
                  <div className="text-slate-500 mb-1">Permitted Labels</div>
                  <div className="flex flex-wrap gap-1.5">
                    {policy.rules.permittedLabels.map((lbl) => (
                      <span
                        key={lbl}
                        className="font-mono-tech rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-800 border border-slate-200"
                      >
                        {lbl}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100">
                  <div>
                    <div className="text-slate-500">Min Confidence</div>
                    <div className="font-mono-tech font-medium text-slate-900">
                      {policy.rules.minConfidence}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Case Sensitive ID</div>
                    <div className="font-mono-tech font-medium text-slate-900">
                      {String(policy.rules.caseSensitiveIdentity)}
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-1">
                  <div className="text-slate-500">Policy Hash (SHA-256)</div>
                  <div className="font-mono-tech text-[11px] text-slate-700 break-all">
                    {shortHash(policy.policyHash, 16)}
                  </div>
                  <div className="text-slate-500 mt-1">Reference Manifest Hash</div>
                  <div className="font-mono-tech text-[11px] text-slate-700 break-all">
                    {shortHash(policy.referenceDatasetHash, 16)}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Trusted Source Manifest
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Only billable identities registered in the buyer manifest can earn
              settlement. Expected ground-truth labels remain strictly private server-side.
            </p>
            <div className="grid grid-cols-3 gap-2 pt-1 text-center">
              <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-100">
                <div className="font-mono-tech text-base font-semibold text-slate-900">
                  {manifestStats.totalManifestItems}
                </div>
                <div className="text-[10px] text-slate-500">Valid IDs</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-100">
                <div className="font-mono-tech text-base font-semibold text-emerald-700">
                  {manifestStats.referenceCoverageCount}
                </div>
                <div className="text-[10px] text-slate-500">Gold Refs</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-100">
                <div className="font-mono-tech text-base font-semibold text-amber-700">
                  {manifestStats.blindSpotCheckCount}
                </div>
                <div className="text-[10px] text-slate-500">Blind QA</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
