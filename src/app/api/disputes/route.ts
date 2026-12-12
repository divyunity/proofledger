import { NextResponse } from "next/server";
import { openDisputeService } from "@/lib/disputes/dispute-service";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const contractId = url.searchParams.get("contractId") || undefined;

    let disputes = await v2.listDisputes(contractId ? { contractId } : undefined);
    if (actor.role !== "ADMIN") {
      const visibleContractIds = new Set(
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
      disputes = disputes.filter((d) => visibleContractIds.has(d.contractId));
    } else if (actor.isDemoWorkspace) {
      const demoIds = new Set(
        (await repo.listAllContractsForAdmin())
          .filter((c) => c.workspaceScope === "DEMO")
          .map((c) => c.id)
      );
      disputes = disputes.filter((d) => demoIds.has(d.contractId));
    }

    const enriched = await Promise.all(
      disputes.map(async (d) => ({
        ...d,
        messages: await v2.listDisputeMessages(d.id),
      }))
    );
    return NextResponse.json({ disputes: enriched });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const body = await request.json();
    const dispute = await openDisputeService(repo, v2, actor, body);
    return NextResponse.json({ dispute }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
