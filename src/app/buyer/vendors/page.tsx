"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Building2, MailPlus, Plus, ShieldCheck } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { OrganisationProfile } from "@/lib/types/v2";

export default function BuyerVendorsPage() {
  const { actor } = useSession();
  const [vendors, setVendors] = useState<OrganisationProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const res = await fetch("/api/orgs?kind=VENDOR", { cache: "no-store" });
        if (res.ok && active) {
          const json = await res.json();
          setVendors(json.directory ?? []);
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

  async function inviteVendor(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/orgs/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail, role: "VENDOR" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to send invite." });
        return;
      }
      setInviteEmail("");
      setMsg({
        type: "ok",
        text: `Vendor invitation recorded (outbox status: ${json.outboxStatus ?? "QUEUED"}).`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Vendor Directory</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Inspect active annotation agencies, service capabilities, and Stripe Connect
            eligibility.
          </p>
        </div>
      </div>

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

      <form
        onSubmit={inviteVendor}
        className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center gap-3"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 shrink-0">
          <MailPlus className="h-4 w-4 text-[#635BFF]" />
          Invite Vendor Contact:
        </div>
        <input
          type="email"
          required
          value={inviteEmail}
          onChange={(e) => setInviteEmail(e.target.value)}
          placeholder="ops@annotationvendor.com"
          className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-[#635BFF] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          {busy ? "Sending…" : "Send Invitation"}
        </button>
      </form>

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">
          Loading vendor directory…
        </div>
      ) : vendors.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-sm text-slate-500">
          No registered vendor organisations found yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {vendors.map((v) => (
            <div
              key={v.id}
              className="bg-white rounded-xl border border-slate-200 p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-lg bg-slate-100 flex items-center justify-center">
                    <Building2 className="h-4 w-4 text-[#14213D]" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{v.name}</div>
                    <div className="font-mono-tech text-[11px] text-slate-500">
                      {v.id} · {v.isDemoWorkspace ? "Synthetic Demo" : "Verified Org"}
                    </div>
                  </div>
                </div>
                <StatusBadge status={v.connectStatus || "NOT_STARTED"} />
              </div>

              <p className="text-xs text-slate-600">
                {v.description || "Outsourced digital deliverables and annotation partner."}
              </p>

              <div className="flex flex-wrap gap-1.5">
                {v.serviceCapabilities.map((cap) => (
                  <span
                    key={cap}
                    className="font-mono-tech text-[10px] rounded bg-slate-100 border border-slate-200 px-2 py-0.5 text-slate-700"
                  >
                    {cap}
                  </span>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  Server-side RBAC isolated
                </span>
                <Link
                  href={`/contracts/new?vendorOrgId=${encodeURIComponent(v.id)}`}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#635BFF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5]"
                >
                  <Plus className="h-3 w-3" />
                  Create Contract
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
