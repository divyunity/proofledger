"use client";

import React from "react";
import { cn } from "@/lib/utils";

const STATUS_STYLE_MAP: Record<string, string> = {
  // Positive / Verified / Settled
  ACCEPTED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  AUTHORISED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  SETTLED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  RELEASED: "bg-emerald-100 text-emerald-800 border-emerald-300",
  VERIFIED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  PROCESSED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  SUCCEEDED: "bg-emerald-50 text-emerald-700 border-emerald-200",

  // Primary / Active / Pending capture
  APPROVED: "bg-indigo-50 text-[#635BFF] border-indigo-200",
  SUBMITTED: "bg-indigo-50 text-[#635BFF] border-indigo-200",
  CAPTURE_PENDING: "bg-indigo-50 text-[#635BFF] border-indigo-200",
  SNAPSHOT_CREATED: "bg-indigo-50 text-[#635BFF] border-indigo-200",
  AWAITING_AUTHORISATION: "bg-slate-100 text-slate-700 border-slate-200",
  DRAFT: "bg-slate-100 text-slate-600 border-slate-200",

  // Amber / Review / Warning
  REVIEW_REQUIRED: "bg-amber-50 text-amber-800 border-amber-200",
  DUPLICATE: "bg-amber-50 text-amber-700 border-amber-200",
  AUTHORISATION_EXPIRED: "bg-amber-50 text-amber-800 border-amber-200",
  RECONCILIATION_REQUIRED: "bg-amber-100 text-amber-900 border-amber-300",
  RECONCILIATION_MISMATCH: "bg-amber-100 text-amber-900 border-amber-300",
  PENDING: "bg-amber-50 text-amber-700 border-amber-200",
  UNCERTAIN_TIMEOUT: "bg-amber-50 text-amber-800 border-amber-200",
  IGNORED_DUPLICATE: "bg-slate-100 text-slate-600 border-slate-200",

  // Red / Rejected / Failed
  REJECTED: "bg-red-50 text-red-700 border-red-200",
  PAYMENT_FAILED: "bg-red-50 text-red-700 border-red-200",
  FAILED: "bg-red-50 text-red-700 border-red-200",
  CANCELLED: "bg-slate-100 text-slate-600 border-slate-300",
  SUPERSEDED: "bg-slate-100 text-slate-500 border-slate-200 line-through",
};

export function StatusBadge({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const style =
    STATUS_STYLE_MAP[status] || "bg-slate-100 text-slate-700 border-slate-200";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-tight",
        style,
        className
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function RoleBadge({
  role,
  variant = "dark",
}: {
  role: string;
  variant?: "dark" | "light";
}) {
  const darkColors: Record<string, string> = {
    BUYER: "bg-indigo-500/20 text-indigo-200 border-indigo-400/30",
    VENDOR: "bg-emerald-500/20 text-emerald-200 border-emerald-400/30",
    REVIEWER: "bg-amber-500/20 text-amber-200 border-amber-400/30",
    ADMIN: "bg-rose-500/20 text-rose-200 border-rose-400/30",
  };
  const lightColors: Record<string, string> = {
    BUYER: "bg-indigo-50 text-indigo-700 border-indigo-200",
    VENDOR: "bg-emerald-50 text-emerald-700 border-emerald-200",
    REVIEWER: "bg-amber-50 text-amber-800 border-amber-200",
    ADMIN: "bg-rose-50 text-rose-700 border-rose-200",
  };
  const colors = variant === "light" ? lightColors : darkColors;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold tracking-wide",
        colors[role] ||
          (variant === "light"
            ? "bg-slate-100 text-slate-700 border-slate-200"
            : "bg-slate-700 text-slate-200 border-slate-600")
      )}
    >
      {role}
    </span>
  );
}
