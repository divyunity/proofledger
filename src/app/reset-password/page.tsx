"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { KeyRound } from "lucide-react";

function ResetPasswordInner() {
  const params = useSearchParams();

  const [token, setToken] = useState(params.get("token") || "");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setStatus({
          type: "err",
          text: json?.error?.message || "Failed to reset password.",
        });
        return;
      }
      setStatus({
        type: "ok",
        text: "Password updated and prior active sessions revoked. You can now sign in.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-md mx-auto mt-10 bg-white rounded-xl border border-slate-200 p-6 space-y-4">
      <div className="flex items-center gap-2.5">
        <KeyRound className="h-5 w-5 text-[#635BFF]" />
        <h1 className="text-lg font-semibold text-slate-900">Reset Password</h1>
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

      <form onSubmit={submitReset} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Reset Token
          </label>
          <input
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            New Password (min 8 characters)
          </label>
          <input
            type="password"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
        >
          {busy ? "Resetting…" : "Update Password"}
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

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-slate-500">Loading…</div>}>
      <ResetPasswordInner />
    </Suspense>
  );
}
