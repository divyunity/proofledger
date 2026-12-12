import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  createFinancialAdjustmentService,
  issueSettlementRefundService,
} from "@/lib/payments/refunds-and-connect";
import { DomainError } from "@/lib/types/domain";

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const contractId = url.searchParams.get("contractId") || undefined;

    let items = await v2.listRefundsAndAdjustments(contractId);
    if (actor.role !== "ADMIN") {
      const visible = new Set(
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
      items = items.filter((r) => visible.has(r.contractId));
    } else if (actor.isDemoWorkspace) {
      const demoIds = new Set(
        (await repo.listAllContractsForAdmin())
          .filter((c) => c.workspaceScope === "DEMO")
          .map((c) => c.id)
      );
      items = items.filter((r) => demoIds.has(r.contractId));
    }
    return NextResponse.json({ refundsAndAdjustments: items });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = (await request.json()) as Record<string, unknown>;

    if (body.kind === "CREDIT_ADJUSTMENT" || body.kind === "DEBIT_ADJUSTMENT") {
      const adj = await createFinancialAdjustmentService(repo, v2, actor, body);
      return NextResponse.json({ record: adj }, { status: 201 });
    }
    if (!body.kind || body.kind === "REFUND") {
      const refund = await issueSettlementRefundService(repo, v2, actor, body);
      return NextResponse.json({ record: refund }, { status: 201 });
    }
    throw new DomainError("INVALID_KIND", 400, "Unsupported refund/adjustment kind.");
  } catch (err) {
    return jsonError(err);
  }
}
