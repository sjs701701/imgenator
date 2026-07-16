import "server-only";

import { access } from "node:fs/promises";
import path from "node:path";

import type { CandidateNumber } from "@/lib/domain";
import type { ProjectStore } from "@/server/project-store";

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

export async function findPreservedRawPath(
  store: ProjectStore,
  projectId: string,
  jobId: string,
  candidateNumber: CandidateNumber,
): Promise<string | null> {
  const failedRoot = path.resolve(store.projectsRoot, projectId, "failed");
  const projectRoot = path.resolve(store.projectsRoot, projectId);
  const relative = path.relative(projectRoot, failedRoot);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("보존 원본 경로가 프로젝트 밖을 가리킵니다.");
  }

  for (const extension of [".png", ".jpg"] as const) {
    const candidatePath = path.join(
      failedRoot,
      `${jobId}-candidate-${candidateNumber}-source${extension}`,
    );
    try {
      await access(candidatePath);
      return candidatePath;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  return null;
}
