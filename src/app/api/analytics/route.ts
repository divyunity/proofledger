import { NextResponse } from "next/server";
import { computeLiveAnalytics } from "@/lib/analytics/reporting";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { escapeCsvCell } from "@/lib/utils";

export async function GET(request: Request) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const url = new URL(request.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const format = url.searchParams.get("format")?.toLowerCase() || "json";

    const analytics = await computeLiveAnalytics(repo, v2, actor, { from, to });

    if (format === "csv") {
      const header =
        "contract_id,title,status,maximum_amount_minor,verified_value_minor,settled_minor,refunded_minor,acceptance_rate_pct,dispute_count";
      const rows = analytics.contractPerformance.map((r) =>
        [
          escapeCsvCell(r.contractId),
          escapeCsvCell(r.title),
          escapeCsvCell(r.status),
          escapeCsvCell(r.maximumAmountMinor),
          escapeCsvCell(r.verifiedValueMinor),
          escapeCsvCell(r.settledMinor),
          escapeCsvCell(r.refundedMinor),
          escapeCsvCell(r.acceptanceRatePct),
          escapeCsvCell(r.disputeCount),
        ].join(",")
      );
      return new NextResponse([header, ...rows].join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="proofledger-analytics.csv"`,
        },
      });
    }

    return NextResponse.json(analytics);
  } catch (err) {
    return jsonError(err);
  }
}
