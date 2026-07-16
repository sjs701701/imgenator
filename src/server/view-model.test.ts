import { describe, expect, it, vi } from "vitest";

import { toneProjectSchema, type GenerationJob } from "@/lib/domain";

vi.mock("server-only", () => ({}));

import { toJobView, toProjectView } from "./view-model";

const createdAt = "2026-07-16T00:00:00.000Z";

function generationJob(status: GenerationJob["status"] = "generating"): GenerationJob {
  return {
    id: "job-1",
    projectId: "project-1",
    kind: "initial",
    status,
    outputMode: "transparent-png",
    canvasPreset: "square",
    instruction: "Create a clay calendar icon",
    parentJobId: null,
    sourceAssetId: null,
    toneVersionId: null,
    prompts: [
      { candidateNumber: 1, prompt: "first prompt", referenceImagePaths: ["C:/secret/ref.png"] },
      { candidateNumber: 2, prompt: "second prompt", referenceImagePaths: ["C:/secret/ref.png"] },
    ],
    candidates: [
      { candidateNumber: 1, status: "queued", assetId: null, error: null },
      { candidateNumber: 2, status: "queued", assetId: null, error: null },
    ],
    createdAt,
    updatedAt: createdAt,
    startedAt: createdAt,
    completedAt: null,
  };
}

describe("client-safe view model", () => {
  it("normalizes job identifiers and statuses without exposing internal image paths", () => {
    const job = generationJob();
    const project = toneProjectSchema.parse({
      schemaVersion: 1,
      id: "project-1",
      name: "Icon family",
      assetType: "icon",
      concept: "Rounded clay icons",
      outputMode: "transparent-png",
      canvasPreset: "square",
      referenceAssetId: "asset-reference",
      selectedAssetId: null,
      activeToneVersionId: null,
      jobs: [job],
      assets: [
        {
          id: "asset-reference",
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
            byteLength: 100,
            width: 16,
            height: 16,
            hasAlpha: false,
          },
          processed: null,
          createdAt,
        },
        {
          id: "asset-candidate",
          projectId: "project-1",
          jobId: "job-1",
          role: "candidate",
          candidateNumber: 1,
          outputMode: "transparent-png",
          toneVersionId: null,
          originalFileName: "candidate.png",
          raw: {
            relativePath: "data/projects/project-1/raw/candidate.png",
            mimeType: "image/png",
            byteLength: 120,
            width: 16,
            height: 16,
            hasAlpha: false,
          },
          processed: null,
          createdAt,
        },
      ],
      toneVersions: [],
      createdAt,
      updatedAt: createdAt,
    });

    const view = toProjectView(project);
    const candidate = view.assets.find((asset) => asset.id === "asset-candidate");
    const serialized = JSON.stringify(view);

    expect(candidate?.generationId).toBe("job-1");
    expect(candidate?.status).toBe("running");
    expect(candidate?.downloadReady).toBe(false);
    expect(serialized).not.toContain("relativePath");
    expect(serialized).not.toContain("data/projects");
    expect(serialized).not.toContain("C:/secret");
    expect(serialized).not.toContain("processed");
  });

  it("normalizes post-processing for the existing UI contract", () => {
    expect(toJobView(generationJob("post-processing"))).toMatchObject({
      id: "job-1",
      status: "postprocessing",
      completedCount: 0,
      expectedCount: 2,
    });
  });
});
