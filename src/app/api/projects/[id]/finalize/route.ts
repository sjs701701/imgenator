import type { ProjectPayload } from "@/lib/api-contract";
import { getProjectStore } from "@/server/runtime";
import { readJsonObject, requireSafeId } from "@/server/request-validation";
import {
  assertMutationRequest,
  errorResponse,
  LocalRequestError,
} from "@/server/security";
import { toProjectView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface FinalizeRouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: FinalizeRouteContext): Promise<Response> {
  try {
    assertMutationRequest(request);
    const { id: rawId } = await context.params;
    const id = requireSafeId(rawId, "프로젝트 ID");
    const body = await readJsonObject(request);
    const assetId = requireSafeId(body.assetId, "이미지 ID");
    const projectBefore = await getProjectStore().getProject(id);
    if (projectBefore === null) throw new LocalRequestError("프로젝트를 찾을 수 없습니다.", 404);
    const asset = projectBefore.assets.find((candidate) => candidate.id === assetId);
    if (!asset || asset.role === "reference") {
      throw new LocalRequestError("최종 톤으로 확정할 후보를 찾을 수 없습니다.", 404);
    }
    if (asset.processed === null) {
      throw new LocalRequestError("후처리가 끝난 후보만 최종 톤으로 확정할 수 있습니다.", 409);
    }
    if (projectBefore.toneVersions.some((tone) => tone.sourceAssetId === asset.id)) {
      throw new LocalRequestError("이미 확정된 Tone 버전입니다.", 409);
    }

    await getProjectStore().finalizeTone(id, assetId);
    const project = await getProjectStore().getProject(id);
    if (project === null) throw new Error(`Project disappeared after tone finalization: ${id}`);
    const payload: ProjectPayload = { project: toProjectView(project) };
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
