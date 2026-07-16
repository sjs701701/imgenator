import "server-only";

import { readFile } from "node:fs/promises";

import sharp from "sharp";

import type { CandidateNumber } from "@/lib/domain";
import type { GenerationManager } from "@/server/generation-manager";
import { findPreservedRawPath } from "@/server/preserved-raw";
import type { ProjectStore } from "@/server/project-store";
import { getGenerationManager, getProjectStore } from "@/server/runtime";
import { LocalRequestError } from "@/server/security";

export async function createFallbackJpgResponse(
  jobId: string,
  candidateNumber: CandidateNumber,
  dependencies: {
    manager: Pick<GenerationManager, "findJob">;
    store: ProjectStore;
  } = {
    manager: getGenerationManager(),
    store: getProjectStore(),
  },
): Promise<Response> {
  const job = await dependencies.manager.findJob(jobId);
  if (!job) throw new LocalRequestError("생성 작업을 찾을 수 없습니다.", 404);
  const candidate = job.candidates.find(
    (item) => item.candidateNumber === candidateNumber,
  );
  if (candidate?.status !== "failed" || !candidate.fallbackJpgAvailable) {
    throw new LocalRequestError("JPG로 저장할 보존 원본이 없습니다.", 404);
  }

  const rawPath = await findPreservedRawPath(
    dependencies.store,
    job.projectId,
    job.id,
    candidateNumber,
  );
  if (!rawPath) throw new LocalRequestError("보존된 생성 원본을 찾을 수 없습니다.", 404);
  const jpeg = await sharp(await readFile(rawPath))
    .flatten({ background: "#FFFFFF" })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
    .toBuffer();

  return new Response(new Uint8Array(jpeg), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="tone-studio-${job.id}-candidate-${candidateNumber}-original.jpg"`,
      "Content-Length": String(jpeg.byteLength),
      "Content-Type": "image/jpeg",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
