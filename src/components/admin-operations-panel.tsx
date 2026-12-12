"use client";

import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Mail, Settings2, ShieldAlert, Users } from "lucide-react";
import { StatusBadge } from "@/components/ui/badges";
import type {
  AuthUserProfile,
  ConnectTransferPayoutRecord,
  DisputeRecord,
  EmailOutboxRecord,
  OrganisationProfile,
  RefundOrAdjustmentRecord,
  SecurityEventRecord,
  StripeInvoiceRecord,
} from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

interface AdminUsersPayload {
  users: AuthUserProfile[];
  organisations: OrganisationProfile[];
  securityEvents: SecurityEventRecord[];
  emailOutbox: EmailOutboxRecord[];
  systemConfig: Array<{ key: string; value: unknown; updatedBy: string | null; updatedAt: string }>;
  invoices: StripeInvoiceRecord[];
  refundsAndAdjustments: RefundOrAdjustmentRecord[];
  connectTransfers: ConnectTransferPayoutRecord[];
  disputes: DisputeRecord[];
}

export function AdminOperationsPanel() {
  const [payload, setPayload] = useState<AdminUsersPayload | null>(null);
  const [tab, setTab] = useState<
    "users" | "orgs" | "financials" | "security" | "outbox" | "config"
  >("users");
  const [cfgKey, setCfgKey] = useState("platform_defaults");
  const [cfgJson, setCfgJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadAdminOps = useCallback(async () => {
    const res = await fetch("/api/admin/users", { cache: "no-store" });
    if (res.ok) {
      const json: AdminUsersPayload = await res.json();
      setPayload(json);
      if (json.systemConfig[0]) {
        setCfgKey(json.systemConfig[0].key);
        setCfgJson(JSON.stringify(json.systemConfig[0].value, null, 2));
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      const res = await fetch("/api/admin/users", { cache: "no-store" });
      if (res.ok && active) {
        const json: AdminUsersPayload = await res.json();
        setPayload(json);
        if (json.systemConfig[0]) {
          setCfgKey(json.systemConfig[0].key);
          setCfgJson(JSON.stringify(json.systemConfig[0].value, null, 2));
        }
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  async function runAction(body: Record<string, unknown>) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Admin action failed." });
        return;
      }
      setMsg({ type: "ok", text: `Executed ${String(body.action)} cleanly.` });
      await loadAdminOps();
    } finally {
      setBusy(false);
    }
  }

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    try {
      const parsed = JSON.parse(cfgJson);
      await runAction({ action: "update_config", key: cfgKey, value: parsed });
    } catch {
      setMsg({ type: "err", text: "System config value must be valid JSON." });
    }
  }

  if (!payload) return null;

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Users className="h-4 w-4 text-[#635BFF]" />
          Platform Operations &amp; Administration
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[
            ["users", `Users (${payload.users.length})`],
            ["orgs", `Orgs (${payload.organisations.length})`],
            [
              "financials",
              `Invoices/Refunds/Connect (${payload.invoices.length + payload.refundsAndAdjustments.length + payload.connectTransfers.length})`,
            ],
            ["security", `Security (${payload.securityEvents.length})`],
            ["outbox", `Email Outbox (${payload.emailOutbox.length})`],
            ["config", "System Config"],
          ].map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k as typeof tab)}
              className={`rounded-lg px-3 py-1 font-medium border ${
                tab === k
                  ? "bg-[#635BFF] text-white border-[#635BFF]"
                  : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {msg && (
        <div
          className={`mx-5 mt-4 rounded-lg border px-3 py-2 text-xs ${
            msg.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-red-50 border-red-200 text-red-900"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="p-5 text-xs">
        {tab === "users" && (
          <div className="divide-y divide-slate-100">
            {payload.users.map((u) => (
              <div key={u.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">
                    {u.displayName}{" "}
                    <span className="font-mono-tech text-slate-500 font-normal">
                      ({u.email})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {u.role} · Org {u.organisationId} ·{" "}
                    {u.emailVerifiedAt ? "Verified Email" : "Email Pending"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={u.status} />
                  {u.status === "ACTIVE" ? (
                    <button
                      disabled={busy}
                      onClick={() => runAction({ action: "suspend_user", userId: u.id })}
                      className="rounded border border-red-200 px-2.5 py-1 text-red-700 hover:bg-red-50"
                    >
                      Suspend
                    </button>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() => runAction({ action: "reactivate_user", userId: u.id })}
                      className="rounded border border-emerald-200 px-2.5 py-1 text-emerald-700 hover:bg-emerald-50"
                    >
                      Reactivate
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "orgs" && (
          <div className="divide-y divide-slate-100">
            {payload.organisations.map((o) => (
              <div key={o.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">{o.name}</div>
                  <div className="font-mono-tech text-[11px] text-slate-500">
                    {o.id} · {o.kind} · Connect {o.connectStatus} ·{" "}
                    {o.isDemoWorkspace ? "Demo Workspace" : "Real Workspace"}
                  </div>
                </div>
                <button
                  disabled={busy}
                  onClick={() =>
                    runAction({
                      action: o.isSuspended ? "reactivate_org" : "suspend_org",
                      organisationId: o.id,
                    })
                  }
                  className="rounded border border-slate-200 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
                >
                  {o.isSuspended ? "Reactivate Org" : "Suspend Org"}
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === "financials" && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <div className="font-semibold text-slate-800">
                Invoices ({payload.invoices.length})
              </div>
              {payload.invoices.map((i) => (
                <div key={i.id} className="font-mono-tech text-[11px]">
                  {i.stripeInvoiceId} · {formatUsdMinor(i.amountDueMinor)} · {i.status}
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <div className="font-semibold text-slate-800">
                Refunds &amp; Adjustments ({payload.refundsAndAdjustments.length})
              </div>
              {payload.refundsAndAdjustments.map((r) => (
                <div key={r.id} className="font-mono-tech text-[11px]">
                  {r.kind} {formatUsdMinor(r.amountMinor)} · {r.status}
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <div className="font-semibold text-slate-800">
                Disputes ({payload.disputes.length}) / Connect (
                {payload.connectTransfers.length})
              </div>
              {payload.disputes.map((d) => (
                <div key={d.id} className="font-mono-tech text-[11px]">
                  {d.id} · {d.status} · {d.reasonCode}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "security" && (
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {payload.securityEvents.map((ev) => (
              <div key={ev.id} className="py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  <span className="font-mono-tech font-medium">{ev.eventType}</span>
                  <span className="text-slate-500">user={ev.userId || "anon"}</span>
                </div>
                <span className="font-mono-tech text-[11px] text-slate-400">
                  {ev.severity} · {formatTimestamp(ev.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}

        {tab === "outbox" && (
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {payload.emailOutbox.length === 0 ? (
              <div className="text-slate-400">No transactional emails queued yet.</div>
            ) : (
              payload.emailOutbox.map((m) => (
                <div key={m.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mail className="h-3.5 w-3.5 text-[#635BFF]" />
                    <span className="font-medium text-slate-800">{m.recipientEmail}</span>
                    <span className="text-slate-500">{m.templateKey}</span>
                  </div>
                  <StatusBadge status={m.status} />
                </div>
              ))
            )}
          </div>
        )}

        {tab === "config" && (
          <form onSubmit={saveConfig} className="space-y-3">
            <div className="flex items-center gap-2 font-semibold text-slate-800">
              <Settings2 className="h-4 w-4 text-[#635BFF]" />
              Configuration Key:{" "}
              <input
                value={cfgKey}
                onChange={(e) => setCfgKey(e.target.value)}
                className="rounded border border-slate-200 px-2 py-1 font-mono-tech text-xs"
              />
            </div>
            <textarea
              rows={6}
              value={cfgJson}
              onChange={(e) => setCfgJson(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-3 font-mono-tech text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Save Configuration
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
