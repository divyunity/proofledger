"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Gavel, Loader2, MessageSquarePlus } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type { DisputeMessageRecord, DisputeRecord } from "@/lib/types/v2";
import { formatTimestamp } from "@/lib/utils";

interface DisputeItem extends DisputeRecord {
  messages: DisputeMessageRecord[];
}

export default function DisputesConsolePage() {
  const { actor, refreshNotifications } = useSession();
  const [disputes, setDisputes] = useState<DisputeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("ALL");

  const [responseDrafts, setResponseDrafts] = useState<Record<string, string>>({});
  const [resolutionDrafts, setResolutionDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadDisputes = useCallback(async () => {
    const res = await fetch("/api/disputes", { cache: "no-store" });
    if (res.ok) {
      const json = await res.json();
      setDisputes(json.disputes ?? []);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        await loadDisputes();
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, loadDisputes]);

  async function buyerRespond(disputeId: string) {
    const text = (responseDrafts[disputeId] || "").trim();
    if (text.length < 5) {
      setMsg({ type: "err", text: "Response must be at least 5 characters." });
      return;
    }
    setBusyId(disputeId);
    setMsg(null);
    try {
      const res = await fetch(`/api/disputes/${disputeId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response: text, escalateToReviewer: true }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to respond." });
        return;
      }
      setMsg({ type: "ok", text: `Buyer response sent and escalated on ${disputeId}.` });
      await loadDisputes();
      await refreshNotifications();
    } finally {
      setBusyId(null);
    }
  }

  async function resolveDispute(
    disputeId: string,
    decision: "RESOLVED_ACCEPTED" | "RESOLVED_REJECTED" | "CLOSED"
  ) {
    const resolutionSummary = (resolutionDrafts[disputeId] || "").trim();
    if (resolutionSummary.length < 5) {
      setMsg({ type: "err", text: "Resolution summary (min 5 chars) required." });
      return;
    }
    setBusyId(disputeId);
    setMsg(null);
    try {
      const res = await fetch(`/api/disputes/${disputeId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, resolutionSummary }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to resolve dispute." });
        return;
      }
      setMsg({ type: "ok", text: `Dispute ${disputeId} resolved as ${decision}.` });
      await loadDisputes();
      await refreshNotifications();
    } finally {
      setBusyId(null);
    }
  }

  const filtered = disputes.filter((d) =>
    statusFilter === "ALL" ? true : d.status === statusFilter
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Disputes &amp; Adjudication Console
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track disputed rejection receipts, buyer responses, reviewer escalations, and
            verdict resolutions.
          </p>
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium"
        >
          <option value="ALL">All Statuses</option>
          <option value="OPEN">OPEN</option>
          <option value="UNDER_REVIEW">UNDER_REVIEW</option>
          <option value="RESOLVED_ACCEPTED">RESOLVED_ACCEPTED</option>
          <option value="RESOLVED_REJECTED">RESOLVED_REJECTED</option>
        </select>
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

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">Loading disputes…</div>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          <Gavel className="h-6 w-6 text-slate-400 mx-auto mb-2" />
          No disputes match the current filter. Vendors or Buyers can open disputes on any
          verification receipt inside Verification Workspace.
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((d) => {
            const isOpen = !["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"].includes(
              d.status
            );
            return (
              <div
                key={d.id}
                className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      {d.reasonCode} ·{" "}
                      <span className="font-mono-tech text-xs text-slate-500">{d.id}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 font-mono-tech">
                      Contract {d.contractId} · Receipt {d.verificationReceiptId} · Opened{" "}
                      {formatTimestamp(d.createdAt)}
                    </div>
                  </div>
                  <StatusBadge status={d.status} />
                </div>

                <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  {d.description}
                </p>

                {d.messages.length > 0 && (
                  <div className="space-y-2 border-l-2 border-slate-200 pl-3 text-xs">
                    {d.messages.map((m) => (
                      <div key={m.id}>
                        <span className="font-semibold text-slate-800">
                          {m.authorRole}
                        </span>{" "}
                        <span className="text-slate-400 text-[11px]">
                          {formatTimestamp(m.createdAt)}
                        </span>
                        <div className="text-slate-600 mt-0.5">{m.body}</div>
                      </div>
                    ))}
                  </div>
                )}

                {isOpen && actor?.role === "BUYER" && (
                  <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row gap-2">
                    <input
                      value={responseDrafts[d.id] ?? ""}
                      onChange={(e) =>
                        setResponseDrafts((p) => ({ ...p, [d.id]: e.target.value }))
                      }
                      placeholder="Buyer response & escalate to Reviewer…"
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                    <button
                      disabled={busyId === d.id}
                      onClick={() => buyerRespond(d.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#635BFF] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5]"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                      Respond &amp; Escalate
                    </button>
                  </div>
                )}

                {isOpen && actor?.role === "REVIEWER" && (
                  <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row gap-2">
                    <input
                      value={resolutionDrafts[d.id] ?? ""}
                      onChange={(e) =>
                        setResolutionDrafts((p) => ({ ...p, [d.id]: e.target.value }))
                      }
                      placeholder="Reviewer resolution summary (mandatory)…"
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                    />
                    <button
                      disabled={busyId === d.id}
                      onClick={() => resolveDispute(d.id, "RESOLVED_ACCEPTED")}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      {busyId === d.id && <Loader2 className="h-3 w-3 animate-spin" />}
                      Uphold / Accept
                    </button>
                    <button
                      disabled={busyId === d.id}
                      onClick={() => resolveDispute(d.id, "RESOLVED_REJECTED")}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                    >
                      Reject Claim
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
