"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, MailCheck } from "lucide-react";
import { useSession } from "@/components/session-context";

function VerifyEmailInner() {
  const params = useSearchParams();
  const { refreshSession } = useSession();

  const [token, setToken] = useState(params.get("token") || "");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  async function submitToken(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setStatus({
          type: "err",
          text: json?.error?.message || "Invalid or expired verification token.",
        });
        return;
      }
      await refreshSession();
      setStatus({ type: "ok", text: "Email verified successfully." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-md mx-auto mt-10 bg-white rounded-xl border border-slate-200 p-6 space-y-4">
      <div className="flex items-center gap-2.5">
        <MailCheck className="h-5 w-5 text-[#635BFF]" />
        <h1 className="text-lg font-semibold text-slate-900">Verify Email Address</h1>
      </div>

      {status && (
        <div
          className={`rounded-lg px-3 py-2 text-xs border ${
            status.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {status.text}
        </div>
      )}

      <form onSubmit={submitToken} className="space-y-3">
        <label className="block text-xs font-medium text-slate-700">
          Verification Token
        </label>
        <input
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Paste verification token"
          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
        />
        <button
          type="submit"
          disabled={busy}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {busy ? "Verifying…" : "Verify Email"}
        </button>
      </form>

      <div className="text-xs text-right">
        <Link href="/login" className="text-[#635BFF] hover:underline">
          Back to sign in →
        </Link>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-slate-500">Loading…</div>}>
      <VerifyEmailInner />
    </Suspense>
  );
}
