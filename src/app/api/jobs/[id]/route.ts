import { safeIdentifierSchema } from "@/lib/domain";
import type { JobPayload } from "@/lib/api-contract";
import { getGenerationManager } from "@/server/runtime";
import { assertLoopbackRequest, errorResponse, LocalRequestError } from "@/server/security";
import { toJobView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const jobId = safeIdentifierSchema.safeParse((await context.params).id);
    if (!jobId.success) throw new LocalRequestError("작업 ID가 올바르지 않습니다.", 400);
    const job = await getGenerationManager().findJob(jobId.data);
    if (!job) throw new LocalRequestError("생성 작업을 찾을 수 없습니다.", 404);
    const payload: JobPayload = { job: toJobView(job) };
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
