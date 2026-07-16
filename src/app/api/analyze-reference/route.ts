import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getCodexBridge } from "@/server/codex/bridge";
import { isCodexBridgeError } from "@/server/codex/errors";
import { inspectImageBuffer } from "@/server/image-processing";
import {
  buildReferenceAnalysisPrompt,
  normalizeReferenceAnalysis,
  REFERENCE_ANALYSIS_OUTPUT_SCHEMA,
} from "@/server/reference-analysis-prompt";
import {
  assertMutationRequest,
  errorResponse,
  LocalRequestError,
} from "@/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png"]);

function analysisErrorResponse(error: unknown): Response {
  let response: Response;

  if (error instanceof LocalRequestError) {
    response = errorResponse(error);
  } else if (isCodexBridgeError(error)) {
    switch (error.code) {
      case "ACCOUNT_NOT_CHATGPT":
      case "IMAGE_GENERATION_UNAVAILABLE":
      case "APP_SERVER_UNAVAILABLE":
      case "APP_SERVER_EXITED":
        response = Response.json(
          { error: "ChatGPT 이미지 분석을 사용할 수 없습니다. 로그인 상태를 확인한 뒤 다시 시도해 주세요." },
          { status: 503 },
        );
        break;
      case "REQUEST_TIMEOUT":
        response = Response.json(
          { error: "레퍼런스 이미지 분석 시간이 초과되었습니다. 다시 시도해 주세요." },
          { status: 504 },
        );
        break;
      case "ABORTED":
        response = Response.json(
          { error: "레퍼런스 이미지 분석이 중단되었습니다. 다시 시도해 주세요." },
          { status: 408 },
        );
        break;
      default:
        response = Response.json(
          { error: "레퍼런스 이미지 분석을 완료하지 못했습니다. 다시 시도해 주세요." },
          { status: 502 },
        );
    }
  } else {
    response = Response.json(
      { error: "레퍼런스 이미지 분석 중 문제가 발생했습니다. 다시 시도해 주세요." },
      { status: 500 },
    );
  }

  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function readValidatedImage(request: Request): Promise<{
  data: Buffer;
  extension: ".jpg" | ".png";
}> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (error) {
    throw new LocalRequestError("레퍼런스 이미지 요청을 읽지 못했습니다.", 400, { cause: error });
  }

  const reference = formData.get("reference");
  if (!(reference instanceof File) || reference.size === 0) {
    throw new LocalRequestError("분석할 JPG 또는 PNG 레퍼런스 이미지를 선택해 주세요.", 400);
  }
  if (!ALLOWED_MIME_TYPES.has(reference.type)) {
    throw new LocalRequestError("레퍼런스 이미지는 JPG 또는 PNG만 지원합니다.", 415);
  }
  if (reference.size > MAX_REFERENCE_BYTES) {
    throw new LocalRequestError("레퍼런스 이미지는 20MB 이하여야 합니다.", 413);
  }

  const data = Buffer.from(await reference.arrayBuffer());
  try {
    const inspection = await inspectImageBuffer(data);
    if (inspection.mimeType !== reference.type) {
      throw new LocalRequestError("파일 내용과 이미지 형식이 일치하지 않습니다.", 415);
    }
    return {
      data,
      extension: inspection.format === "jpeg" ? ".jpg" : ".png",
    };
  } catch (error) {
    if (error instanceof LocalRequestError) throw error;
    throw new LocalRequestError("정상적인 JPG 또는 PNG 이미지를 선택해 주세요.", 415, {
      cause: error,
    });
  }
}

export async function POST(request: Request): Promise<Response> {
  let temporaryDirectory: string | null = null;

  try {
    assertMutationRequest(request);
    const reference = await readValidatedImage(request);

    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "tone-studio-reference-"));
    const temporaryImagePath = path.join(
      temporaryDirectory,
      `reference${reference.extension}`,
    );
    await writeFile(temporaryImagePath, reference.data, {
      flag: "wx",
      mode: 0o600,
    });

    const result = await getCodexBridge().analyzeImage({
      prompt: buildReferenceAnalysisPrompt(),
      cwd: process.cwd(),
      localImagePath: temporaryImagePath,
      outputSchema: REFERENCE_ANALYSIS_OUTPUT_SCHEMA,
      signal: request.signal,
    });
    const analysis = normalizeReferenceAnalysis(result);

    return Response.json(
      analysis,
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return analysisErrorResponse(error);
  } finally {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
