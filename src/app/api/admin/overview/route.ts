import { NextResponse } from "next/server";
import {
  getPublicEnvironmentSummary,
  jsonError,
  requireAuthenticatedContext,
} from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";

export async function GET(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, false);
    if (actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_ADMIN_MONITOR",
        403,
        "Read-only Admin Monitor requires ADMIN role."
      );
    }

    const allContracts = await repo.listAllContractsForAdmin();
    const contracts = actor.isDemoWorkspace
      ? allContracts.filter((c) => c.workspaceScope === "DEMO")
      : allContracts;
    const visibleContractIds = new Set(contracts.map((c) => c.id));
    const visiblePiIds = new Set(
      contracts.map((c) => c.stripePaymentIntentId).filter((v): v is string => Boolean(v))
    );

    const allSettlements = await repo.listAllSettlementsForAdmin();
    const settlements = actor.isDemoWorkspace
      ? allSettlements.filter((s) => visibleContractIds.has(s.contractId))
      : allSettlements;
    const visibleSettlementIds = new Set(settlements.map((s) => s.id));

    const allStripeEvents = await repo.listStripeEvents(50);
    const stripeEvents = actor.isDemoWorkspace
      ? allStripeEvents.filter(
          (e) =>
            (e.settlementId && visibleSettlementIds.has(e.settlementId)) ||
            (e.paymentIntentId && visiblePiIds.has(e.paymentIntentId))
        )
      : allStripeEvents;

    const allAuditEvents = await repo.listRecentAuditEventsForAdmin(50);
    const recentAuditEvents = actor.isDemoWorkspace
      ? allAuditEvents.filter((e) => visibleContractIds.has(e.contractId))
      : allAuditEvents;

    let totalVerifiedBillableMinor = 0;
    let pendingReviews = 0;

    for (const c of contracts) {
      const currentReceipts = (
        await repo.listVerificationReceipts(c.id, false)
      ).filter((r) => r.isCurrent);
      totalVerifiedBillableMinor += currentReceipts
        .filter((r) => r.verdict === "ACCEPTED")
        .reduce((sum, r) => sum + r.billableAmountMinor, 0);
      pendingReviews += currentReceipts.filter(
        (r) => r.verdict === "REVIEW_REQUIRED"
      ).length;
    }

    const activeContracts = contracts.filter(
      (c) => !["CANCELLED", "RELEASED"].includes(c.status)
    ).length;
    const totalAuthorisedMinor = contracts.reduce(
      (sum, c) => sum + c.authorisedAmountMinor,
      0
    );
    const totalCapturedMinor = settlements
      .filter((s) => s.status === "SETTLED")
      .reduce((sum, s) => sum + s.capturedAmountMinor, 0);

    const failedPayments = settlements.filter((s) => s.status === "PAYMENT_FAILED");
    const reconciliationExceptions = settlements.filter(
      (s) => s.status === "RECONCILIATION_REQUIRED"
    );

    return NextResponse.json({
      readOnly: true,
      ...getPublicEnvironmentSummary(),
      metrics: {
        totalContracts: contracts.length,
        activeContracts,
        totalAuthorisedMinor,
        totalVerifiedBillableMinor,
        totalCapturedMinor,
        failedPaymentsCount: failedPayments.length,
        pendingReviewsCount: pendingReviews,
        reconciliationExceptionsCount: reconciliationExceptions.length,
      },
      contracts,
      settlements,
      failedPayments,
      reconciliationExceptions,
      stripeEvents,
      recentAuditEvents,
    });
  } catch (err) {
    return jsonError(err);
  }
}
