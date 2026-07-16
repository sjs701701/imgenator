import { candidateNumberSchema, safeIdentifierSchema } from "@/lib/domain";
import type { JobPayload } from "@/lib/api-contract";
import { readJsonObject } from "@/server/request-validation";
import { getGenerationManager } from "@/server/runtime";
import { assertMutationRequest, errorResponse, LocalRequestError } from "@/server/security";
import { toJobView } from "@/server/view-model";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  try {
    assertMutationRequest(request);
    const jobId = safeIdentifierSchema.safeParse((await context.params).id);
    if (!jobId.success) throw new LocalRequestError("작업 ID가 올바르지 않습니다.", 400);
    const body = await readJsonObject(request);
    const candidateNumber = candidateNumberSchema.safeParse(body.candidateNumber);
    if (!candidateNumber.success) throw new LocalRequestError("후보 번호가 올바르지 않습니다.", 400);
    const mode = z.enum(["regenerate", "postprocess"]).safeParse(body.mode ?? "regenerate");
    if (!mode.success) throw new LocalRequestError("다시 시도 방식이 올바르지 않습니다.", 400);
    const manager = getGenerationManager();
    const job =
      mode.data === "postprocess"
        ? await manager.retryPostProcessing(jobId.data, candidateNumber.data)
        : await manager.retry(jobId.data, candidateNumber.data);
    const payload: JobPayload = { job: toJobView(job) };
    return Response.json(payload, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
