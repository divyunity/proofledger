"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Lock, Loader2, Upload } from "lucide-react";
import { useSession } from "@/components/session-context";
import type { OrganisationProfile } from "@/lib/types/v2";
import { formatUsdMinor } from "@/lib/utils";

const SAMPLE_REFERENCE_CSV = `source_id,expected_label
item-001,POSITIVE
item-002,NEGATIVE
item-003,NEUTRAL
item-004,POSITIVE
item-005,NEGATIVE
item-006,NEUTRAL
item-007,POSITIVE
item-008,NEGATIVE
item-009,
item-010,POSITIVE`;

function NewContractFormInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialVendorOrgId = searchParams.get("vendorOrgId") || "";

  const { actor, setSelectedContractId } = useSession();

  const [vendors, setVendors] = useState<OrganisationProfile[]>([]);
  const [vendorOrgId, setVendorOrgId] = useState(initialVendorOrgId);
  const [title, setTitle] = useState("Q4 Customer Feedback Classification Batch");
  const [description, setDescription] = useState(
    "10-unit pilot annotation batch with locked private ground-truth manifest."
  );
  const [orderedQuantity, setOrderedQuantity] = useState(10);
  const [unitPriceMinor, setUnitPriceMinor] = useState(50);
  const [settlementMode, setSettlementMode] = useState<"MANUAL_CAPTURE" | "METERED_BILLING">(
    "MANUAL_CAPTURE"
  );
  const [pricingModel, setPricingModel] = useState<"PER_UNIT" | "FIXED_PRICE" | "MILESTONE">(
    "PER_UNIT"
  );
  const [billingCadence, setBillingCadence] = useState<"BATCH" | "RECURRING_USAGE" | "MILESTONE">(
    "BATCH"
  );
  const [adapterType, setAdapterType] = useState("DATA_ANNOTATION");
  const [startAsDraft, setStartAsDraft] = useState(false);

  const [permittedLabelsText, setPermittedLabelsText] = useState(
    "POSITIVE, NEGATIVE, NEUTRAL"
  );
  const [minConfidence, setMinConfidence] = useState(0.8);
  const [requireReferenceMatch, setRequireReferenceMatch] = useState(true);
  const [caseSensitiveIdentity, setCaseSensitiveIdentity] = useState(true);
  const [allowCorrectionsBeforeApproval, setAllowCorrectionsBeforeApproval] =
    useState(true);

  const [referenceFormat, setReferenceFormat] = useState<"csv" | "json">("csv");
  const [referenceText, setReferenceText] = useState(SAMPLE_REFERENCE_CSV);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!actor) return;
      const res = await fetch("/api/orgs?kind=VENDOR", { cache: "no-store" });
      if (res.ok && active) {
        const json = await res.json();
        const dir: OrganisationProfile[] = json.directory ?? [];
        setVendors(dir);
        if (!vendorOrgId && dir[0]?.id) {
          setVendorOrgId(dir[0].id);
        }
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [actor, vendorOrgId]);

  const maxAmountMinor =
    Number.isFinite(orderedQuantity) && Number.isFinite(unitPriceMinor)
      ? Math.max(0, Math.floor(orderedQuantity) * Math.floor(unitPriceMinor))
      : 0;

  async function handleReferenceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setReferenceFormat(file.name.toLowerCase().endsWith(".json") ? "json" : "csv");
    setReferenceText(text);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const permittedLabels = permittedLabelsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch("/api/contracts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description,
          vendorOrgId: vendorOrgId || undefined,
          orderedQuantity: Number(orderedQuantity),
          unitPriceMinor: Number(unitPriceMinor),
          currency: "usd",
          settlementMode,
          pricingModel,
          billingCadence,
          adapterType,
          startAsDraft,
          startNegotiation: startAsDraft,
          workspaceScope: actor?.isDemoWorkspace ? "DEMO" : "SANDBOX",
          rules: {
            permittedLabels,
            minConfidence: Number(minConfidence),
            requireReferenceMatch,
            caseSensitiveIdentity,
            allowCorrectionsBeforeApproval,
          },
          referenceFormat,
          referenceText,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(data?.error?.message || "Failed to create contract.");
        return;
      }

      setSelectedContractId(data.contract.id);
      router.push(`/contracts/${data.contract.id}`);
    } finally {
      setSubmitting(false);
    }
  }

  if (actor && actor.role !== "BUYER") {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 max-w-xl">
        <h1 className="text-lg font-semibold text-slate-900">Buyer Role Required</h1>
        <p className="text-sm text-slate-600 mt-1">
          Only a Buyer can create deliverable contracts and lock private reference
          manifests.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Create Contract</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Define commercial terms, lock the acceptance policy version, and upload a
          private Buyer source manifest &amp; ground-truth reference set.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white rounded-xl border border-slate-200 p-6 space-y-6"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Contract Title
            </label>
            <input
              required
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Description
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          {vendors.length > 0 ? (
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Assigned Vendor Organisation
              </label>
              <select
                value={vendorOrgId}
                onChange={(e) => setVendorOrgId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              >
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.isDemoWorkspace ? "Demo Workspace" : "Verified Org"})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            !actor?.isDemoWorkspace && (
              <div className="sm:col-span-2 rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
                <strong>No Verified Vendor Organisation Found:</strong> In sandbox/production
                workspaces, a Vendor organisation must register or accept an invitation before a
                contract can be assigned.
              </div>
            )
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Ordered Quantity (units)
            </label>
            <input
              required
              type="number"
              min={1}
              max={10000}
              value={orderedQuantity}
              onChange={(e) => setOrderedQuantity(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Unit Price (USD cents / minor units)
            </label>
            <input
              required
              type="number"
              min={1}
              value={unitPriceMinor}
              onChange={(e) => setUnitPriceMinor(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Settlement Mode
            </label>
            <select
              value={settlementMode}
              onChange={(e) => {
                const mode = e.target.value as "MANUAL_CAPTURE" | "METERED_BILLING";
                setSettlementMode(mode);
                setBillingCadence(mode === "METERED_BILLING" ? "RECURRING_USAGE" : "BATCH");
              }}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs bg-white"
            >
              <option value="MANUAL_CAPTURE">MANUAL_CAPTURE (Pre-Auth + Partial Capture)</option>
              <option value="METERED_BILLING">METERED_BILLING (Stripe Billing Meters + Invoice)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Verification Adapter &amp; Pricing Model
            </label>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={adapterType}
                onChange={(e) => setAdapterType(e.target.value)}
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs bg-white"
              >
                <option value="DATA_ANNOTATION">DATA_ANNOTATION</option>
                <option value="TRANSCRIPTION">TRANSCRIPTION</option>
                <option value="TRANSLATION">TRANSLATION</option>
                <option value="SOFTWARE_QA">SOFTWARE_QA</option>
                <option value="DOCUMENT_EXTRACTION">DOCUMENT_EXTRACTION</option>
              </select>
              <select
                value={pricingModel}
                onChange={(e) =>
                  setPricingModel(e.target.value as "PER_UNIT" | "FIXED_PRICE" | "MILESTONE")
                }
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs bg-white"
              >
                <option value="PER_UNIT">PER_UNIT</option>
                <option value="FIXED_PRICE">FIXED_PRICE</option>
                <option value="MILESTONE">MILESTONE</option>
              </select>
            </div>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={startAsDraft}
            onChange={(e) => setStartAsDraft(e.target.checked)}
          />
          Start as DRAFT proposal for Vendor negotiation &amp; mutual acceptance before payment hold
        </label>

        {/* Computed Contract Ceiling */}
        <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-slate-700">
              Maximum Payable Contract Ceiling (Integer Minor Units)
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {orderedQuantity} units × {unitPriceMinor} cents ={" "}
              <span className="font-mono-tech">{maxAmountMinor}</span> minor units USD
            </div>
          </div>
          <div className="font-mono-tech text-xl font-semibold text-[#635BFF]">
            {formatUsdMinor(maxAmountMinor)}
          </div>
        </div>

        {/* Acceptance Policy Rules */}
        <div className="space-y-4 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Lock className="h-4 w-4 text-[#635BFF]" />
            Acceptance Policy v1 (Locked on Agreement)
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Permitted Labels (comma-separated)
              </label>
              <input
                required
                type="text"
                value={permittedLabelsText}
                onChange={(e) => setPermittedLabelsText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Minimum Advisory Confidence (0–1)
              </label>
              <input
                type="number"
                step="0.05"
                min={0}
                max={1}
                value={minConfidence}
                onChange={(e) => setMinConfidence(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={requireReferenceMatch}
                onChange={(e) => setRequireReferenceMatch(e.target.checked)}
              />
              Route missing reference items to REVIEW_REQUIRED
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={caseSensitiveIdentity}
                onChange={(e) => setCaseSensitiveIdentity(e.target.checked)}
              />
              Case-sensitive source_id
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={allowCorrectionsBeforeApproval}
                onChange={(e) => setAllowCorrectionsBeforeApproval(e.target.checked)}
              />
              Allow versioned corrections before settlement approval
            </label>
          </div>
        </div>

        {/* Private Reference Dataset & Source Manifest */}
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Private Buyer Source Manifest &amp; Ground Truth
              </h3>
              <p className="text-xs text-slate-500">
                Establishes valid billable source identities. Leave{" "}
                <code className="font-mono-tech">expected_label</code> blank for blind
                spot-check records routed to human review. Never exposed to vendors.
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
              <Upload className="h-3.5 w-3.5" />
              Upload CSV/JSON
              <input
                type="file"
                accept=".csv,.json"
                onChange={handleReferenceFile}
                className="hidden"
              />
            </label>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span>Format:</span>
            <select
              value={referenceFormat}
              onChange={(e) => setReferenceFormat(e.target.value as "csv" | "json")}
              className="rounded border border-slate-200 px-2 py-1 text-xs"
            >
              <option value="csv">CSV (source_id,expected_label)</option>
              <option value="json">JSON ([&#123;sourceId, expectedLabel&#125;])</option>
            </select>
          </div>

          <textarea
            rows={7}
            value={referenceText}
            onChange={(e) => setReferenceText(e.target.value)}
            className="w-full rounded-lg border border-slate-200 p-3 text-xs font-mono-tech focus:outline-none focus:ring-2 focus:ring-[#635BFF]"
          />
        </div>

        {errorMsg && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {startAsDraft
              ? "Save Draft & Send to Vendor Negotiation"
              : "Create & Lock Policy → Proceed to Authorisation"}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function NewContractPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-sm text-slate-500">Loading…</div>}>
      <NewContractFormInner />
    </Suspense>
  );
}
