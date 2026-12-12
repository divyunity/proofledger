"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Handshake, Milestone, Plus } from "lucide-react";
import { useSession } from "@/components/session-context";
import { StatusBadge } from "@/components/ui/badges";
import type {
  ContractMilestone,
  ContractNegotiationEvent,
  ContractV2Metadata,
} from "@/lib/types/v2";
import { formatTimestamp, formatUsdMinor } from "@/lib/utils";

export function ContractNegotiationPanel({
  contractId,
  onUpdated,
}: {
  contractId: string;
  onUpdated?: () => Promise<void>;
}) {
  const { actor } = useSession();
  const [metadata, setMetadata] = useState<ContractV2Metadata | null>(null);
  const [events, setEvents] = useState<ContractNegotiationEvent[]>([]);
  const [milestones, setMilestones] = useState<ContractMilestone[]>([]);
  const [action, setAction] = useState<"ACCEPT" | "COUNTER" | "AMEND" | "REJECT">("ACCEPT");
  const [message, setMessage] = useState("");
  const [proposedQty, setProposedQty] = useState("");
  const [proposedUnitPrice, setProposedUnitPrice] = useState("");

  const [mTitle, setMTitle] = useState("");
  const [mQty, setMQty] = useState(50);
  const [mAmt, setMAmt] = useState(1000);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const loadPanel = useCallback(async () => {
    const [nRes, mRes] = await Promise.all([
      fetch(`/api/contracts/${contractId}/negotiate`, { cache: "no-store" }),
      fetch(`/api/contracts/${contractId}/milestones`, { cache: "no-store" }),
    ]);
    if (nRes.ok) {
      const nJson = await nRes.json();
      setMetadata(nJson.metadata ?? null);
      setEvents(nJson.events ?? []);
    }
    if (mRes.ok) {
      const mJson = await mRes.json();
      setMilestones(mJson.milestones ?? []);
    }
  }, [contractId]);

  useEffect(() => {
    let active = true;
    async function init() {
      const [nRes, mRes] = await Promise.all([
        fetch(`/api/contracts/${contractId}/negotiate`, { cache: "no-store" }),
        fetch(`/api/contracts/${contractId}/milestones`, { cache: "no-store" }),
      ]);
      if (!active) return;
      if (nRes.ok) {
        const nJson = await nRes.json();
        setMetadata(nJson.metadata ?? null);
        setEvents(nJson.events ?? []);
      }
      if (mRes.ok) {
        const mJson = await mRes.json();
        setMilestones(mJson.milestones ?? []);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [contractId]);

  async function submitNegotiation(e: React.FormEvent) {
    e.preventDefault();
    setBusy("neg");
    setFeedback(null);
    try {
      const proposedTerms =
        (action === "COUNTER" || action === "AMEND") &&
        (proposedQty.trim() !== "" || proposedUnitPrice.trim() !== "")
          ? {
              ...(proposedQty.trim() !== "" ? { orderedQuantity: Number(proposedQty) } : {}),
              ...(proposedUnitPrice.trim() !== ""
                ? { unitPriceMinor: Number(proposedUnitPrice) }
                : {}),
            }
          : undefined;
      const res = await fetch(`/api/contracts/${contractId}/negotiate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, message, proposedTerms }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error?.message || "Negotiation failed." });
        return;
      }
      setMessage("");
      setProposedQty("");
      setProposedUnitPrice("");
      setFeedback({ type: "ok", text: `Recorded negotiation action: ${action}.` });
      await loadPanel();
      if (onUpdated) await onUpdated();
    } finally {
      setBusy(null);
    }
  }

  async function addMilestone(e: React.FormEvent) {
    e.preventDefault();
    setBusy("milestone");
    setFeedback(null);
    try {
      const res = await fetch(`/api/contracts/${contractId}/milestones`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: mTitle,
          targetQuantity: Number(mQty),
          amountMinor: Number(mAmt),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setFeedback({ type: "err", text: json?.error?.message || "Milestone failed." });
        return;
      }
      setMTitle("");
      setFeedback({ type: "ok", text: `Added milestone "${json.milestone.title}".` });
      await loadPanel();
    } finally {
      setBusy(null);
    }
  }

  const canNegotiate = actor?.role === "BUYER" || actor?.role === "VENDOR";

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Handshake className="h-4 w-4 text-[#635BFF]" />
          Commercial Terms, Negotiation &amp; Milestones
        </div>
        {metadata && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono-tech rounded bg-slate-100 px-2 py-0.5 text-slate-700">
              {metadata.pricingModel} · {metadata.billingCadence}
            </span>
            <span className="font-mono-tech rounded bg-indigo-50 px-2 py-0.5 text-indigo-700">
              Adapter: {metadata.adapterType}
            </span>
            <StatusBadge status={metadata.negotiationStatus} />
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            feedback.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {canNegotiate && metadata?.negotiationStatus !== "REJECTED" && (
        <form onSubmit={submitNegotiation} className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              value={action}
              onChange={(e) =>
                setAction(e.target.value as "ACCEPT" | "COUNTER" | "AMEND" | "REJECT")
              }
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
            >
              <option value="ACCEPT">ACCEPT</option>
              <option value="COUNTER">COUNTER</option>
              <option value="AMEND">AMEND</option>
              <option value="REJECT">REJECT</option>
            </select>
            <input
              required
              minLength={2}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Terms note, SLA acceptance, or amendment justification…"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={busy !== null}
              className="rounded-lg bg-[#635BFF] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#5249f5]"
            >
              {busy === "neg" ? "Saving…" : "Submit Action"}
            </button>
          </div>
          {(action === "COUNTER" || action === "AMEND") && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="number"
                min={1}
                value={proposedQty}
                onChange={(e) => setProposedQty(e.target.value)}
                placeholder="Optional revised ordered quantity"
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-mono-tech"
              />
              <input
                type="number"
                min={1}
                value={proposedUnitPrice}
                onChange={(e) => setProposedUnitPrice(e.target.value)}
                placeholder="Optional revised unit price (cents)"
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-mono-tech"
              />
            </div>
          )}
        </form>
      )}

      {events.length > 0 && (
        <div className="space-y-2 border-t border-slate-100 pt-3">
          <div className="text-xs font-semibold text-slate-600">
            Negotiation Audit Trail ({events.length})
          </div>
          <div className="space-y-1.5 max-h-44 overflow-y-auto text-xs">
            {events.map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-2 rounded bg-slate-50 px-3 py-2"
              >
                <div>
                  <span className="font-semibold text-slate-800">
                    {ev.actorRole} · {ev.action}
                  </span>
                  <span className="text-slate-600 ml-2">{ev.message}</span>
                </div>
                <span className="font-mono-tech text-[10px] text-slate-400 shrink-0">
                  {formatTimestamp(ev.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Milestones */}
      <div className="space-y-3 border-t border-slate-100 pt-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Milestone className="h-3.5 w-3.5 text-[#635BFF]" />
          Delivery Milestones ({milestones.length})
        </div>

        {milestones.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {milestones.map((m) => (
              <div
                key={m.id}
                className="rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between"
              >
                <div>
                  <div className="font-medium text-slate-900">{m.title}</div>
                  <div className="font-mono-tech text-[11px] text-slate-500">
                    {m.targetQuantity} units · {formatUsdMinor(m.amountMinor)}
                  </div>
                </div>
                <StatusBadge status={m.status} />
              </div>
            ))}
          </div>
        )}

        {actor?.role === "BUYER" && (
          <form onSubmit={addMilestone} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              required
              minLength={2}
              value={mTitle}
              onChange={(e) => setMTitle(e.target.value)}
              placeholder="Milestone title (e.g. Phase 1 Tranche)"
              className="sm:col-span-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
            />
            <input
              required
              type="number"
              min={1}
              value={mQty}
              onChange={(e) => setMQty(Number(e.target.value))}
              placeholder="Qty"
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono-tech"
            />
            <div className="flex gap-2">
              <input
                required
                type="number"
                min={50}
                value={mAmt}
                onChange={(e) => setMAmt(Number(e.target.value))}
                placeholder="Cents"
                className="w-24 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono-tech"
              />
              <button
                type="submit"
                disabled={busy !== null}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                <Plus className="h-3 w-3" /> Add
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
