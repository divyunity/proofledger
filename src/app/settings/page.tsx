"use client";

import React, { useEffect, useState } from "react";
import {
  Building2,
  CheckCircle2,
  Loader2,
  Mail,
  ShieldAlert,
  Trash2,
  UserCog,
  UserPlus,
} from "lucide-react";
import { useSession } from "@/components/session-context";
import { RoleBadge } from "@/components/ui/badges";
import type { Role } from "@/lib/types/domain";
import type {
  NotificationPreferenceRecord,
  OrganisationInvitation,
  OrganisationMembership,
  OrganisationProfile,
} from "@/lib/types/v2";

interface MemberRow extends OrganisationMembership {
  email: string;
  displayName: string;
  userStatus: string;
}

export default function SettingsPage() {
  const { actor, refreshSession, signOut } = useSession();

  const [loading, setLoading] = useState(true);
  const [displayName, setDisplayName] = useState("");
  const [prefs, setPrefs] = useState<NotificationPreferenceRecord>({
    userId: "",
    emailEnabled: true,
    inAppEnabled: true,
    marketingEnabled: false,
    updatedAt: "",
  });
  const [organisation, setOrganisation] = useState<OrganisationProfile | null>(null);
  const [orgName, setOrgName] = useState("");
  const [orgDesc, setOrgDesc] = useState("");
  const [orgCaps, setOrgCaps] = useState("");
  const [memberships, setMemberships] = useState<OrganisationMembership[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<OrganisationInvitation[]>([]);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("BUYER");
  const [acceptToken, setAcceptToken] = useState("");

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  async function reloadAll() {
    const [pRes, mRes] = await Promise.all([
      fetch("/api/auth/profile", { cache: "no-store" }),
      fetch("/api/orgs/members", { cache: "no-store" }),
    ]);
    if (pRes.ok) {
      const pJson = await pRes.json();
      setDisplayName(pJson.profile?.displayName ?? "");
      if (pJson.notificationPreferences) setPrefs(pJson.notificationPreferences);
      if (pJson.organisation) {
        setOrganisation(pJson.organisation);
        setOrgName(pJson.organisation.name ?? "");
        setOrgDesc(pJson.organisation.description ?? "");
        setOrgCaps((pJson.organisation.serviceCapabilities ?? []).join(", "));
      }
      setMemberships(pJson.memberships ?? []);
    }
    if (mRes.ok) {
      const mJson = await mRes.json();
      setMembers(mJson.members ?? []);
      setInvitations(mJson.invitations ?? []);
    }
  }

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      try {
        const [pRes, mRes] = await Promise.all([
          fetch("/api/auth/profile", { cache: "no-store" }),
          fetch("/api/orgs/members", { cache: "no-store" }),
        ]);
        if (!active) return;
        if (pRes.ok) {
          const pJson = await pRes.json();
          setDisplayName(pJson.profile?.displayName ?? "");
          if (pJson.notificationPreferences) setPrefs(pJson.notificationPreferences);
          if (pJson.organisation) {
            setOrganisation(pJson.organisation);
            setOrgName(pJson.organisation.name ?? "");
            setOrgDesc(pJson.organisation.description ?? "");
            setOrgCaps((pJson.organisation.serviceCapabilities ?? []).join(", "));
          }
          setMemberships(pJson.memberships ?? []);
        }
        if (mRes.ok) {
          const mJson = await mRes.json();
          setMembers(mJson.members ?? []);
          setInvitations(mJson.invitations ?? []);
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

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy("profile");
    setMsg(null);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName,
          notificationPreferences: {
            emailEnabled: prefs.emailEnabled,
            inAppEnabled: prefs.inAppEnabled,
            marketingEnabled: prefs.marketingEnabled,
          },
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to save profile." });
        return;
      }
      await refreshSession();
      setMsg({ type: "ok", text: "Profile and notification preferences updated." });
    } finally {
      setBusy(null);
    }
  }

  async function saveOrganisation(e: React.FormEvent) {
    e.preventDefault();
    setBusy("org");
    setMsg(null);
    try {
      const caps = orgCaps
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const res = await fetch("/api/orgs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: orgName,
          description: orgDesc,
          serviceCapabilities: caps,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to update organisation." });
        return;
      }
      setOrganisation(json.organisation);
      setMsg({ type: "ok", text: "Organisation profile updated." });
    } finally {
      setBusy(null);
    }
  }

  async function switchOrg(organisationId: string) {
    setBusy(`switch:${organisationId}`);
    setMsg(null);
    try {
      const res = await fetch("/api/orgs/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organisationId }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Cannot switch workspace." });
        return;
      }
      await refreshSession();
      await reloadAll();
      setMsg({ type: "ok", text: `Switched workspace to ${organisationId}.` });
    } finally {
      setBusy(null);
    }
  }

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    setBusy("invite");
    setMsg(null);
    try {
      const res = await fetch("/api/orgs/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to send invite." });
        return;
      }
      setInviteEmail("");
      await reloadAll();
      setMsg({
        type: "ok",
        text: `Invitation created (email delivery: ${json.outboxStatus ?? "QUEUED"}).`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function acceptInvite(e: React.FormEvent) {
    e.preventDefault();
    setBusy("accept");
    setMsg(null);
    try {
      const res = await fetch("/api/orgs/invitations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteToken: acceptToken }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Invalid invitation token." });
        return;
      }
      setAcceptToken("");
      await reloadAll();
      setMsg({ type: "ok", text: "Joined organisation via invitation!" });
    } finally {
      setBusy(null);
    }
  }

  async function updateMember(userId: string, role: Role, isActive: boolean) {
    setBusy(`member:${userId}`);
    setMsg(null);
    try {
      const res = await fetch("/api/orgs/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role, isActive }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Failed to update member." });
        return;
      }
      setMembers(json.members ?? []);
      setMsg({ type: "ok", text: "Member role/status updated." });
    } finally {
      setBusy(null);
    }
  }

  async function deleteAccount() {
    if (
      !window.confirm(
        "Permanently deactivate your ProofLedger account and revoke all sessions?"
      )
    ) {
      return;
    }
    setBusy("delete");
    try {
      const res = await fetch("/api/auth/profile", { method: "DELETE" });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg({ type: "err", text: json?.error?.message || "Cannot delete account." });
        return;
      }
      await signOut();
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-500">Loading settings…</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">
          Workspace, Team &amp; Profile Settings
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Manage your user identity, notification preferences, organisation profile, and
          workspace memberships.
        </p>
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

      {actor && !actor.emailVerified && actor.authMode === "REAL_SESSION" && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-center justify-between gap-3">
          <span>
            <strong>Email pending verification:</strong> Check your inbox or visit the
            verification page with your verification token.
          </span>
          <a
            href="/verify-email"
            className="font-semibold text-[#635BFF] hover:underline shrink-0"
          >
            Verify Email →
          </a>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* User Profile & Notification Prefs */}
        <form
          onSubmit={saveProfile}
          className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <UserCog className="h-4 w-4 text-[#635BFF]" />
            Account Profile &amp; Notifications
          </div>

          <div className="text-xs text-slate-500">
            Email: <span className="font-mono-tech text-slate-800">{actor?.email}</span>{" "}
            · Mode: <span className="font-mono-tech text-slate-800">{actor?.authMode}</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Display Name
            </label>
            <input
              required
              minLength={2}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-100 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={prefs.inAppEnabled}
                onChange={(e) => setPrefs({ ...prefs, inAppEnabled: e.target.checked })}
              />
              <span>In-app workflow notifications (contracts, reviews, settlement)</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={prefs.emailEnabled}
                onChange={(e) => setPrefs({ ...prefs, emailEnabled: e.target.checked })}
              />
              <span>Transactional emails via outbox (requires configured provider)</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={prefs.marketingEnabled}
                onChange={(e) =>
                  setPrefs({ ...prefs, marketingEnabled: e.target.checked })
                }
              />
              <span>Optional product &amp; platform updates</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
          >
            {busy === "profile" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save Profile
          </button>
        </form>

        {/* Organisation Profile */}
        <form
          onSubmit={saveOrganisation}
          className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Building2 className="h-4 w-4 text-[#635BFF]" />
              Active Organisation Profile
            </div>
            <span className="font-mono-tech text-[11px] text-slate-500">
              {organisation?.id}
            </span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Organisation Name
            </label>
            <input
              required
              minLength={2}
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Description
            </label>
            <textarea
              rows={2}
              value={orgDesc}
              onChange={(e) => setOrgDesc(e.target.value)}
              placeholder="Organisation profile, compliance scope, or turnaround SLAs"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Service Capabilities (comma-separated)
            </label>
            <input
              value={orgCaps}
              onChange={(e) => setOrgCaps(e.target.value)}
              placeholder="DATA_ANNOTATION, TRANSCRIPTION, QA_REVIEW"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <button
            type="submit"
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1120] px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            {busy === "org" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Update Organisation
          </button>
        </form>
      </div>

      {/* Workspace Memberships & Switching */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Your Organisation Memberships ({memberships.length})
            </h2>
            <p className="text-xs text-slate-500">
              Switch between organisations where you hold an active role, or accept an
              invitation token.
            </p>
          </div>
          <form onSubmit={acceptInvite} className="flex gap-2">
            <input
              value={acceptToken}
              onChange={(e) => setAcceptToken(e.target.value)}
              placeholder="Paste invite token"
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
            <button
              type="submit"
              disabled={busy !== null || acceptToken.length < 10}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Join Org
            </button>
          </form>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {memberships.map((m) => (
            <div
              key={m.id}
              className={`rounded-lg border p-3.5 flex items-center justify-between gap-2 ${
                m.organisationId === actor?.organisationId
                  ? "border-[#635BFF] bg-indigo-50/40"
                  : "border-slate-200"
              }`}
            >
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  {m.organisationName}
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <RoleBadge role={m.role} variant="light" />
                  <span className="text-[11px] text-slate-500">{m.organisationKind}</span>
                </div>
              </div>
              {m.organisationId === actor?.organisationId ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Active
                </span>
              ) : (
                <button
                  disabled={busy !== null || actor?.authMode !== "REAL_SESSION"}
                  onClick={() => switchOrg(m.organisationId)}
                  className="rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  Switch
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Team Members & Invitations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Organisation Members ({members.length})
            </h2>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {members.map((m) => (
              <div key={m.id} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">{m.displayName}</div>
                  <div className="text-slate-500 font-mono-tech text-[11px]">{m.email}</div>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`Role for ${m.displayName}`}
                    value={m.role}
                    disabled={
                      actor?.role === "REVIEWER" ||
                      busy !== null ||
                      (m.role === "ADMIN" && actor?.role !== "ADMIN") ||
                      (m.userId === actor?.userId && actor?.role !== "ADMIN")
                    }
                    onChange={(e) =>
                      updateMember(m.userId, e.target.value as Role, m.isActive)
                    }
                    className="rounded border border-slate-200 px-2 py-1 text-xs bg-white disabled:opacity-50"
                  >
                    <option value="BUYER">BUYER</option>
                    <option value="VENDOR">VENDOR</option>
                    <option value="REVIEWER">REVIEWER</option>
                    {actor?.role === "ADMIN" && <option value="ADMIN">ADMIN</option>}
                  </select>
                  {m.userId !== actor?.userId &&
                    actor?.role !== "REVIEWER" &&
                    !(m.role === "ADMIN" && actor?.role !== "ADMIN") && (
                    <button
                      disabled={busy !== null}
                      onClick={() => updateMember(m.userId, m.role, !m.isActive)}
                      className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
                    >
                      {m.isActive ? "Deactivate" : "Reactivate"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <UserPlus className="h-4 w-4 text-[#635BFF]" />
            Invite Team Member
          </div>
          <form onSubmit={sendInvite} className="flex flex-col sm:flex-row gap-2">
            <input
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs"
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as Role)}
              className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs bg-white"
            >
              <option value="BUYER">BUYER</option>
              <option value="VENDOR">VENDOR</option>
              <option value="REVIEWER">REVIEWER</option>
            </select>
            <button
              type="submit"
              disabled={busy !== null}
              className="rounded-lg bg-[#635BFF] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
            >
              Send Invite
            </button>
          </form>

          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5" />
              Invitations ({invitations.length})
            </div>
            {invitations.length === 0 ? (
              <p className="text-xs text-slate-400">No pending or sent invitations.</p>
            ) : (
              <div className="space-y-1.5 text-xs">
                {invitations.slice(0, 5).map((inv) => (
                  <div
                    key={inv.id}
                    className="flex items-center justify-between rounded bg-slate-50 px-3 py-2 border border-slate-100"
                  >
                    <span className="font-mono-tech text-slate-700">{inv.email}</span>
                    <span className="text-[11px] font-medium text-slate-500">
                      {inv.role} · {inv.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Account Deletion (Protected against deleting demo workspace users) */}
      {actor?.authMode === "REAL_SESSION" && (
        <div className="bg-red-50 rounded-xl border border-red-200 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-2.5 text-xs text-red-900">
            <ShieldAlert className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Deactivate &amp; Delete Account</div>
              <p className="text-red-700 mt-0.5">
                Marks your account as deleted and revokes all active sessions. Settled
                financial evidence remains retained for audit integrity.
              </p>
            </div>
          </div>
          {confirmDelete ? (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-medium text-red-800 hover:bg-red-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={deleteAccount}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Confirm Permanent Delete
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Account
            </button>
          )}
        </div>
      )}
    </div>
  );
}
