import type { BootstrapPayload, CodexStatusView } from "@/lib/api-contract";
import { getCodexBridge } from "@/server/codex/bridge";
import { getGenerationManager, getProjectStore } from "@/server/runtime";
import {
  assertLoopbackRequest,
  errorResponse,
  getSessionCookie,
  getSessionToken,
} from "@/server/security";
import { toProjectView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function codexStatus(): Promise<CodexStatusView> {
  try {
    const readiness = await getCodexBridge().getReadiness();
    return {
      connected: true,
      accountType: readiness.accountType,
      planType: readiness.planType,
      imageGeneration: readiness.imageGeneration,
      message: null,
    };
  } catch (error) {
    return {
      connected: false,
      accountType: null,
      planType: null,
      imageGeneration: false,
      message: error instanceof Error ? error.message : "Codex 연결 상태를 확인하지 못했습니다.",
    };
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    await getGenerationManager().initialize();
    const [projects, codex] = await Promise.all([
      getProjectStore().listProjects(),
      codexStatus(),
    ]);
    const token = getSessionToken();
    const payload: BootstrapPayload = {
      csrfToken: token,
      codex,
      projects: projects.map(toProjectView),
    };
    return Response.json(payload, {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": getSessionCookie(token),
      },
    });
  } catch (error) {
    const response = errorResponse(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
