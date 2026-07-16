import { createAssetResponse } from "@/server/asset-delivery";
import { assertLoopbackRequest, errorResponse } from "@/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface AssetRouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: AssetRouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const { id } = await context.params;
    return await createAssetResponse(id, "inline");
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
