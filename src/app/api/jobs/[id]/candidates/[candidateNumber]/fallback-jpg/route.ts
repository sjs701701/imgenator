import { candidateNumberSchema, safeIdentifierSchema } from "@/lib/domain";
import { createFallbackJpgResponse } from "@/server/fallback-jpg";
import { assertLoopbackRequest, errorResponse, LocalRequestError } from "@/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string; candidateNumber: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const params = await context.params;
    const jobId = safeIdentifierSchema.safeParse(params.id);
    const candidateNumber = candidateNumberSchema.safeParse(Number(params.candidateNumber));
    if (!jobId.success || !candidateNumber.success) {
      throw new LocalRequestError("JPG 저장 요청이 올바르지 않습니다.", 400);
    }
    return await createFallbackJpgResponse(jobId.data, candidateNumber.data);
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
