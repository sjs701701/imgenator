import { createAssetResponse } from "@/server/asset-delivery";
import { assertLoopbackRequest, errorResponse } from "@/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface AssetDownloadRouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: AssetDownloadRouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const { id } = await context.params;
    return await createAssetResponse(id, "attachment");
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
