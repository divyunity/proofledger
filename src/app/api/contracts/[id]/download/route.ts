import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { releaseVerifiedDatasetService } from "@/lib/integrity/verify";
import { escapeCsvCell } from "@/lib/utils";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, storage, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const format = request.nextUrl.searchParams.get("format")?.toLowerCase() || "json";

    const exportData = await releaseVerifiedDatasetService(repo, storage, actor, id, v2);

    if (format === "csv") {
      const header = "billable_identity,record_id,label,receipt_id,evidence_hash,billable_amount_minor";
      const rows = exportData.records.map((r) => {
        const recordId = String(r.payload.record_id ?? "");
        const label = String(r.payload.label ?? "");
        return [
          escapeCsvCell(r.billableIdentity),
          escapeCsvCell(recordId),
          escapeCsvCell(label),
          escapeCsvCell(r.receiptId),
          escapeCsvCell(r.evidenceHash),
          escapeCsvCell(r.billableAmountMinor),
        ].join(",");
      });
      const csv = [header, ...rows].join("\n");
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="proofledger-${id}-verified.csv"`,
        },
      });
    }

    return new NextResponse(JSON.stringify(exportData, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="proofledger-${id}-verified.json"`,
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
