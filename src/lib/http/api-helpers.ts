import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { assertSameOriginIfBrowser, requireSessionActor } from "@/lib/auth/session";
import { resolvePaymentRuntimeConfig } from "@/lib/config/env";
import type { ProofLedgerRepository } from "@/lib/db/repository";
import { getRuntimeStores } from "@/lib/db/runtime-store";
import type { StripeFirstStore } from "@/lib/db/stripe-first-store";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import { resolvePrivateStorage, type PrivateStorage } from "@/lib/storage/private-storage";
import { DomainError, type SessionActor } from "@/lib/types/domain";

export interface AppRuntimeContext {
  repo: ProofLedgerRepository;
  v2: V2EcosystemStore;
  stripeFirst: StripeFirstStore;
  storage: PrivateStorage;
  databaseBackend: "postgresql" | "sqlite_local_adapter";
}

export async function getAppRuntimeContext(): Promise<AppRuntimeContext> {
  const [{ repo, v2, stripeFirst, databaseBackend }, storage] = await Promise.all([
    getRuntimeStores(),
    Promise.resolve(resolvePrivateStorage()),
  ]);
  return {
    repo,
    v2,
    stripeFirst,
    storage,
    databaseBackend,
  };
}

export function jsonError(err: unknown): NextResponse {
  if (err instanceof DomainError) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details ?? null,
        },
      },
      { status: err.statusCode }
    );
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
          details: { issues: err.issues },
        },
      },
      { status: 400 }
    );
  }

  console.error("[ProofLedger API Error]", err instanceof Error ? err.message : "Unknown error");
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected server error occurred.",
        details: null,
      },
    },
    { status: 500 }
  );
}

export async function requireAuthenticatedContext(
  request: Request,
  isStateChanging: boolean
): Promise<{
  repo: ProofLedgerRepository;
  v2: V2EcosystemStore;
  stripeFirst: StripeFirstStore;
  storage: PrivateStorage;
  actor: SessionActor;
}> {
  if (isStateChanging) {
    assertSameOriginIfBrowser(request);
  }
  const { repo, v2, stripeFirst, storage } = await getAppRuntimeContext();
  const actor = await requireSessionActor(repo, v2);
  return { repo, v2, stripeFirst, storage, actor };
}

export function getPublicEnvironmentSummary() {
  const cfg = resolvePaymentRuntimeConfig();
  return {
    paymentMode: cfg.mode,
    environmentBanner: cfg.environmentBanner,
    configurationError: cfg.configurationError,
    publishableKey: cfg.stripePublishableKey,
  };
}
