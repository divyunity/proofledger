"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  Gavel,
  Landmark,
  Layers,
  LayoutDashboard,
  LogIn,
  Menu,
  Scale,
  Settings,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { ProofLedgerHeroStage } from "@/components/stageshow/ProofLedgerHeroStage";
import { SessionProvider, useSession } from "@/components/session-context";
import { RoleBadge } from "@/components/ui/badges";
import { cn, formatTimestamp } from "@/lib/utils";

const PUBLIC_AUTH_ROUTES = [
  "/login",
  "/register",
  "/verify-email",
  "/reset-password",
  "/showcase",
];

function ShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    loading,
    actor,
    demoRoleSwitchAllowed,
    demoUsers,
    paymentMode,
    environmentBanner,
    configurationError,
    notifications,
    unreadCount,
    selectedContractId,
    switchRole,
    signOut,
    markAllNotificationsRead,
  } = useSession();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [switching, setSwitching] = useState(false);

  const isPublicAuthRoute = PUBLIC_AUTH_ROUTES.some((route) =>
    pathname.startsWith(route)
  );
  const contractBase = selectedContractId
    ? `/contracts/${selectedContractId}`
    : "/contracts";

  const baseNavItems = [
    { href: "/", label: "Overview", icon: LayoutDashboard, active: pathname === "/" },
    {
      href: "/contracts",
      label: "Contracts",
      icon: FileSpreadsheet,
      active:
        pathname === "/contracts" ||
        pathname === "/contracts/new" ||
        (pathname.startsWith("/contracts/") &&
          !pathname.includes("/deliverables") &&
          !pathname.includes("/verification") &&
          !pathname.includes("/settlement") &&
          !pathname.includes("/evidence")),
    },
    {
      href: selectedContractId ? `${contractBase}/deliverables` : "/contracts",
      label: "Deliverables",
      icon: FileCheck2,
      active: pathname.includes("/deliverables"),
    },
    {
      href: selectedContractId ? `${contractBase}/verification` : "/contracts",
      label: "Verification",
      icon: Scale,
      active: pathname.includes("/verification"),
    },
    {
      href: selectedContractId ? `${contractBase}/settlement` : "/contracts",
      label: "Settlement",
      icon: Landmark,
      active: pathname.includes("/settlement"),
    },
    {
      href: selectedContractId ? `${contractBase}/evidence` : "/contracts",
      label: "Evidence Ledger",
      icon: ShieldCheck,
      active: pathname.includes("/evidence"),
    },
    {
      href: "/settlement-plans",
      label: "Settlement Plans",
      icon: Layers,
      active: pathname.startsWith("/settlement-plans"),
    },
    {
      href: "/stripe",
      label: "Stripe Hub",
      icon: CreditCard,
      active: pathname.startsWith("/stripe"),
    },
  ];

  const rolePortalItems =
    actor?.role === "BUYER"
      ? [
          {
            href: "/buyer",
            label: "Buyer Portal",
            icon: Briefcase,
            active: pathname === "/buyer",
          },
          {
            href: "/buyer/vendors",
            label: "Vendor Directory",
            icon: Users,
            active: pathname === "/buyer/vendors",
          },
          {
            href: "/buyer/reports",
            label: "Reports & Analytics",
            icon: BarChart3,
            active: pathname === "/buyer/reports",
          },
          {
            href: "/reviewer/disputes",
            label: "Disputes",
            icon: Gavel,
            active: pathname === "/reviewer/disputes",
          },
        ]
      : actor?.role === "VENDOR"
        ? [
            {
              href: "/vendor",
              label: "Vendor Portal",
              icon: Building2,
              active: pathname === "/vendor",
            },
            {
              href: "/vendor/earnings",
              label: "Earnings & Invoices",
              icon: BarChart3,
              active: pathname === "/vendor/earnings",
            },
            {
              href: "/vendor/payouts",
              label: "Payouts & Connect",
              icon: Wallet,
              active: pathname === "/vendor/payouts",
            },
            {
              href: "/reviewer/disputes",
              label: "Disputes",
              icon: Gavel,
              active: pathname === "/reviewer/disputes",
            },
          ]
        : actor?.role === "REVIEWER"
          ? [
              {
                href: "/reviewer",
                label: "Reviewer Queue",
                icon: ClipboardCheck,
                active: pathname === "/reviewer",
              },
              {
                href: "/reviewer/disputes",
                label: "Disputes & Escalations",
                icon: Gavel,
                active: pathname === "/reviewer/disputes",
              },
            ]
          : actor?.role === "ADMIN"
            ? [
                {
                  href: "/admin",
                  label: "Admin Console",
                  icon: Activity,
                  active: pathname === "/admin",
                },
                {
                  href: "/buyer/reports",
                  label: "Platform Analytics",
                  icon: BarChart3,
                  active: pathname === "/buyer/reports",
                },
                {
                  href: "/reviewer/disputes",
                  label: "All Disputes",
                  icon: Gavel,
                  active: pathname === "/reviewer/disputes",
                },
              ]
            : [];

  const footerItems = [
    {
      href: "/showcase",
      label: "Product Showcase",
      icon: Layers,
      active: pathname === "/showcase",
    },
    {
      href: "/settings",
      label: "Settings & Team",
      icon: Settings,
      active: pathname === "/settings",
    },
  ];

  const navItems = [...baseNavItems, ...rolePortalItems, ...footerItems];

  async function handleRoleChange(userId: string) {
    setSwitching(true);
    try {
      await switchRole(userId);
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[232px] lg:flex-col lg:fixed lg:inset-y-0 bg-[#14213D] text-slate-100 border-r border-slate-800/80 z-30">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-800/80 bg-[#0B1120]">
          <div className="h-8 w-8 rounded-lg bg-[#635BFF] flex items-center justify-center font-bold text-white shadow-sm">
            PL
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-white">
              ProofLedger
            </div>
            <div className="text-[11px] text-slate-400">Every charge has proof.</div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={`${item.href}:${item.label}`}
                href={item.href}
                className={cn(
                  "flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors duration-150",
                  item.active
                    ? "bg-[#635BFF] text-white shadow-sm"
                    : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 m-3 rounded-xl bg-slate-900/70 border border-slate-700/60 text-xs">
          <div className="font-semibold text-slate-200 mb-1 flex items-center gap-1.5">
            <UserCheck className="h-3.5 w-3.5 text-[#635BFF]" />
            {actor?.authMode === "REAL_SESSION"
              ? "Authenticated Session"
              : "Demo Identity Mode"}
          </div>
          <p className="text-slate-400 leading-relaxed">
            {actor?.authMode === "REAL_SESSION"
              ? `Signed in via verified scrypt session (${actor.email}).`
              : "Isolated synthetic role switching via signed HttpOnly cookie."}
          </p>
          {selectedContractId && (
            <div className="mt-2 pt-2 border-t border-slate-700/60">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Active Contract
              </div>
              <div className="font-mono-tech text-[11px] text-indigo-300 truncate">
                {selectedContractId}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 bg-[#14213D] text-slate-100 flex flex-col h-full z-10">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-800 bg-[#0B1120]">
              <span className="font-semibold text-white">ProofLedger</span>
              <button
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 rounded-md text-slate-300 hover:text-white"
                aria-label="Close navigation"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={`${item.href}:${item.label}`}
                    href={item.href}
                    onClick={() => setMobileNavOpen(false)}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium",
                      item.active
                        ? "bg-[#635BFF] text-white"
                        : "text-slate-300 hover:bg-slate-800"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[232px] flex flex-col min-w-0">
        {/* Global Top Header */}
        <header className="h-16 bg-[#0B1120] text-white border-b border-slate-800 px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-md text-slate-300 hover:bg-slate-800 shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div
              className={cn(
                "inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold tracking-tight border min-w-0 max-w-full",
                paymentMode === "STRIPE_TEST_SANDBOX"
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                  : paymentMode === "LOCAL_SANDBOX_SIMULATOR"
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                    : "bg-red-500/20 text-red-300 border-red-500/40"
              )}
            >
              {paymentMode === "STRIPE_TEST_SANDBOX" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">{environmentBanner}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!actor ? (
              <div className="flex items-center gap-2 shrink-0">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200 hover:text-white px-2.5 sm:px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 whitespace-nowrap"
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0" />
                  Sign in
                </Link>
                <Link
                  href="/register"
                  className="inline-flex items-center gap-1.5 text-xs font-medium bg-[#635BFF] text-white px-2.5 sm:px-3 py-1.5 rounded-lg hover:bg-[#5249f5] whitespace-nowrap"
                >
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  Register
                </Link>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <RoleBadge role={actor.role} />
                  {actor.authMode === "DEMO_SESSION" && demoRoleSwitchAllowed ? (
                    <select
                      aria-label="Switch demo workspace role"
                      value={actor.userId}
                      disabled={switching}
                      onChange={(e) => handleRoleChange(e.target.value)}
                      className="bg-slate-900 border border-slate-700 text-slate-100 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
                    >
                      {demoUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-200">
                      <span className="font-medium">{actor.displayName}</span>
                      <span className="text-slate-500">·</span>
                      <span className="text-slate-400 text-[11px]">{actor.email}</span>
                    </span>
                  )}

                  {actor.authMode === "DEMO_SESSION" && (
                    <Link
                      href="/login"
                      className="hidden md:inline-flex text-xs text-indigo-300 hover:text-white px-2 py-1 rounded border border-indigo-500/40 hover:border-indigo-400"
                    >
                      Account Login
                    </Link>
                  )}

                  <button
                    onClick={signOut}
                    className="hidden sm:inline-flex text-xs text-slate-400 hover:text-white px-2 py-1 rounded border border-slate-700 hover:border-slate-500 transition-colors"
                  >
                    Sign out
                  </button>
                </div>

                <div className="relative">
                  <button
                    onClick={() => setNotifOpen((v) => !v)}
                    className="relative p-2 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                    aria-label="Notifications"
                  >
                    <Bell className="h-4 w-4" />
                    {unreadCount > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 h-4 min-w-[16px] px-1 rounded-full bg-[#635BFF] text-[10px] font-bold flex items-center justify-center text-white">
                        {unreadCount}
                      </span>
                    )}
                  </button>

                  {notifOpen && (
                    <div className="absolute right-0 mt-2 w-80 rounded-xl bg-white text-slate-900 shadow-xl border border-slate-200 overflow-hidden z-50">
                      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                        <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                          Workflow Notifications
                        </span>
                        {unreadCount > 0 && (
                          <button
                            onClick={markAllNotificationsRead}
                            className="text-xs font-medium text-[#635BFF] hover:underline"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                        {notifications.length === 0 ? (
                          <div className="p-4 text-xs text-slate-500 text-center">
                            No notifications yet.
                          </div>
                        ) : (
                          notifications.map((n) => (
                            <Link
                              key={n.id}
                              href={n.destinationPath}
                              onClick={() => setNotifOpen(false)}
                              className={cn(
                                "block px-4 py-3 hover:bg-slate-50 transition-colors",
                                !n.isRead && "bg-indigo-50/40"
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900">
                                  {n.title}
                                </span>
                                <span className="text-[10px] text-slate-400">
                                  {formatTimestamp(n.createdAt)}
                                </span>
                              </div>
                              <p className="text-xs text-slate-600 mt-0.5">{n.message}</p>
                            </Link>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </header>

        {/* Configuration Error Banner */}
        {configurationError && (
          <div className="bg-red-50 border-b border-red-200 px-6 py-3 text-xs text-red-800 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
            <span>
              <strong>Payment Gateway Configuration Error (Failing Closed):</strong>{" "}
              {configurationError}
            </span>
          </div>
        )}

        {/* Main Workspace Body */}
        <main className="flex-1 p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {isPublicAuthRoute ? (
            children
          ) : loading ? (
            <div className="flex items-center justify-center py-24 text-sm text-slate-500">
              Loading ProofLedger workspace…
            </div>
          ) : !actor ? (
            <div className="max-w-6xl mx-auto mt-4 grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
              <div className="xl:col-span-6 bg-white rounded-xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-[#635BFF] text-white flex items-center justify-center font-bold">
                      PL
                    </div>
                    <div>
                      <h1 className="text-xl font-semibold text-slate-900">
                        Welcome to ProofLedger
                      </h1>
                      <p className="text-sm text-slate-500">
                        Evidence-backed commercial verification and Stripe settlement.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      href="/login"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#635BFF] px-4 py-2 text-xs font-medium text-white hover:bg-[#5249f5]"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      Sign in with Account
                    </Link>
                    <Link
                      href="/register"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      Register Organisation
                    </Link>
                  </div>
                </div>

                {demoRoleSwitchAllowed && demoUsers.length > 0 && (
                  <div className="pt-5 border-t border-slate-100 space-y-4">
                    <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
                      <strong>Isolated Synthetic Demo Workspace:</strong> Quick demo
                      sessions are restricted to the synthetic demo workspace. Register
                      or sign in above for production-style multi-organisation workflows.
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {demoUsers.map((u) => (
                        <button
                          key={u.id}
                          disabled={switching}
                          onClick={() => handleRoleChange(u.id)}
                          className="text-left p-4 rounded-xl border border-slate-200 hover:border-[#635BFF] hover:bg-indigo-50/30 transition-all group"
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[#635BFF]">
                              {u.role}
                            </span>
                            <span className="text-xs text-slate-400 group-hover:text-[#635BFF]">
                              Enter Demo →
                            </span>
                          </div>
                          <div className="text-sm font-semibold text-slate-900">
                            {u.organisationName}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">{u.email}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="xl:col-span-6 space-y-3">
                <ProofLedgerHeroStage showReplay />
                <div className="flex justify-end">
                  <Link
                    href="/showcase"
                    className="text-xs font-semibold text-[#635BFF] hover:underline"
                  >
                    Open full Product Tour &amp; Bento Showcase →
                  </Link>
                </div>
              </div>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <ShellInner>{children}</ShellInner>
    </SessionProvider>
  );
}
