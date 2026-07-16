import type { ProjectPayload } from "@/lib/api-contract";
import { getProjectStore } from "@/server/runtime";
import { requireSafeId } from "@/server/request-validation";
import {
  assertLoopbackRequest,
  errorResponse,
  LocalRequestError,
} from "@/server/security";
import { toProjectView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ProjectRouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: ProjectRouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const { id: rawId } = await context.params;
    const id = requireSafeId(rawId, "프로젝트 ID");
    const project = await getProjectStore().getProject(id);
    if (project === null) throw new LocalRequestError("프로젝트를 찾을 수 없습니다.", 404);
    const payload: ProjectPayload = { project: toProjectView(project) };
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
