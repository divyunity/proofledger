import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { ensureContractV2Metadata } from "@/lib/domain/negotiation";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import {
  generateUsageInvoiceService,
  provisionMeteredBillingForContractService,
  reportAcceptedUnitsToBillingMeterService,
} from "@/lib/payments/billing";
import { DomainError } from "@/lib/types/domain";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, undefined, members);

    const [metadata, usageReports, invoices] = await Promise.all([
      ensureContractV2Metadata(v2, contract.id),
      v2.listBillingUsageReports(contract.id),
      v2.listStripeInvoices(contract.id),
    ]);
    return NextResponse.json({ metadata, usageReports, invoices });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, v2, actor } = await requireAuthenticatedContext(request, true);
    const { id } = await context.params;
    const body = (await request.json()) as {
      action?: "provision_billing" | "report_usage" | "generate_invoice";
    };

    if (body.action === "provision_billing") {
      const res = await provisionMeteredBillingForContractService(repo, v2, actor, id);
      return NextResponse.json(res);
    }
    if (body.action === "report_usage") {
      const res = await reportAcceptedUnitsToBillingMeterService(repo, v2, actor, id);
      return NextResponse.json(res);
    }
    if (body.action === "generate_invoice") {
      const invoice = await generateUsageInvoiceService(repo, v2, actor, id);
      return NextResponse.json({ invoice });
    }

    throw new DomainError("INVALID_BILLING_ACTION", 400, "Unsupported billing action.");
  } catch (err) {
    return jsonError(err);
  }
}
