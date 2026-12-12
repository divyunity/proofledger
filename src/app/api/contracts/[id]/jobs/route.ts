import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { DomainError } from "@/lib/types/domain";
import { runVerificationService } from "@/lib/verification/engine";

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
    const jobs = await v2.listBackgroundJobs(contract.id);
    return NextResponse.json({ jobs });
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
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, ["BUYER", "VENDOR", "REVIEWER"], members);

    const body = (await request.json().catch(() => ({}))) as {
      submissionId?: string;
      mode?: "sync" | "async";
    };
    const job = await v2.createBackgroundJob({
      jobType: "BATCH_VERIFICATION",
      contractId: contract.id,
      payload: { submissionId: body.submissionId ?? null },
    });

    const runningJob = await v2.updateBackgroundJob({
      id: job.id,
      status: "RUNNING",
      progressPct: 25,
    });

    if (body.mode === "async") {
      setImmediate(async () => {
        try {
          const summary = await runVerificationService(
            repo,
            actor,
            contract.id,
            body.submissionId
          );
          await v2.updateBackgroundJob({
            id: job.id,
            status: "COMPLETED",
            progressPct: 100,
            result: summary as unknown as Record<string, unknown>,
          });
        } catch (err) {
          await v2.updateBackgroundJob({
            id: job.id,
            status: "FAILED",
            progressPct: 25,
            errorMessage: err instanceof Error ? err.message : "Job failed",
          });
        }
      });
      return NextResponse.json({ job: runningJob, queued: true }, { status: 202 });
    }

    try {
      const summary = await runVerificationService(
        repo,
        actor,
        contract.id,
        body.submissionId
      );
      const completed = await v2.updateBackgroundJob({
        id: job.id,
        status: "COMPLETED",
        progressPct: 100,
        result: summary as unknown as Record<string, unknown>,
      });
      return NextResponse.json({ job: completed, summary });
    } catch (err) {
      const failed = await v2.updateBackgroundJob({
        id: job.id,
        status: "FAILED",
        progressPct: 25,
        errorMessage: err instanceof Error ? err.message : "Job failed",
      });
      return NextResponse.json(
        { job: failed, error: { code: "JOB_FAILED", message: failed.errorMessage } },
        { status: 400 }
      );
    }
  } catch (err) {
    return jsonError(err);
  }
}
