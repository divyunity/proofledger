"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Loader2, Receipt, RotateCcw, Send, Wallet } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { ContractRecord, SettlementRecord } from "@/lib/types/domain";
import type {
  BillingUsageReportRecord,
  ContractV2Metadata,
  RefundOrAdjustmentRecord,
  StripeInvoiceRecord,
} from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

export function SettlementV2Panel({
  contract,
  settlements,
  onChanged,
}: {
  contract: ContractRecord;
  settlements: SettlementRecord[];
  onChanged: () => Promise<void>;
}) {
  const { actor } = useSession();
  const [meta, setMeta] = useState<ContractV2Metadata | null>(null);
  const [usageReports, setUsageReports] = useState<BillingUsageReportRecord[]>([]);
  const [invoices, setInvoices] = useState<StripeInvoiceRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundOrAdjustmentRecord[]>([]);

  const [refundKind, setRefundKind] = useState<"REFUND" | "CREDIT_ADJUSTMENT" | "DEBIT_ADJUSTMENT">("REFUND");
  const [refundSettlementId, setRefundSettlementId] = useState("");
  const [refundAmountMinor, setRefundAmountMinor] = useState(100);
  const [refundReason, setRefundReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadV2Billing = useCallback(async () => {
    const [bRes, rRes] = await Promise.all([
      fetch(`/api/contracts/${contract.id}/billing`, { cache: "no-store" }),
      fetch(`/api/refunds?contractId=${contract.id}`, { cache: "no-store" }),
    ]);
    if (bRes.ok) {
      const bJson = await bRes.json();
      setMeta(bJson.metadata ?? null);
      setUsageReports(bJson.usageReports ?? []);
      setInvoices(bJson.invoices ?? []);
    }
    if (rRes.ok) {
      const rJson = await rRes.json();
      setRefunds(rJson.refundsAndAdjustments ?? []);
    }
  }, [contract.id]);

  useEffect(() => {
    let active = true;
    async function init() {
      const [bRes, rRes] = await Promise.all([
        fetch(`/api/contracts/${contract.id}/billing`, { cache: "no-store" }),
        fetch(`/api/refunds?contractId=${contract.id}`, { cache: "no-store" }),
      ]);
      if (!active) return;
      if (bRes.ok) {
        const bJson = await bRes.json();
        setMeta(bJson.metadata ?? null);
        setUsageReports(bJson.usageReports ?? []);
        setInvoices(bJson.invoices ?? []);
      }
      if (rRes.ok) {
        const rJson = await rRes.json();
        setRefunds(rJson.refundsAndAdjustments ?? []);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [contract.id]);

  async function runBillingAction(action: "provision_billing" | "report_usage" | "generate_invoice") {
    setBusy(action);
    setMsg(null);
    try {
      const res = await fetch(`/api/contracts/${contract.id}/billing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Billing action failed." });
        return;
      }
      setMsg({ type: "ok", text: `Stripe Billing ${action.replace("_", " ")} completed.` });
      await loadV2Billing();
      await onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function submitRefundOrAdjustment(e: React.FormEvent) {
    e.preventDefault();
    const targetSettlementId = refundSettlementId || settledRows[0]?.id;
    if (!targetSettlementId) {
      setMsg({ type: "err", text: "No settled settlement available." });
      return;
    }
    setBusy("refund");
    setMsg(null);
    try {
      const res = await fetch("/api/refunds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settlementId: targetSettlementId,
          kind: refundKind,
          amountMinor: Number(refundAmountMinor),
          reason: refundReason,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Refund/adjustment failed." });
        return;
      }
      setRefundReason("");
      setMsg({ type: "ok", text: `Recorded ${refundKind} (${json.record.id}).` });
      await loadV2Billing();
    } finally {
      setBusy(null);
    }
  }

  async function requestTransfer(settlementId: string) {
    setBusy(`transfer:${settlementId}`);
    setMsg(null);
    try {
      const res = await fetch("/api/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "transfer", settlementId }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Transfer attempt failed." });
        return;
      }
      setMsg({
        type: json.transfer?.status === "BLOCKED_NOT_ELIGIBLE" ? "err" : "ok",
        text: `Transfer status: ${json.transfer?.status} ${json.transfer?.errorMessage ? `(${json.transfer.errorMessage})` : ""}`,
      });
    } finally {
      setBusy(null);
    }
  }

  const settledRows = settlements.filter((s) => s.status === "SETTLED");
  const isBuyer = actor?.role === "BUYER";

  return (
    <div className="space-y-6">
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

      {/* Stripe Billing Meters & Invoices */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Receipt className="h-4 w-4 text-[#635BFF]" />
            Recurring Usage Billing &amp; Stripe Invoices
          </div>
          {meta && (
            <span className="font-mono-tech text-[11px] text-slate-500">
              Meter: {meta.stripeMeterId || "Not provisioned"} · Customer:{" "}
              {meta.stripeCustomerId || "—"}
            </span>
          )}
        </div>

        {contract.settlementMode !== "METERED_BILLING" ? (
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
            This contract settles via <strong>Stripe Manual Partial Capture</strong>. Metered
            usage billing actions are restricted to{" "}
            <code className="font-mono-tech">METERED_BILLING</code> contracts to guarantee zero
            cross-mode double billing.
          </div>
        ) : (
          isBuyer && (
            <div className="flex flex-wrap gap-2">
              <button
                disabled={busy !== null}
                onClick={() => runBillingAction("provision_billing")}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "provision_billing" ? "Provisioning…" : "1. Provision Stripe Meter"}
              </button>
              <button
                disabled={busy !== null}
                onClick={() => runBillingAction("report_usage")}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "report_usage" ? "Reporting…" : "2. Report Accepted Meter Usage"}
              </button>
              <button
                disabled={busy !== null}
                onClick={() => runBillingAction("generate_invoice")}
                className="inline-flex items-center gap-1 rounded-lg bg-[#635BFF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
              >
                {busy === "generate_invoice" && <Loader2 className="h-3 w-3 animate-spin" />}
                3. Generate &amp; Finalize Invoice
              </button>
            </div>
          )
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
            <div className="font-semibold text-slate-700 mb-1">
              Metered Usage Reports ({usageReports.length})
            </div>
            {usageReports.length === 0 ? (
              <div className="text-slate-400">No metered usage reported yet.</div>
            ) : (
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {usageReports.slice(0, 6).map((u) => (
                  <div key={u.id} className="flex justify-between font-mono-tech text-[11px]">
                    <span>{u.billableIdentity}</span>
                    <span>
                      {u.quantity} × {formatUsdMinor(u.unitPriceMinor)} ({u.status})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
            <div className="font-semibold text-slate-700 mb-1">
              Finalized Invoices ({invoices.length})
            </div>
            {invoices.length === 0 ? (
              <div className="text-slate-400">No Stripe invoices generated yet.</div>
            ) : (
              <div className="space-y-1.5">
                {invoices.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between">
                    <span className="font-mono-tech text-[11px]">
                      {inv.stripeInvoiceId} · {formatUsdMinor(inv.amountDueMinor)}
                    </span>
                    <StatusBadge status={inv.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Refunds, Adjustments & Vendor Transfers */}
      {settledRows.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <RotateCcw className="h-4 w-4 text-[#635BFF]" />
              Post-Settlement Refunds, Adjustments &amp; Connect Transfers
            </div>
            {(isBuyer || actor?.role === "ADMIN") && (
              <button
                disabled={busy !== null}
                onClick={() => requestTransfer(settledRows[0].id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Wallet className="h-3.5 w-3.5 text-[#635BFF]" />
                Transfer Vendor Payout
              </button>
            )}
          </div>

          {(isBuyer || actor?.role === "ADMIN") && (
            <form
              onSubmit={submitRefundOrAdjustment}
              className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-xs"
            >
              <select
                value={refundSettlementId || settledRows[0].id}
                onChange={(e) => setRefundSettlementId(e.target.value)}
                className="rounded-lg border border-slate-200 px-2 py-1.5 bg-white font-mono-tech"
              >
                {settledRows.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} ({formatUsdMinor(s.capturedAmountMinor)})
                  </option>
                ))}
              </select>
              <select
                value={refundKind}
                onChange={(e) =>
                  setRefundKind(
                    e.target.value as "REFUND" | "CREDIT_ADJUSTMENT" | "DEBIT_ADJUSTMENT"
                  )
                }
                className="rounded-lg border border-slate-200 px-2 py-1.5 bg-white"
              >
                <option value="REFUND">Stripe Refund</option>
                <option value="CREDIT_ADJUSTMENT">Credit Adjustment</option>
                <option value="DEBIT_ADJUSTMENT">Debit Adjustment</option>
              </select>
              <input
                required
                type="number"
                min={1}
                value={refundAmountMinor}
                onChange={(e) => setRefundAmountMinor(Number(e.target.value))}
                placeholder="Cents"
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono-tech"
              />
              <input
                required
                minLength={5}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason (min 5 chars)"
                className="rounded-lg border border-slate-200 px-2.5 py-1.5"
              />
              <button
                type="submit"
                disabled={busy !== null}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#0B1120] px-3 py-1.5 font-medium text-white hover:bg-slate-800"
              >
                <Send className="h-3 w-3" />
                Submit
              </button>
            </form>
          )}

          {refunds.length > 0 && (
            <div className="divide-y divide-slate-100 text-xs pt-2 border-t border-slate-100">
              {refunds.map((r) => (
                <div key={r.id} className="py-2 flex items-center justify-between">
                  <div>
                    <span className="font-semibold text-slate-900">
                      {r.kind} · {formatUsdMinor(r.amountMinor)}
                    </span>{" "}
                    <span className="text-slate-500">— {r.reason}</span>
                    <div className="font-mono-tech text-[10px] text-slate-400">
                      {r.stripeRefundId || r.id} · {formatTimestamp(r.createdAt)}
                    </div>
                  </div>
                  <StatusBadge status={r.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
