"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, UserPlus } from "lucide-react";
import { useSession } from "@/components/session-context";

function RegisterFormInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialInvite = searchParams.get("invite") || "";
  const { refreshSession } = useSession();

  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"BUYER" | "VENDOR" | "REVIEWER">("BUYER");
  const [organisationName, setOrganisationName] = useState("");
  const [inviteToken, setInviteToken] = useState(initialInvite);
  const [capabilitiesText, setCapabilitiesText] = useState("DATA_ANNOTATION, QA_REVIEW");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const capabilities =
        role === "VENDOR"
          ? capabilitiesText
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];

      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName,
          email,
          password,
          role,
          organisationName: organisationName || undefined,
          inviteToken: inviteToken.trim() || undefined,
          serviceCapabilities: capabilities,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(json?.error?.message || "Registration failed.");
        return;
      }

      await refreshSession();
      setSuccessMsg(
        `Organisation registered! Email verification status: ${json.outboxStatus ?? "PENDING"}. Redirecting…`
      );
      const effectiveRole = json?.actor?.role || role;
      if (effectiveRole === "VENDOR") router.push("/vendor");
      else if (effectiveRole === "REVIEWER") router.push("/reviewer");
      else router.push("/buyer");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-lg mx-auto mt-6">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-[#635BFF] text-white flex items-center justify-center">
            <UserPlus className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Create ProofLedger Account
            </h1>
            <p className="text-xs text-slate-500">
              Register your Buyer, Vendor, or Reviewer organisation workspace.
            </p>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800">
            {successMsg}
          </div>
        )}

        <form onSubmit={handleRegister} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="reg-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Full Name
              </label>
              <input
                id="reg-name"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jordan Lee"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              />
            </div>

            <div>
              <label
                htmlFor="reg-role"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Organisation Role
              </label>
              <select
                id="reg-role"
                value={role}
                onChange={(e) =>
                  setRole(e.target.value as "BUYER" | "VENDOR" | "REVIEWER")
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              >
                <option value="BUYER">Buyer (AI / Procurement)</option>
                <option value="VENDOR">Vendor (Data / Service Agency)</option>
                <option value="REVIEWER">Reviewer (Quality Assurance)</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="reg-org"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Organisation Name {inviteToken.trim() ? "(optional when using invite)" : ""}
            </label>
            <input
              id="reg-org"
              required={!inviteToken.trim()}
              minLength={inviteToken.trim() ? 0 : 2}
              value={organisationName}
              onChange={(e) => setOrganisationName(e.target.value)}
              placeholder="Acme AI Labs"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          {inviteToken.trim() && (
            <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2 text-xs text-indigo-900">
              Joining via organisation invitation token:{" "}
              <code className="font-mono-tech">{inviteToken.slice(0, 10)}…</code>
            </div>
          )}

          <div>
            <label
              htmlFor="reg-invite"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Invitation Token (optional)
            </label>
            <input
              id="reg-invite"
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              placeholder="Paste invite token to join an existing organisation"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label
              htmlFor="reg-email"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Work Email
            </label>
            <input
              id="reg-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jordan@acme.ai"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label
              htmlFor="reg-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Password (minimum 8 characters)
            </label>
            <input
              id="reg-password"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          {role === "VENDOR" && (
            <div>
              <label
                htmlFor="reg-caps"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Vendor Service Capabilities (comma-separated)
              </label>
              <input
                id="reg-caps"
                value={capabilitiesText}
                onChange={(e) => setCapabilitiesText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? "Creating Organisation…" : "Create Account & Workspace"}
          </button>
        </form>

        <div className="pt-3 border-t border-slate-100 text-xs flex justify-between">
          <span className="text-slate-500">Already registered?</span>
          <Link href="/login" className="text-[#635BFF] font-medium hover:underline">
            Sign in →
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-sm text-slate-500">Loading registration form…</div>
      }
    >
      <RegisterFormInner />
    </Suspense>
  );
}
