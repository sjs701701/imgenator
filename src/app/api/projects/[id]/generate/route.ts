import { generationKindSchema, safeIdentifierSchema } from "@/lib/domain";
import type { JobPayload } from "@/lib/api-contract";
import { readJsonObject } from "@/server/request-validation";
import { getGenerationManager } from "@/server/runtime";
import {
  assertMutationRequest,
  errorResponse,
  LocalRequestError,
} from "@/server/security";
import { toJobView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function optionalText(value: unknown, label: string, maximumLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new LocalRequestError(`${label}이 올바르지 않습니다.`, 400);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maximumLength) {
    throw new LocalRequestError(`${label}은 1자 이상 ${maximumLength}자 이하여야 합니다.`, 400);
  }
  return trimmed;
}

function optionalId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = safeIdentifierSchema.safeParse(value);
  if (!parsed.success) throw new LocalRequestError(`${label}이 올바르지 않습니다.`, 400);
  return parsed.data;
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  try {
    assertMutationRequest(request);
    const projectId = safeIdentifierSchema.safeParse((await context.params).id);
    if (!projectId.success) throw new LocalRequestError("프로젝트 ID가 올바르지 않습니다.", 400);
    const body = await readJsonObject(request);
    const kind = generationKindSchema.safeParse(body.kind);
    if (!kind.success) throw new LocalRequestError("생성 단계가 올바르지 않습니다.", 400);
    const job = await getGenerationManager().start({
      projectId: projectId.data,
      kind: kind.data,
      instruction: optionalText(body.instruction, "요청 문장", 800),
      sourceAssetId: optionalId(body.parentAssetId, "선택 이미지"),
      toneVersionId: optionalId(body.toneVersionId, "톤 버전"),
    });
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
