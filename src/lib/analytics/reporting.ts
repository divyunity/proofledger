import type { ProofLedgerRepository } from "@/lib/db/repository";
import type { V2EcosystemStore } from "@/lib/db/v2-store";
import type { SessionActor } from "@/lib/types/domain";

export interface AnalyticsSnapshot {
  generatedAt: string;
  scopeRole: string;
  totals: {
    totalContracts: number;
    totalContractedMinor: number;
    totalAuthorisedMinor: number;
    totalVerifiedBillableMinor: number;
    totalSettledMinor: number;
    totalRefundedMinor: number;
    totalAdjustmentsMinor: number;
    outstandingBalanceMinor: number;
    vendorNetEarningsMinor: number;
  };
  qualityRates: {
    totalEvaluatedRecords: number;
    acceptedCount: number;
    rejectedCount: number;
    duplicateCount: number;
    reviewRequiredCount: number;
    acceptanceRatePct: number;
    rejectionRatePct: number;
    duplicateRatePct: number;
    reviewRatePct: number;
  };
  operational: {
    openDisputesCount: number;
    totalDisputesCount: number;
    invoicesCount: number;
    refundsCount: number;
    payoutsCount: number;
    failedPaymentsCount: number;
  };
  contractPerformance: Array<{
    contractId: string;
    title: string;
    status: string;
    maximumAmountMinor: number;
    verifiedValueMinor: number;
    settledMinor: number;
    refundedMinor: number;
    acceptanceRatePct: number;
    disputeCount: number;
  }>;
}

