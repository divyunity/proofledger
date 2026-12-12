"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, LogIn } from "lucide-react";
import { useSession } from "@/components/session-context";

export default function LoginPage() {
  const router = useRouter();
  const { refreshSession } = useSession();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotMsg, setForgotMsg] = useState<string | null>(null);
  const [forgotBusy, setForgotBusy] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Invalid email or password.");
        return;
      }
      await refreshSession();
      const role = json?.actor?.role;
      if (role === "VENDOR") router.push("/vendor");
      else if (role === "REVIEWER") router.push("/reviewer");
      else if (role === "ADMIN") router.push("/admin");
      else router.push("/buyer");
    } finally {
      setBusy(false);
    }
  }

  async function handleForgot(e: React.FormEvent) {
    e.preventDefault();
    setForgotBusy(true);
    setForgotMsg(null);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: forgotEmail }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setForgotMsg(json?.error?.message || "Unable to enqueue reset email.");
        return;
      }
      setForgotMsg(
        `Reset queued (${json.outboxStatus ?? "QUEUED"}). Check your inbox or visit /reset-password if you have a reset token.`
      );
    } finally {
      setForgotBusy(false);
    }
  }

  return (
    <div className="max-w-md mx-auto mt-8 space-y-6">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-[#635BFF] text-white flex items-center justify-center">
            <LogIn className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-900">Sign in to ProofLedger</h1>
            <p className="text-xs text-slate-500">
              Access your Buyer, Vendor, Reviewer, or Admin workspace.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Work Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Password
            </label>
            <input
              id="login-password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <div className="flex items-center justify-between pt-3 border-t border-slate-100 text-xs">
          <button
            type="button"
            onClick={() => setForgotOpen((v) => !v)}
            className="text-slate-600 hover:text-[#635BFF] font-medium"
          >
            Forgot password?
          </button>
          <Link href="/register" className="text-[#635BFF] font-medium hover:underline">
            Create an account →
          </Link>
        </div>

        {forgotOpen && (
          <form
            onSubmit={handleForgot}
            className="pt-4 border-t border-slate-100 space-y-3"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <KeyRound className="h-3.5 w-3.5 text-[#635BFF]" />
              Request Password Reset
            </div>
            <div className="flex gap-2">
              <input
                type="email"
                required
                value={forgotEmail}
                onChange={(e) => setForgotEmail(e.target.value)}
                placeholder="Account email"
                className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              />
              <button
                type="submit"
                disabled={forgotBusy}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                {forgotBusy ? "Sending…" : "Send"}
              </button>
            </div>
            {forgotMsg && (
              <p className="text-xs text-slate-600 bg-slate-50 rounded p-2 border border-slate-200">
                {forgotMsg}
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
