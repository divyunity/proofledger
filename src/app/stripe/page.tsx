"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Gavel,
  Globe2,
  Landmark,
  Loader2,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type {
  BuyerPaymentMethodRecord,
  PlatformSaasSubscriptionRecord,
  PlatformUsageMeterRecord,
  StripeBalanceTransactionRecord,
  StripeCapabilitySnapshot,
  StripePaymentDisputeRecord,
} from "@/lib/types/stripe-first";
import { formatTimestamp, formatUsdMinor, shortHash } from "@/lib/utils";

type HubTab = "capabilities" | "buyer" | "connect" | "reconciliation" | "disputes_saas";

export default function StripeHubPage() {
  const { actor } = useSession();
  const [activeTab, setActiveTab] = useState<HubTab>("capabilities");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [capabilities, setCapabilities] = useState<StripeCapabilitySnapshot | null>(null);
  const [buyerBilling, setBuyerBilling] = useState<{
    organisation: { name: string; stripeCustomerId: string | null };
    paymentMethods: BuyerPaymentMethodRecord[];
    stripePaymentHistory: Array<{
      id: string;
      amountMinor: number;
      currency: string;
      status: string;
      createdAt: string;
    }>;
  } | null>(null);
  const [connectReadiness, setConnectReadiness] = useState<{
    organisation: { name: string; stripeConnectAccountId: string | null; connectStatus: string };
    onboarding: {
      country: string;
      chargesEnabled: boolean;
      payoutsEnabled: boolean;
      transfersCapability: string;
      requirementsCurrentlyDue: string[];
    } | null;
    platformCapabilities: { connectEnabled: boolean; connectBlocker: string | null; platformCountry: string | null };
    crossBorderEligibility: {
      eligible: boolean;
      mode: string;
      warnings: string[];
      blockerReason: string | null;
    };
  } | null>(null);
  const [reconciliation, setReconciliation] = useState<{
    syncedCount: number;
    grossChargesMinor: number;
    stripeProcessingFeesMinor: number;
    netChargesMinor: number;
    transfersOutMinor: number;
    refundsAndReversalsMinor: number;
    platformRevenueMinor: number;
    transactions: StripeBalanceTransactionRecord[];
    exceptions: Array<{ entityType: string; entityId: string; message: string }>;
  } | null>(null);
  const [disputes, setDisputes] = useState<StripePaymentDisputeRecord[]>([]);
  const [platformBilling, setPlatformBilling] = useState<{
    subscription: PlatformSaasSubscriptionRecord | null;
    catalog: Record<
      string,
      { name: string; unitPriceMinor: number; description: string; includedUnits: string }
    >;
    usageSummary: {
      totalReportedUnits: number;
      estimatedSaasChargeMinor: number;
    };
    meters: PlatformUsageMeterRecord[];
  } | null>(null);

  const [connectCountry, setConnectCountry] = useState("US");
  const [pmTokenInput, setPmTokenInput] = useState("pm_card_visa");
  const [usageRefId, setUsageRefId] = useState("audit_case_demo_1");

  async function refreshAll(forceCap = false) {
    setErrorMsg(null);
    const capRes = await fetch(`/api/stripe/capabilities${forceCap ? "?refresh=1" : ""}`, {
      cache: "no-store",
    });
    if (capRes.ok) {
      const json = await capRes.json();
      setCapabilities(json.snapshot);
    }

    if (actor?.role === "BUYER" || actor?.role === "ADMIN") {
      const [bRes, rRes, dRes, pRes] = await Promise.all([
        fetch("/api/stripe/customer", { cache: "no-store" }),
        fetch("/api/stripe/reconciliation", { cache: "no-store" }),
        fetch("/api/stripe/disputes", { cache: "no-store" }),
        fetch("/api/stripe/platform-billing", { cache: "no-store" }),
      ]);
      if (bRes.ok) setBuyerBilling(await bRes.json());
      if (rRes.ok) setReconciliation(await rRes.json());
      if (dRes.ok) setDisputes((await dRes.json()).disputes ?? []);
      if (pRes.ok) setPlatformBilling(await pRes.json());
    }

    if (actor?.role === "VENDOR" || actor?.role === "ADMIN" || actor?.role === "BUYER") {
      const cRes = await fetch("/api/stripe/connect", { cache: "no-store" });
      if (cRes.ok) setConnectReadiness(await cRes.json());
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        await refreshAll(false);
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actor]);

  async function saveBuyerTestMethod() {
    setBusy("SAVE_PM");
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/stripe/setup-intent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentMethodId: pmTokenInput.trim(),
          setAsDefault: true,
          consentTextAccepted: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Failed to save payment method.");
        return;
      }
      setNoticeMsg(`Saved payment method ${json.paymentMethod.stripePaymentMethodId}.`);
      await refreshAll(false);
    } finally {
      setBusy(null);
    }
  }

  async function openBillingPortal() {
    setBusy("PORTAL");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/stripe/customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_portal_session", returnPath: "/stripe" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Billing portal unavailable.");
        return;
      }
      if (json.url) window.open(json.url, "_blank", "noopener,noreferrer");
    } finally {
      setBusy(null);
    }
  }

  async function triggerConnectOnboarding(refreshOnly = false) {
    setBusy("CONNECT");
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/stripe/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country: connectCountry, refreshOnly }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Connect onboarding call failed.");
        return;
      }
      if (json.blockerReason) {
        setErrorMsg(json.blockerReason);
      } else {
        setNoticeMsg(`Connect account ${json.accountId} status: ${json.status}`);
        if (json.accountLinkUrl) window.open(json.accountLinkUrl, "_blank", "noopener,noreferrer");
      }
      await refreshAll(false);
    } finally {
      setBusy(null);
    }
  }

  async function syncReconciliation() {
    setBusy("RECON");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/stripe/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 30 }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Reconciliation failed.");
        return;
      }
      setReconciliation(json);
      setNoticeMsg(`Synced ${json.syncedCount} Stripe BalanceTransaction record(s).`);
    } finally {
      setBusy(null);
    }
  }

  async function subscribePlatformTier(tier: "STARTER" | "GROWTH" | "ENTERPRISE") {
    setBusy(`SUB_${tier}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch("/api/stripe/platform-billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SUBSCRIBE",
          planTier: tier,
          attachDefaultCardInTestMode: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "SaaS subscription activation failed.");
        return;
      }
      setNoticeMsg(`ProofLedger Platform ${tier} subscription active.`);
      await refreshAll(false);
    } finally {
      setBusy(null);
    }
  }

  async function reportSamplePlatformUsage() {
    setBusy("USAGE");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/stripe/platform-billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "REPORT_USAGE",
          metricType: "AUDITED_INVOICE",
          referenceEntityId: usageRefId.trim() || `audit_${Date.now()}`,
          quantity: 10,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Usage report failed.");
        return;
      }
      setNoticeMsg(`Meter event status: ${json.usageEvent.status}`);
      await refreshAll(false);
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-slate-500">
        Probing Stripe capabilities and financial infrastructure…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#635BFF]">
            <Landmark className="h-3.5 w-3.5" />
            Stripe-First Financial Infrastructure Centre
          </div>
          <h1 className="text-2xl font-semibold text-slate-900 mt-1">
            Stripe Hub &amp; Provider Reconciliation
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Live Stripe capability discovery, buyer Customers &amp; SetupIntents, Connect readiness,
            BalanceTransaction reconciliation, disputes, and ProofLedger SaaS metering.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setBusy("PROBE");
            void refreshAll(true).finally(() => setBusy(null));
          }}
          disabled={busy !== null}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          {busy === "PROBE" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Run Live Stripe Probe
        </button>
      </div>

      {/* Tab strip */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            { id: "capabilities", label: "Capability Matrix", icon: Activity },
            { id: "buyer", label: "Buyer Customers & PMs", icon: CreditCard },
            { id: "connect", label: "Connect & Cross-Border", icon: Globe2 },
            { id: "reconciliation", label: "Balance & Fees", icon: Receipt },
            { id: "disputes_saas", label: "Disputes & SaaS Metering", icon: Gavel },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? "bg-slate-900 text-white"
                  : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{noticeMsg}</span>
        </div>
      )}

      {/* TAB 1: CAPABILITIES */}
      {activeTab === "capabilities" && capabilities && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Runtime Mode</div>
              <div className="text-sm font-bold font-mono-tech text-slate-900 mt-1">
                {capabilities.paymentMode}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Acct: {capabilities.accountId || "Simulator"} ({capabilities.country || "US"})
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Platform Charges / Payouts</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">
                Charges: {capabilities.chargesEnabled ? "Enabled" : "Disabled"} · Payouts:{" "}
                {capabilities.payoutsEnabled ? "Enabled" : "Disabled"}
              </div>
              <div className="text-xs font-mono-tech text-slate-500 mt-1">
                API {capabilities.apiVersion}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Stripe Connect</div>
              <div className="mt-1">
                <StatusBadge
                  status={capabilities.connectEnabled ? "VERIFIED" : "UNSUPPORTED"}
                />
              </div>
              {capabilities.connectBlocker && (
                <div className="text-[11px] text-amber-700 mt-1 line-clamp-2">
                  {capabilities.connectBlocker}
                </div>
              )}
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Last Live Probe</div>
              <div className="text-xs font-mono-tech text-slate-700 mt-1">
                {formatTimestamp(capabilities.checkedAt)}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {capabilities.capabilities.map((cap) => (
              <div
                key={cap.key}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{cap.label}</span>
                    <span className="text-[10px] font-mono-tech uppercase bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                      {cap.category}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">{cap.detail}</p>
                  {cap.blockerReason && (
                    <p className="text-xs text-amber-700 mt-1">Blocker: {cap.blockerReason}</p>
                  )}
                </div>
                <StatusBadge status={cap.status} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: BUYER ONBOARDING */}
      {activeTab === "buyer" && (
        <div className="space-y-6">
          {!buyerBilling ? (
            <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">
              Sign in as Buyer or Admin to inspect customer onboarding and saved payment methods.
            </div>
          ) : (
            <>
              <div className="bg-white rounded-xl border border-slate-200 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    {buyerBilling.organisation.name}
                  </div>
                  <div className="text-xs font-mono-tech text-slate-500 mt-0.5">
                    Stripe Customer ID:{" "}
                    {buyerBilling.organisation.stripeCustomerId || "Will provision on first action"}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={pmTokenInput}
                    onChange={(e) => setPmTokenInput(e.target.value)}
                    placeholder="Stripe Test PM (e.g. pm_card_visa)"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono-tech"
                  />
                  <button
                    type="button"
                    onClick={() => void saveBuyerTestMethod()}
                    disabled={busy !== null}
                    className="rounded-lg bg-[#635BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5249f5]"
                  >
                    Attach Test Payment Method
                  </button>
                  <button
                    type="button"
                    onClick={() => void openBillingPortal()}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Billing Portal <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Saved Payment Methods ({buyerBilling.paymentMethods.length})
                  </h3>
                  {buyerBilling.paymentMethods.length === 0 ? (
                    <div className="text-xs text-slate-500">No payment methods stored yet.</div>
                  ) : (
                    buyerBilling.paymentMethods.map((pm) => (
                      <div
                        key={pm.id}
                        className="rounded-lg border border-slate-100 bg-slate-50 p-3 flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-semibold text-slate-900">
                            {(pm.brand || "card").toUpperCase()} •••• {pm.last4 || "4242"}
                          </div>
                          <div className="text-slate-500 font-mono-tech">
                            {pm.stripePaymentMethodId} · Exp {pm.expMonth}/{pm.expYear}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {pm.isDefault && <StatusBadge status="ACTIVE" />}
                          <StatusBadge status={pm.status} />
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Live Stripe Customer PaymentIntents
                  </h3>
                  {buyerBilling.stripePaymentHistory.length === 0 ? (
                    <div className="text-xs text-slate-500">No live Stripe PaymentIntents found for customer yet.</div>
                  ) : (
                    buyerBilling.stripePaymentHistory.map((pi) => (
                      <div
                        key={pi.id}
                        className="rounded-lg border border-slate-100 bg-slate-50 p-3 flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-mono-tech font-semibold text-slate-900">{pi.id}</div>
                          <div className="text-slate-500">{formatTimestamp(pi.createdAt)}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-mono-tech font-semibold">
                            {formatUsdMinor(pi.amountMinor)}
                          </div>
                          <StatusBadge status={pi.status} />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: CONNECT & CROSS-BORDER */}
      {activeTab === "connect" && connectReadiness && (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-indigo-50 flex items-center justify-center">
                <Wallet className="h-5 w-5 text-[#635BFF]" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  {connectReadiness.organisation.name}
                </div>
                <div className="text-xs font-mono-tech text-slate-500">
                  Connect Account:{" "}
                  {connectReadiness.organisation.stripeConnectAccountId || "Not provisioned"} · Status:{" "}
                  {connectReadiness.organisation.connectStatus}
                </div>
              </div>
            </div>

            {(actor?.role === "VENDOR" || actor?.role === "ADMIN") && (
              <div className="flex items-center gap-2">
                <select
                  value={connectCountry}
                  onChange={(e) => setConnectCountry(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs bg-white"
                >
                  <option value="US">United States (US)</option>
                  <option value="GB">United Kingdom (GB)</option>
                  <option value="CA">Canada (CA)</option>
                  <option value="DE">Germany (EEA - DE)</option>
                  <option value="CH">Switzerland (CH)</option>
                  <option value="IN">India (Outside Corridor Test)</option>
                </select>
                <button
                  type="button"
                  onClick={() => void triggerConnectOnboarding(false)}
                  disabled={busy !== null}
                  className="rounded-lg bg-[#635BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5249f5]"
                >
                  Create / Resume Connect AccountLink
                </button>
              </div>
            )}
          </div>

          {!connectReadiness.platformCapabilities.connectEnabled && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              <strong>Platform Connect Capability Blocker:</strong>{" "}
              {connectReadiness.platformCapabilities.connectBlocker ||
                "Stripe Connect is not activated on the configured test account."}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-lg border border-slate-200 p-4 space-y-1.5">
              <div className="font-semibold text-slate-900">Cross-Border Transfer Corridor</div>
              <div>
                Mode: <strong className="font-mono-tech">{connectReadiness.crossBorderEligibility.mode}</strong>
              </div>
              <div>Eligible: {connectReadiness.crossBorderEligibility.eligible ? "Yes" : "No"}</div>
              {connectReadiness.crossBorderEligibility.blockerReason && (
                <div className="text-amber-700">
                  {connectReadiness.crossBorderEligibility.blockerReason}
                </div>
              )}
              {connectReadiness.crossBorderEligibility.warnings.map((w, i) => (
                <div key={i} className="text-slate-600">
                  • {w}
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-slate-200 p-4 space-y-1.5">
              <div className="font-semibold text-slate-900">Connected Account Capabilities</div>
              <div>
                Charges Enabled:{" "}
                <strong>{connectReadiness.onboarding?.chargesEnabled ? "Yes" : "No"}</strong>
              </div>
              <div>
                Payouts Enabled:{" "}
                <strong>{connectReadiness.onboarding?.payoutsEnabled ? "Yes" : "No"}</strong>
              </div>
              <div>
                Transfers Capability:{" "}
                <strong className="font-mono-tech">
                  {connectReadiness.onboarding?.transfersCapability ?? "inactive"}
                </strong>
              </div>
              <div>
                Requirements Due:{" "}
                {connectReadiness.onboarding?.requirementsCurrentlyDue?.length
                  ? connectReadiness.onboarding.requirementsCurrentlyDue.join(", ")
                  : "None"}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: BALANCE & RECONCILIATION */}
      {activeTab === "reconciliation" && reconciliation && (
        <div className="space-y-5">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void syncReconciliation()}
              disabled={busy !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5249f5]"
            >
              {busy === "RECON" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Sync Live BalanceTransactions
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Gross Charges</div>
              <div className="text-lg font-bold font-mono-tech text-slate-900 mt-1">
                {formatUsdMinor(reconciliation.grossChargesMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Stripe Fees (Actual)</div>
              <div className="text-lg font-bold font-mono-tech text-amber-700 mt-1">
                {formatUsdMinor(reconciliation.stripeProcessingFeesMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Net Provider Funds</div>
              <div className="text-lg font-bold font-mono-tech text-emerald-700 mt-1">
                {formatUsdMinor(reconciliation.netChargesMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Transfers Out</div>
              <div className="text-lg font-bold font-mono-tech text-slate-900 mt-1">
                {formatUsdMinor(reconciliation.transfersOutMinor)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="text-[11px] uppercase text-slate-500">Platform SaaS Fees</div>
              <div className="text-lg font-bold font-mono-tech text-[#635BFF] mt-1">
                {formatUsdMinor(reconciliation.platformRevenueMinor)}
              </div>
            </div>
          </div>

          {reconciliation.exceptions.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-1.5 text-xs text-amber-900">
              <div className="font-semibold">
                Reconciliation Exceptions ({reconciliation.exceptions.length})
              </div>
              {reconciliation.exceptions.map((ex, i) => (
                <div key={i}>
                  • [{ex.entityType} {ex.entityId}] {ex.message}
                </div>
              ))}
            </div>
          )}

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3 text-left">Balance Txn</th>
                  <th className="px-4 py-3 text-left">Type / Source</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Fee</th>
                  <th className="px-4 py-3 text-right">Net</th>
                  <th className="px-4 py-3 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reconciliation.transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="px-4 py-3 font-mono-tech font-semibold text-slate-900">
                      {tx.id}
                    </td>
                    <td className="px-4 py-3">
                      <span className="uppercase font-medium">{tx.type}</span>
                      <div className="text-[11px] font-mono-tech text-slate-500 truncate max-w-xs">
                        {tx.sourceStripeId}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tech">
                      {formatUsdMinor(tx.amountMinor)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tech text-amber-700">
                      {formatUsdMinor(tx.feeMinor)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono-tech text-emerald-700 font-semibold">
                      {formatUsdMinor(tx.netMinor)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={tx.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: DISPUTES & PLATFORM SAAS */}
      {activeTab === "disputes_saas" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Stripe Payment Disputes */}
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-[#635BFF]" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Stripe Payment Disputes &amp; Evidence Packets
                </h3>
              </div>
              <span className="text-xs font-mono-tech text-slate-500">
                {disputes.length} dispute(s)
              </span>
            </div>
            {disputes.length === 0 ? (
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-4 text-xs text-slate-600">
                No Stripe chargebacks or payment disputes on this test account. When a dispute
                webhook arrives, ProofLedger automatically builds a SHA-256 PBW evidence packet
                (never leaking private reference answers).
              </div>
            ) : (
              disputes.map((d) => (
                <div
                  key={d.id}
                  className="rounded-lg border border-slate-200 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex justify-between font-mono-tech font-semibold">
                    <span>{d.stripeDisputeId}</span>
                    <span>{formatUsdMinor(d.amountMinor)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-slate-600">Reason: {d.reason}</span>
                    <StatusBadge status={d.status} />
                  </div>
                  {d.evidencePacketHash && (
                    <div className="font-mono-tech text-[11px] text-slate-500">
                      Evidence Dossier Hash: {shortHash(d.evidencePacketHash)}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* ProofLedger SaaS Metering */}
          {platformBilling && (
            <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  ProofLedger Platform SaaS Billing (Separate from Vendor Payouts)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Metered SaaS revenue billed to Buyer workspaces per verified task / audited invoice
                  / settlement plan run.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(["STARTER", "GROWTH", "ENTERPRISE"] as const).map((tier) => {
                  const cfg = platformBilling.catalog[tier];
                  const active = platformBilling.subscription?.planTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => void subscribePlatformTier(tier)}
                      disabled={busy !== null}
                      className={`text-left rounded-lg border p-3 text-xs ${
                        active
                          ? "border-[#635BFF] bg-indigo-50/50"
                          : "border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <div className="font-semibold text-slate-900">{tier}</div>
                      <div className="font-mono-tech text-[#635BFF] mt-0.5">
                        {formatUsdMinor(cfg.unitPriceMinor)}/unit
                      </div>
                    </button>
                  );
                })}
              </div>

              {platformBilling.subscription && (
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span>
                      Tier: <strong>{platformBilling.subscription.planTier}</strong>
                    </span>
                    <StatusBadge status={platformBilling.subscription.status} />
                  </div>
                  <div className="font-mono-tech text-slate-500">
                    Sub: {platformBilling.subscription.stripeSubscriptionId || "n/a"} · Meter:{" "}
                    {platformBilling.subscription.stripeMeterId || "n/a"}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={usageRefId}
                      onChange={(e) => setUsageRefId(e.target.value)}
                      className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-mono-tech"
                    />
                    <button
                      type="button"
                      onClick={() => void reportSamplePlatformUsage()}
                      disabled={busy !== null}
                      className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      Record 10 Audited Units
                    </button>
                  </div>
                  <div className="text-slate-600">
                    Reported Units:{" "}
                    <strong className="font-mono-tech">
                      {platformBilling.usageSummary.totalReportedUnits}
                    </strong>{" "}
                    · Est. SaaS Charge:{" "}
                    <strong className="font-mono-tech">
                      {formatUsdMinor(platformBilling.usageSummary.estimatedSaasChargeMinor)}
                    </strong>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
