import { describe, expect, it } from "vitest";

import {
  deriveJobStatus,
  safeIdentifierSchema,
  toneProjectSchema,
  type GenerationCandidate,
} from "./domain";

const candidate = (
  candidateNumber: 1 | 2,
  status: GenerationCandidate["status"],
): GenerationCandidate => ({
  candidateNumber,
  status,
  assetId: status === "completed" ? `asset-${candidateNumber}` : null,
  error: status === "failed" ? `candidate ${candidateNumber} failed` : null,
});

describe("domain contracts", () => {
  it("derives partial completion without hiding a successful candidate", () => {
    expect(deriveJobStatus([candidate(1, "completed"), candidate(2, "failed")])).toBe("partial");
    expect(deriveJobStatus([candidate(1, "completed"), candidate(2, "completed")])).toBe(
      "completed",
    );
  });

  it("rejects identifiers that could escape a project directory", () => {
    expect(safeIdentifierSchema.safeParse("../another-project").success).toBe(false);
    expect(safeIdentifierSchema.safeParse("project/child").success).toBe(false);
    expect(safeIdentifierSchema.safeParse("project-safe_1").success).toBe(true);
  });

  it("rejects an active tone version that is not preserved in the project", () => {
    const result = toneProjectSchema.safeParse({
      schemaVersion: 1,
      id: "project-1",
      name: "Icons",
      assetType: "icon",
      concept: "Soft clay icons",
      outputMode: "jpg",
      canvasPreset: "square",
      referenceAssetId: "reference-1",
      selectedAssetId: null,
      activeToneVersionId: "tone-missing",
      jobs: [],
      assets: [
        {
          id: "reference-1",
          projectId: "project-1",
          jobId: null,
          role: "reference",
          candidateNumber: null,
          outputMode: null,
          toneVersionId: null,
          originalFileName: "reference.png",
          raw: {
            relativePath: "data/projects/project-1/raw/reference.png",
            mimeType: "image/png",
            byteLength: 10,
            width: 16,
            height: 16,
            hasAlpha: false,
          },
          processed: null,
          createdAt: "2026-07-16T00:00:00.000Z",
        },
      ],
      toneVersions: [],
      createdAt: "2026-07-16T00:00:00.000Z",
      updatedAt: "2026-07-16T00:00:00.000Z",
    });

    expect(result.success).toBe(false);
  });
});
