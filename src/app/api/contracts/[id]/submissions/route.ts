import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertContractAccess } from "@/lib/auth/session";
import { jsonError, requireAuthenticatedContext } from "@/lib/http/api-helpers";
import { enforceRateLimit, getRequestClientKey } from "@/lib/http/rate-limit";
import { DomainError } from "@/lib/types/domain";
import { submitDatasetService } from "@/lib/verification/engine";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, actor } = await requireAuthenticatedContext(request, false);
    const { id } = await context.params;
    const contract = await repo.getContractById(id);
    if (!contract) {
      throw new DomainError("CONTRACT_NOT_FOUND", 404, "Contract not found.");
    }
    const members = await repo.getContractMembers(contract.id);
    assertContractAccess(actor, contract, undefined, members);

    const [submissions, deliverables] = await Promise.all([
      repo.listSubmissions(contract.id),
      repo.listDeliverables(contract.id),
    ]);

    return NextResponse.json({
      submissions,
      deliverables: deliverables.slice(0, 200),
      totalDeliverables: deliverables.length,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { repo, storage, actor } = await requireAuthenticatedContext(request, true);
    enforceRateLimit({
      scope: "dataset-upload",
      key: `${actor.userId}:${getRequestClientKey(request)}`,
      maxRequests: 60,
      windowMs: 60_000,
    });
    const { id } = await context.params;

    const contentType = request.headers.get("content-type") || "";
    let fileName = "";
    let content: Buffer | string = "";
    let isCorrection = false;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        throw new DomainError("MISSING_FILE", 400, "Multipart upload must include a 'file' field.");
      }
      fileName = file.name;
      content = Buffer.from(await file.arrayBuffer());
      isCorrection = String(formData.get("isCorrection") || "false") === "true";
    } else {
      const body = (await request.json()) as {
        fileName?: string;
        content?: string;
        isCorrection?: boolean;
      };
      if (!body.fileName || typeof body.content !== "string") {
        throw new DomainError(
          "INVALID_SUBMISSION_BODY",
          400,
          "Submission must include fileName and string content."
        );
      }
      fileName = body.fileName;
      content = body.content;
      isCorrection = Boolean(body.isCorrection);
    }

    const result = await submitDatasetService(repo, storage, actor, {
      contractId: id,
      fileName,
      content,
      isCorrection,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
