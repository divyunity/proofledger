"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Download, Loader2, ShieldCheck } from "lucide-react";
import { ContractContextHeader } from "@/components/contract-context-header";
import { useSession } from "@/components/session-context";
import type { AuditEventRecord, ContractRecord } from "@/lib/types/domain";
import { formatTimestamp, shortHash } from "@/lib/utils";

interface IntegrityReport {
  contractId: string;
  valid: boolean;
  checkedAt: string;
  checks: Array<{ name: string; passed: boolean; details: string }>;
  mismatches: string[];
  tamperEvidentDisclosure: string;
}

export default function EvidenceLedgerPage() {
  const params = useParams<{ id: string }>();
  const { actor } = useSession();

  const [contract, setContract] = useState<ContractRecord | null>(null);
  const [verifiedValueMinor, setVerifiedValueMinor] = useState(0);
  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor || !params.id) return;
      try {
        const [cRes, aRes] = await Promise.all([
          fetch(`/api/contracts/${params.id}`, { cache: "no-store" }),
          fetch(`/api/contracts/${params.id}/audit`, { cache: "no-store" }),
        ]);
        if (!active) return;
        if (cRes.ok) {
          const cJson = await cRes.json();
          setContract(cJson.contract);
          setVerifiedValueMinor(cJson.summary?.verifiedValueMinor ?? 0);
        }
        if (aRes.ok) {
          const aJson = await aRes.json();
          setEvents(aJson.events ?? []);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, params.id]);

  async function runIntegrityCheck() {
    setVerifying(true);
    try {
      const res = await fetch(`/api/contracts/${params.id}/audit/verify`, {
        cache: "no-store",
      });
      if (res.ok) {
        setIntegrity(await res.json());
      }
    } finally {
      setVerifying(false);
    }
  }

  function exportAuditManifest() {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            contractId: contract?.id,
            exportedAt: new Date().toISOString(),
            tamperEvidentNotice:
              "Hash-linked audit events provide tamper-evidence at the application layer.",
            integrity,
            events,
          },
          null,
          2
        ),
      ],
      { type: "application/json" }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `proofledger-${contract?.id}-audit-manifest.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !contract) {
    return <div className="p-8 text-sm text-slate-500">Loading evidence ledger…</div>;
  }
  if (!contract) {
    return (
      <div className="p-6 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        Contract unavailable.
      </div>
    );
  }

  return (
    <div>
      <ContractContextHeader
        contract={contract}
        verifiedValueMinor={verifiedValueMinor}
      />

      <div className="space-y-6">
        {/* Integrity Verification Banner */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#635BFF]" />
                Cryptographic Evidence Integrity &amp; Audit Chain
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Hash-linked audit events and SHA-256 evidence digests provide
                application-level tamper-evidence (not absolute immutability against
                privileged database operators).
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={exportAuditManifest}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export Manifest
              </button>
              <button
                disabled={verifying}
                onClick={runIntegrityCheck}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
              >
                {verifying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Verify Full Integrity
              </button>
            </div>
          </div>

          {integrity && (
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                integrity.valid
                  ? "bg-emerald-50/70 border-emerald-200"
                  : "bg-red-50 border-red-200"
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold">
                {integrity.valid ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    <span className="text-emerald-900">
                      All {integrity.checks.length} cryptographic evidence layers verified
                    </span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-4 w-4 text-red-600" />
                    <span className="text-red-900">
                      Integrity mismatch detected ({integrity.mismatches.length} issue(s))
                    </span>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {integrity.checks.map((c) => (
                  <div
                    key={c.name}
                    className="rounded-lg bg-white border border-slate-200 px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="font-medium text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{c.details}</div>
                    </div>
                    <span
                      className={`text-[11px] font-semibold ${
                        c.passed ? "text-emerald-600" : "text-red-600"
                      }`}
                    >
                      {c.passed ? "PASS" : "FAIL"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Hash-Chained Audit Timeline */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="text-sm font-semibold text-slate-900">
              Append-Only Audit Trail ({events.length} events)
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {events.map((ev) => (
              <div key={ev.id} className="p-4 hover:bg-slate-50/70 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono-tech text-xs font-semibold rounded bg-slate-900 text-white px-2 py-0.5">
                      #{ev.sequenceNo}
                    </span>
                    <span className="text-xs font-semibold text-slate-900">
                      {ev.eventType}
                    </span>
                    <span className="text-[11px] rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                      {ev.actorRole} · {ev.actorId}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {formatTimestamp(ev.createdAt)}
                  </span>
                </div>

                <div className="font-mono-tech text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                  <span>prev: {shortHash(ev.previousHash, 10)}</span>
                  <span>hash: {shortHash(ev.eventHash, 10)}</span>
                </div>

                <pre className="rounded bg-slate-50 border border-slate-100 p-2.5 font-mono-tech text-[11px] text-slate-700 overflow-x-auto">
                  {JSON.stringify(ev.payload, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
