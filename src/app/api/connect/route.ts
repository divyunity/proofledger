import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  createVendorTransferForSettlementService,
  probeAndOnboardVendorConnectService,
  refreshVendorConnectStatusService,
} from "@/lib/payments/refunds-and-connect";
import { DomainError } from "@/lib/types/domain";
import type { ConnectTransferPayoutRecord } from "@/lib/types/v2";

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    let org = await v2.getOrganisationProfile(actor.organisationId);
    if (url.searchParams.get("refresh") === "1" && org?.stripeConnectAccountId) {
      await refreshVendorConnectStatusService(v2, actor, actor.organisationId);
      org = await v2.getOrganisationProfile(actor.organisationId);
    }

    let transfers: ConnectTransferPayoutRecord[];
    if (actor.role === "ADMIN") {
      const all = await v2.listConnectTransfersAndPayouts();
      if (actor.isDemoWorkspace) {
        const demoContracts = new Set(
          (await repo.listAllContractsForAdmin())
            .filter((c) => c.workspaceScope === "DEMO")
            .map((c) => c.id)
        );
        transfers = all.filter((t) => demoContracts.has(t.contractId));
      } else {
        transfers = all;
      }
    } else if (actor.role === "VENDOR") {
      transfers = await v2.listConnectTransfersAndPayouts(actor.organisationId);
    } else if (actor.role === "BUYER") {
      const all = await v2.listConnectTransfersAndPayouts();
      const buyerContracts = new Set(
        (
          await repo.listContractsForUser({
            id: actor.userId,
            organisationId: actor.organisationId,
            role: actor.role,
            email: actor.email,
            displayName: actor.displayName,
            createdAt: "",
          })
        ).map((c) => c.id)
      );
      transfers = all.filter((t) => buyerContracts.has(t.contractId));
    } else {
      transfers = [];
    }

    return NextResponse.json({
      organisation: org,
      transfers,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = (await request.json()) as {
      action?: "onboard" | "transfer";
      vendorOrgId?: string;
      settlementId?: string;
    };

    if (body.action === "onboard") {
      const res = await probeAndOnboardVendorConnectService(
        v2,
        actor,
        body.vendorOrgId || actor.organisationId
      );
      return NextResponse.json(res);
    }

    if (body.action === "transfer" && body.settlementId) {
      const transfer = await createVendorTransferForSettlementService(
        repo,
        v2,
        actor,
        body.settlementId
      );
      return NextResponse.json({ transfer }, { status: 201 });
    }

    throw new DomainError("INVALID_CONNECT_ACTION", 400, "Unsupported Connect action.");
  } catch (err) {
    return jsonError(err);
  }
}
