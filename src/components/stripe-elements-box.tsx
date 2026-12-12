"use client";

import React, { useMemo, useState } from "react";
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { CreditCard, Loader2, ShieldAlert } from "lucide-react";
import { formatUsdMinor } from "@/lib/utils";

function StripePaymentForm({
  contractId,
  paymentIntentId,
  amountMinor,
  onVerified,
}: {
  contractId: string;
  paymentIntentId: string;
  amountMinor: number;
  onVerified: () => Promise<void>;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: typeof window !== "undefined" ? window.location.href : "",
        },
        redirect: "if_required",
      });

      if (error) {
        setErrorMsg(error.message || "Stripe payment confirmation failed.");
        return;
      }

      if (paymentIntent) {
        const res = await fetch(`/api/contracts/${contractId}/authorize`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paymentIntentId: paymentIntent.id }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          setErrorMsg(data?.error?.message || "Server verification failed.");
          return;
        }
        await onVerified();
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="rounded-lg border border-slate-200 p-4 bg-slate-50">
        <PaymentElement />
      </div>
      {errorMsg && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
          {errorMsg}
        </div>
      )}
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-slate-500">
          Manual capture hold ({paymentIntentId}) — max{" "}
          <strong className="font-mono-tech">{formatUsdMinor(amountMinor)}</strong>
        </span>
        <button
          type="submit"
          disabled={!stripe || submitting}
          className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          Confirm Sandbox Authorisation
        </button>
      </div>
    </form>
  );
}

export function AuthorisationPaymentPanel({
  contractId,
  amountMinor,
  paymentMode,
  publishableKey,
  clientSecret,
  paymentIntentId,
  isBuyer,
  isReauth,
  onSuccess,
  onError,
}: {
  contractId: string;
  amountMinor: number;
  paymentMode: "STRIPE_TEST_SANDBOX" | "LOCAL_SANDBOX_SIMULATOR" | "CONFIGURATION_ERROR";
  publishableKey: string | null;
  clientSecret: string | null;
  paymentIntentId: string | null;
  isBuyer: boolean;
  isReauth: boolean;
  onSuccess: (nextClientSecret?: string | null) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  const stripePromise = useMemo(() => {
    if (paymentMode === "STRIPE_TEST_SANDBOX" && publishableKey) {
      return loadStripe(publishableKey);
    }
    return null;
  }, [paymentMode, publishableKey]);

  const endpoint = isReauth
    ? `/api/contracts/${contractId}/reauthorize`
    : `/api/contracts/${contractId}/authorize`;

  async function runSimulatorAuth(
    outcome: "SUCCEEDED_AUTH" | "CARD_DECLINED" | "EXPIRED" = "SUCCEEDED_AUTH"
  ) {
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmInSimulator: true,
          simulatorOutcome: outcome,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        onError(data?.error?.message || "Authorisation failed.");
        return;
      }
      if (data?.contract?.status === "PAYMENT_FAILED") {
        onError("Simulated sandbox card declined — contract moved to PAYMENT_FAILED.");
      }
      await onSuccess(data?.paymentIntent?.clientSecret ?? null);
    } finally {
      setBusy(false);
    }
  }

  async function initRealStripeIntent() {
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        onError(data?.error?.message || "Failed to initialize Stripe PaymentIntent.");
        return;
      }
      await onSuccess(data?.paymentIntent?.clientSecret ?? null);
    } finally {
      setBusy(false);
    }
  }

  if (!isBuyer) {
    return (
      <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600">
        Only the contract <strong>Buyer</strong> can authorise or reauthorise funds. Switch
        to Buyer role to proceed.
      </div>
    );
  }

  if (paymentMode === "CONFIGURATION_ERROR") {
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 p-4 text-xs text-red-800 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        Payment gateway is in fail-closed CONFIGURATION_ERROR state. Fix environment
        credentials before authorising payments.
      </div>
    );
  }

  if (paymentMode === "STRIPE_TEST_SANDBOX") {
    if (clientSecret && stripePromise && paymentIntentId) {
      return (
        <Elements stripe={stripePromise} options={{ clientSecret }}>
          <StripePaymentForm
            contractId={contractId}
            paymentIntentId={paymentIntentId}
            amountMinor={amountMinor}
            onVerified={onSuccess}
          />
        </Elements>
      );
    }
    return (
      <div className="space-y-3">
        <p className="text-xs text-slate-600">
          Creates a real Stripe Test-Mode{" "}
          <code className="font-mono-tech">PaymentIntent</code> with{" "}
          <code className="font-mono-tech">capture_method: manual</code> for{" "}
          <strong className="font-mono-tech">{formatUsdMinor(amountMinor)}</strong>.
        </p>
        <button
          onClick={initRealStripeIntent}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CreditCard className="h-4 w-4" />
          )}
          {isReauth ? "Create Replacement Stripe Intent" : "Create Stripe Authorisation"}
        </button>
      </div>
    );
  }

  // LOCAL_SANDBOX_SIMULATOR mode
  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
        <strong>Local Sandbox Simulator Mode:</strong> Simulates a Stripe{" "}
        <code className="font-mono-tech">capture_method: manual</code> PaymentIntent
        without calling external Stripe servers. Switch{" "}
        <code className="font-mono-tech">.env.local</code> to Stripe test keys for live
        Stripe Elements.
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          disabled={busy}
          onClick={() => runSimulatorAuth("SUCCEEDED_AUTH")}
          className="inline-flex items-center gap-2 rounded-lg bg-[#635BFF] px-4 py-2 text-sm font-medium text-white hover:bg-[#5249f5] disabled:opacity-50"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {isReauth
            ? `Reauthorise ${formatUsdMinor(amountMinor)} (Simulator)`
            : `Authorise ${formatUsdMinor(amountMinor)} Hold (Simulator)`}
        </button>

        <button
          disabled={busy}
          onClick={() => runSimulatorAuth("CARD_DECLINED")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
        >
          Simulate Card Decline
        </button>

        <button
          disabled={busy}
          onClick={() => runSimulatorAuth("EXPIRED")}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
        >
          Simulate Expired Auth
        </button>
      </div>
    </div>
  );
}
