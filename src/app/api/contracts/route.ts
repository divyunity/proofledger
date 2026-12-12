import { NextResponse } from "next/server";
import { z } from "zod";
import { assertContractAccess } from "@/lib/auth/session";
import {
  createContractService,
  parseReferenceDatasetText,
} from "@/lib/domain/contracts";
import { ensureContractV2Metadata } from "@/lib/domain/negotiation";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";
import type { AdapterType, BillingCadence, PricingModel } from "@/lib/types/v2";

const contractV2FieldsSchema = z.object({
  pricingModel: z.enum(["PER_UNIT", "FIXED_PRICE", "MILESTONE"]).optional(),
  billingCadence: z.enum(["BATCH", "RECURRING_USAGE", "MILESTONE"]).optional(),
  adapterType: z
    .enum([
      "DATA_ANNOTATION",
      "TRANSCRIPTION",
      "TRANSLATION",
      "SOFTWARE_QA",
      "DOCUMENT_EXTRACTION",
    ])
    .optional(),
  platformFeeBps: z.number().int().min(0).max(5000).optional(),
  startNegotiation: z.boolean().optional(),
  startAsDraft: z.boolean().optional(),
});

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const contracts = await repo.listContractsForUser({
      id: actor.userId,
      organisationId: actor.organisationId,
      role: actor.role,
      email: actor.email,
      displayName: actor.displayName,
      createdAt: "",
    });

    const enriched = await Promise.all(
      contracts.map(async (c) => {
        const [receipts, settlements, v2Meta] = await Promise.all([
          repo.listVerificationReceipts(c.id, false),
          repo.listSettlements(c.id),
          ensureContractV2Metadata(v2, c.id),
        ]);
        const currentReceipts = receipts.filter((r) => r.isCurrent);
        const acceptedCount = currentReceipts.filter((r) => r.verdict === "ACCEPTED").length;
        const reviewRequiredCount = currentReceipts.filter(
          (r) => r.verdict === "REVIEW_REQUIRED"
        ).length;
        const capturedAmountMinor = settlements.reduce(
          (acc, s) => acc + (s.status === "SETTLED" ? s.capturedAmountMinor : 0),
          0
        );

        return {
          ...c,
          v2Metadata: v2Meta,
          metrics: {
            acceptedCount,
            reviewRequiredCount,
            verifiedValueMinor: acceptedCount * c.unitPriceMinor,
            capturedAmountMinor,
          },
        };
      })
    );

    return NextResponse.json({ contracts: enriched });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = (await request.json()) as Record<string, unknown>;
    const v2Parsed = contractV2FieldsSchema.safeParse(body);
    if (!v2Parsed.success) {
      throw new DomainError("INVALID_CONTRACT_METADATA", 400, "Invalid pricing or cadence options.");
    }

    let payload = body;
    if (
      typeof body.referenceText === "string" &&
      (body.referenceFormat === "json" || body.referenceFormat === "csv")
    ) {
      const referenceItems = parseReferenceDatasetText(
        body.referenceText,
        body.referenceFormat
      );
      payload = { ...body, referenceItems };
    }

    if (typeof body.vendorOrgId === "string" && !body.vendorId) {
      const members = await v2.listOrgMembers(body.vendorOrgId);
      const vendorMember = members.find((m) => m.role === "VENDOR") || members[0];
      if (vendorMember) {
        payload = { ...payload, vendorId: vendorMember.userId };
      }
    }

    const result = await createContractService(repo, actor, payload);
    const members = await repo.getContractMembers(result.contract.id);
    assertContractAccess(actor, result.contract, undefined, members);

    const configuredFee = await v2.getSystemConfigValue<number>("defaultPlatformFeeBps");
    const defaultFeeBps =
      typeof configuredFee === "number" && configuredFee >= 0 && configuredFee <= 5000
        ? configuredFee
        : 250;

    const startNeg = Boolean(v2Parsed.data.startNegotiation || v2Parsed.data.startAsDraft);
    const v2Meta = await v2.upsertContractV2Metadata({
      contractId: result.contract.id,
      pricingModel: (v2Parsed.data.pricingModel as PricingModel) || "PER_UNIT",
      billingCadence: (v2Parsed.data.billingCadence as BillingCadence) || "BATCH",
      negotiationStatus: startNeg ? "PENDING_VENDOR" : "MUTUALLY_ACCEPTED",
      adapterType: (v2Parsed.data.adapterType as AdapterType) || "DATA_ANNOTATION",
      platformFeeBps: v2Parsed.data.platformFeeBps ?? defaultFeeBps,
      buyerAcceptedAt: new Date().toISOString(),
      vendorAcceptedAt: startNeg ? null : new Date().toISOString(),
      stripeCustomerId: null,
      stripeProductId: null,
      stripePriceId: null,
      stripeMeterId: null,
      stripeMeterEventName: null,
      stripeSubscriptionId: null,
    });

    if (startNeg) {
      await v2.addNegotiationEvent({
        contractId: result.contract.id,
        actorId: actor.userId,
        actorRole: actor.role,
        action: "PROPOSE",
        proposedTerms: {
          orderedQuantity: result.contract.orderedQuantity,
          unitPriceMinor: result.contract.unitPriceMinor,
        },
        message: "Initial commercial terms proposed for mutual agreement.",
      });
    }

    return NextResponse.json(
      {
        contract: result.contract,
        policy: result.policy,
        manifestCount: result.manifestCount,
        v2Metadata: v2Meta,
      },
      { status: 201 }
    );
  } catch (err) {
    return jsonError(err);
  }
}
