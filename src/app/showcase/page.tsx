"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, Briefcase, Building2, ClipboardCheck, Shield } from "lucide-react";
import { ProofLedgerBentoShowcase } from "@/components/stageshow/ProofLedgerBentoShowcase";
import { ProofLedgerHeroStage } from "@/components/stageshow/ProofLedgerHeroStage";

export default function ShowcaseLandingPage() {
  return (
    <div className="space-y-12 py-4">
      {/* Hero Section: Enterprise Copy + Interactive Stageshow Product Demo */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-center">
        <div className="xl:col-span-5 space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-indigo-50 border border-indigo-200 px-3 py-1 text-xs font-semibold text-[#635BFF]">
            Proof of Billable Work Protocol
          </div>
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 leading-[1.12]">
            Every charge has proof.
          </h1>
          <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
            ProofLedger connects locked buyer acceptance policies, deterministic deliverable
            verification, SHA-256 cryptographic receipts, and Stripe partial capture or
            metered invoicing — so outsourced AI datasets settle strictly for verified work.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/register"
              className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] shadow-sm"
            >
              Register Organisation
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-5 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              Open Demo Workspace
            </Link>
          </div>
        </div>

        <div className="xl:col-span-7">
          <ProofLedgerHeroStage showReplay />
        </div>
      </section>

      {/* Bento Feature Grid built strictly with Stageshow kit */}
      <section className="space-y-5">
        <div className="max-w-2xl space-y-1.5">
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900">
            Evidence-backed settlement, end to end
          </h2>
          <p className="text-sm text-slate-600">
            Every billable identity is verified, allocated once, and cryptographically
            chained from buyer reference manifest through Stripe webhook reconciliation.
          </p>
        </div>

        <ProofLedgerBentoShowcase />
      </section>

      {/* Role-Specific Portals Entry */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">
          Integrated Multi-Organisation Workspaces
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              href: "/buyer",
              icon: Briefcase,
              title: "Buyer Portal",
              desc: "Draft contracts, lock private gold manifests, approve snapshots, and release verified exports.",
            },
            {
              href: "/vendor",
              icon: Building2,
              title: "Vendor Portal",
              desc: "Negotiate SLAs, submit JSON/CSV deliverables & corrections, dispute rejections, and track payouts.",
            },
            {
              href: "/reviewer",
              icon: ClipboardCheck,
              title: "Reviewer Portal",
              desc: "Inspect blind QA items with evidence hashes and adjudicate escalated contract disputes.",
            },
            {
              href: "/admin",
              icon: Shield,
              title: "Admin Console",
              desc: "Govern user & org suspensions, system defaults, outbox queues, Stripe webhooks, and audit logs.",
            },
          ].map((portal) => {
            const Icon = portal.icon;
            return (
              <Link
                key={portal.href}
                href={portal.href}
                className="group bg-white rounded-xl border border-slate-200 p-5 space-y-2 hover:border-[#635BFF] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <Icon className="h-5 w-5 text-[#635BFF]" />
                  <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-[#635BFF]" />
                </div>
                <div className="text-sm font-semibold text-slate-900">{portal.title}</div>
                <p className="text-xs text-slate-600 leading-relaxed">{portal.desc}</p>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
