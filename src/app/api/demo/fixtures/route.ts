import { NextResponse } from "next/server";
import { z } from "zod";
import { createContractService } from "@/lib/domain/contracts";
import { getAllFixtureBundles } from "@/lib/fixtures/datasets";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { resolvePaymentGateway } from "@/lib/payments/gateway";
import { authorizeContractService } from "@/lib/payments/settlement";
import { DomainError, type SessionActor } from "@/lib/types/domain";
import { runVerificationService, submitDatasetService } from "@/lib/verification/engine";

const fixtureActionSchema = z.object({
  action: z.enum([
    "load_benchmark_a",
    "load_benchmark_b",
    "load_zero_acceptance",
    "load_sub_minimum",
    "reset_demo",
  ]),
  autoSubmitAndVerify: z.boolean().optional().default(true),
  autoAuthorizeInSimulator: z.boolean().optional().default(true),
});

export async function GET(request: Request) {
  try {
    await requireAuthenticatedContext(request, false);
    const bundles = getAllFixtureBundles().map((b) => ({
      key: b.key,
      name: b.name,
      description: b.description,
      expectedSummary: b.expectedSummary,
      submissionFileName: b.submissionFileName,
      hasCorrectionPatch: Boolean(b.correctionJson),
    }));
    return NextResponse.json({ fixtures: bundles });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, true);
    if (!actor.isDemoWorkspace) {
      throw new DomainError(
        "DEMO_WORKSPACE_ONLY",
        403,
        "Demo fixture actions are restricted to the isolated synthetic demo workspace."
      );
    }

    const body = await request.json();
    const parsed = fixtureActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_FIXTURE_ACTION", message: "Invalid fixture action." } },
        { status: 400 }
      );
    }

    const { action, autoSubmitAndVerify, autoAuthorizeInSimulator } = parsed.data;

    if (action === "reset_demo") {
      if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
        throw new DomainError(
          "FORBIDDEN_FIXTURE_RESET",
          403,
          "Only Demo Buyer or Demo Admin can reset synthetic demo fixtures."
        );
      }
      const result = await repo.resetDemoFixturesOnly();
      return NextResponse.json({
        action,
        ...result,
        note: "Real Stripe sandbox transaction history (if any) is preserved untouched.",
      });
    }

    if (actor.role !== "BUYER" && actor.role !== "ADMIN") {
      throw new DomainError(
        "FORBIDDEN_FIXTURE_LOAD",
        403,
        "Switch to Demo Buyer (or Admin) to provision a synthetic contract fixture."
      );
    }

    const keyMap = {
      load_benchmark_a: "benchmark_a",
      load_benchmark_b: "benchmark_b",
      load_zero_acceptance: "zero_acceptance",
      load_sub_minimum: "sub_minimum",
    } as const;
    const bundle = getAllFixtureBundles().find((b) => b.key === keyMap[action]);
    if (!bundle) {
      throw new DomainError("FIXTURE_NOT_FOUND", 404, "Fixture bundle not found.");
    }

    const buyerUser = await repo.getUserById("usr-buyer-demo");
    const vendorUser = await repo.getUserById("usr-vendor-demo");
    if (!buyerUser || !vendorUser) {
      throw new DomainError("DEMO_USERS_MISSING", 500, "Demo fixture users are not seeded.");
    }
    const buyerActor: SessionActor = {
      userId: buyerUser.id,
      organisationId: buyerUser.organisationId,
      role: "BUYER",
      email: buyerUser.email,
      displayName: buyerUser.displayName,
      isDemoWorkspace: true,
    };

    const vendorActor: SessionActor = {
      userId: vendorUser.id,
      organisationId: vendorUser.organisationId,
      role: "VENDOR",
      email: vendorUser.email,
      displayName: vendorUser.displayName,
      isDemoWorkspace: true,
    };

    const { contract } = await createContractService(repo, buyerActor, bundle.contractInput);

    let paymentIntent = null;
    let updatedContract = contract;
    let verificationSummary = null;

    if (autoAuthorizeInSimulator) {
      const gateway = resolvePaymentGateway(repo);
      if (gateway.kind === "LOCAL_SIMULATOR") {
        const authRes = await authorizeContractService(repo, gateway, buyerActor, contract.id, {
          confirmInSimulator: true,
          simulatorOutcome: "SUCCEEDED_AUTH",
        });
        updatedContract = authRes.contract;
        paymentIntent = authRes.paymentIntent;

        if (autoSubmitAndVerify && updatedContract.status === "AUTHORISED") {
          const subRes = await submitDatasetService(repo, storage, vendorActor, {
            contractId: updatedContract.id,
            fileName: bundle.submissionFileName,
            content: bundle.submissionJson,
            isCorrection: false,
          });
          verificationSummary = await runVerificationService(
            repo,
            buyerActor,
            updatedContract.id,
            subRes.submission.id
          );
          updatedContract = (await repo.getContractById(updatedContract.id))!;
        }
      }
    }

    return NextResponse.json(
      {
        action,
        contract: updatedContract,
        paymentIntent,
        verificationSummary,
        fixture: {
          key: bundle.key,
          name: bundle.name,
          expectedSummary: bundle.expectedSummary,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return jsonError(err);
  }
}
