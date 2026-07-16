import { canvasPresetSchema, outputModeSchema } from "@/lib/domain";
import type { ProjectPayload, ProjectsPayload } from "@/lib/api-contract";
import { getProjectStore } from "@/server/runtime";
import { inspectImageBuffer } from "@/server/image-processing";
import { requireFormText } from "@/server/request-validation";
import {
  assertLoopbackRequest,
  assertMutationRequest,
  errorResponse,
  LocalRequestError,
} from "@/server/security";
import { toProjectView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;

function noStoreError(error: unknown): Response {
  const response = errorResponse(error);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: Request): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const payload: ProjectsPayload = {
      projects: (await getProjectStore().listProjects()).map(toProjectView),
    };
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return noStoreError(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertMutationRequest(request);
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch (error) {
      throw new LocalRequestError("프로젝트 입력 내용을 읽지 못했습니다.", 400, { cause: error });
    }
    const reference = formData.get("reference");
    if (!(reference instanceof File) || reference.size === 0) {
      throw new LocalRequestError("JPG 또는 PNG 레퍼런스 이미지를 선택해 주세요.", 400);
    }
    if (reference.type !== "image/jpeg" && reference.type !== "image/png") {
      throw new LocalRequestError("레퍼런스 이미지는 JPG 또는 PNG만 지원합니다.", 415);
    }
    if (reference.size > MAX_REFERENCE_BYTES) {
      throw new LocalRequestError("레퍼런스 이미지는 20MB 이하여야 합니다.", 413);
    }
    if (reference.name.includes("/") || reference.name.includes("\\")) {
      throw new LocalRequestError("레퍼런스 이미지 파일 이름이 올바르지 않습니다.", 400);
    }

    const outputMode = outputModeSchema.safeParse(formData.get("outputMode"));
    const canvasPreset = canvasPresetSchema.safeParse(formData.get("canvasPreset"));
    if (!outputMode.success || !canvasPreset.success) {
      throw new LocalRequestError("출력 방식 또는 화면 비율이 올바르지 않습니다.", 400);
    }
    const referenceData = Buffer.from(await reference.arrayBuffer());
    try {
      const inspection = await inspectImageBuffer(referenceData);
      if (inspection.mimeType !== reference.type) {
        throw new LocalRequestError("파일 내용과 이미지 형식이 일치하지 않습니다.", 415);
      }
    } catch (error) {
      if (error instanceof LocalRequestError) throw error;
      throw new LocalRequestError("손상되지 않은 JPG 또는 PNG 이미지를 선택해 주세요.", 415, {
        cause: error,
      });
    }
    const project = await getProjectStore().createProject({
      name: requireFormText(formData, "name", "프로젝트 이름", 120),
      assetType: requireFormText(formData, "assetType", "에셋 유형", 120),
      concept: requireFormText(formData, "concept", "컨셉 설명", 8_000),
      outputMode: outputMode.data,
      canvasPreset: canvasPreset.data,
      referenceImage: {
        originalFileName: reference.name,
        data: referenceData,
      },
    });
    const payload: ProjectPayload = { project: toProjectView(project) };
    return Response.json(payload, {
      status: 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return noStoreError(error);
  }
}