export async function computeLiveAnalytics(
  repo: ProofLedgerRepository,
  v2: V2EcosystemStore,
  actor: SessionActor,
  dateFilter?: { from?: string | null; to?: string | null }
): Promise<AnalyticsSnapshot> {
  let allScoped = await repo.listContractsForUser({
    id: actor.userId,
    organisationId: actor.organisationId,
    role: actor.role,
    email: actor.email,
    displayName: actor.displayName,
    createdAt: "",
  });

  if (actor.isDemoWorkspace) {
    allScoped = allScoped.filter((c) => c.workspaceScope === "DEMO");
  }

  const fromIso =
    dateFilter?.from && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter.from)
      ? `${dateFilter.from}T00:00:00.000Z`
      : dateFilter?.from || null;
  const toIso =
    dateFilter?.to && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter.to)
      ? `${dateFilter.to}T23:59:59.999Z`
      : dateFilter?.to || null;

  const contracts = allScoped.filter((c) => {
    if (fromIso && c.createdAt < fromIso) return false;
    if (toIso && c.createdAt > toIso) return false;
    return true;
  });

  let totalContractedMinor = 0;
  let totalAuthorisedMinor = 0;
  let totalVerifiedBillableMinor = 0;
  let totalSettledMinor = 0;
  let totalRefundedMinor = 0;
  let totalAdjustmentsMinor = 0;

  let acceptedCount = 0;
  let rejectedCount = 0;
  let duplicateCount = 0;
  let reviewRequiredCount = 0;

  let invoicesCount = 0;
  let refundsCount = 0;
  let failedPaymentsCount = 0;
  let openDisputesCount = 0;
  let totalDisputesCount = 0;

  const contractPerformance: AnalyticsSnapshot["contractPerformance"] = [];
  const scopedContractIds = new Set<string>();

  for (const c of contracts) {
    scopedContractIds.add(c.id);
    totalContractedMinor += c.maximumAmountMinor;
    totalAuthorisedMinor += c.authorisedAmountMinor;

    const receipts = await repo.listVerificationReceipts(c.id, false);
    const current = receipts.filter((r) => r.isCurrent);
    const currentAccepted = current.filter((r) => r.verdict === "ACCEPTED");
    const cAccepted = currentAccepted.length;
    const cRejected = current.filter((r) => r.verdict === "REJECTED").length;
    const cReview = current.filter((r) => r.verdict === "REVIEW_REQUIRED").length;
    const cDup = receipts.filter((r) => r.verdict === "DUPLICATE").length;

    acceptedCount += cAccepted;
    rejectedCount += cRejected;
    reviewRequiredCount += cReview;
    duplicateCount += cDup;

    const cVerifiedMinor = currentAccepted.reduce(
      (sum, r) => sum + r.billableAmountMinor,
      0
    );
    totalVerifiedBillableMinor += cVerifiedMinor;

    const settlements = await repo.listSettlements(c.id);
    const cSettledMinor = settlements
      .filter((s) => s.status === "SETTLED")
      .reduce((sum, s) => sum + s.capturedAmountMinor, 0);
    totalSettledMinor += cSettledMinor;
    failedPaymentsCount += settlements.filter((s) => s.status === "PAYMENT_FAILED").length;

    const adjs = await v2.listRefundsAndAdjustments(c.id);
    const cRefundMinor = adjs
      .filter((a) => a.kind === "REFUND" && a.status === "SUCCEEDED")
      .reduce((sum, a) => sum + a.amountMinor, 0);
    totalRefundedMinor += cRefundMinor;
    refundsCount += adjs.filter((a) => a.kind === "REFUND").length;
    totalAdjustmentsMinor += adjs
      .filter((a) => a.kind !== "REFUND" && a.status !== "FAILED")
      .reduce(
        (sum, a) =>
          a.kind === "CREDIT_ADJUSTMENT" ? sum + a.amountMinor : sum - a.amountMinor,
        0
      );

    invoicesCount += (await v2.listStripeInvoices(c.id)).length;
    const cDisputes = await v2.listDisputes({ contractId: c.id });
    totalDisputesCount += cDisputes.length;
    openDisputesCount += cDisputes.filter(
      (d) => !["RESOLVED_ACCEPTED", "RESOLVED_REJECTED", "CLOSED"].includes(d.status)
    ).length;

    const cTotalEval = cAccepted + cRejected + cDup + cReview;
    contractPerformance.push({
      contractId: c.id,
      title: c.title,
      status: c.status,
      maximumAmountMinor: c.maximumAmountMinor,
      verifiedValueMinor: cVerifiedMinor,
      settledMinor: cSettledMinor,
      refundedMinor: cRefundMinor,
      acceptanceRatePct:
        cTotalEval > 0 ? Math.round((cAccepted / cTotalEval) * 10000) / 100 : 0,
      disputeCount: cDisputes.length,
    });
  }

  // Filter payouts strictly by scoped contracts (no cross-tenant leakage for Buyer/Reviewer)
  const allTransfers = await v2.listConnectTransfersAndPayouts(
    actor.role === "VENDOR" ? actor.organisationId : undefined
  );
  const payoutsCount = allTransfers.filter((t) => scopedContractIds.has(t.contractId)).length;

  const totalEvaluatedRecords =
    acceptedCount + rejectedCount + duplicateCount + reviewRequiredCount;
  const pct = (n: number) =>
    totalEvaluatedRecords > 0
      ? Math.round((n / totalEvaluatedRecords) * 10000) / 100
      : 0;

  return {
    generatedAt: new Date().toISOString(),
    scopeRole: actor.role,
    totals: {
      totalContracts: contracts.length,
      totalContractedMinor,
      totalAuthorisedMinor,
      totalVerifiedBillableMinor,
      totalSettledMinor,
      totalRefundedMinor,
      totalAdjustmentsMinor,
      outstandingBalanceMinor: Math.max(0, totalVerifiedBillableMinor - totalSettledMinor),
      vendorNetEarningsMinor: Math.max(
        0,
        totalSettledMinor - totalRefundedMinor + totalAdjustmentsMinor
      ),
    },
    qualityRates: {
      totalEvaluatedRecords,
      acceptedCount,
      rejectedCount,
      duplicateCount,
      reviewRequiredCount,
      acceptanceRatePct: pct(acceptedCount),
      rejectionRatePct: pct(rejectedCount),
      duplicateRatePct: pct(duplicateCount),
      reviewRatePct: pct(reviewRequiredCount),
    },
    operational: {
      openDisputesCount,
      totalDisputesCount,
      invoicesCount,
      refundsCount,
      payoutsCount,
      failedPaymentsCount,
    },
    contractPerformance,
  };
}
