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

interface SelectRouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: SelectRouteContext): Promise<Response> {
  try {
    assertMutationRequest(request);
    const { id: rawId } = await context.params;
    const id = requireSafeId(rawId, "프로젝트 ID");
    const body = await readJsonObject(request);
    const assetId = requireSafeId(body.assetId, "이미지 ID");
    const asset = await getProjectStore().findAsset(id, assetId);
    if (asset === null) throw new LocalRequestError("후보 이미지를 찾을 수 없습니다.", 404);
    if (asset.role === "reference") {
      throw new LocalRequestError("레퍼런스 이미지는 후보로 선택할 수 없습니다.", 409);
    }
    if (asset.processed === null) {
      throw new LocalRequestError("후처리가 끝난 후보만 선택할 수 있습니다.", 409);
    }
    const project = await getProjectStore().updateProject(id, { selectedAssetId: assetId });
    const payload: ProjectPayload = { project: toProjectView(project) };
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
