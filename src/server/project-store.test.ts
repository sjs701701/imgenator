import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";

import type { GenerationJob } from "@/lib/domain";
import { buildInitialPrompts } from "@/server/prompt-builder";

import { ProjectStore } from "./project-store";

const temporaryDirectories: string[] = [];

async function temporaryWorkspace(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "tone-studio-store-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function pngBuffer(background = "#F0F0F0"): Promise<Buffer> {
  return await sharp({
    create: { width: 24, height: 24, channels: 3, background },
  })
    .png()
    .toBuffer();
}

async function jpegBuffer(): Promise<Buffer> {
  return await sharp({
    create: { width: 24, height: 24, channels: 3, background: "#AA5533" },
  })
    .jpeg()
    .toBuffer();
}

describe("ProjectStore", () => {
  it("atomically preserves project, raw, processed, and immutable tone export data", async () => {
    const workspaceRoot = await temporaryWorkspace();
    let nextId = 0;
    let tick = 0;
    const store = new ProjectStore({
      workspaceRoot,
      idFactory: () => `fixed-${++nextId}`,
      now: () => new Date(Date.UTC(2026, 6, 16, 0, 0, tick++)),
    });
    const project = await store.createProject({
      name: "Product icons",
      assetType: "icon",
      concept: "Warm, rounded clay icons",
      outputMode: "jpg",
      canvasPreset: "square",
      referenceImage: { originalFileName: "reference.png", data: await pngBuffer() },
    });
    const reference = project.assets[0];
    const prompts = buildInitialPrompts({
      concept: project.concept,
      outputMode: project.outputMode,
      canvasPreset: project.canvasPreset,
      accumulatedInstructions: [],
      referenceImagePath: store.getAssetAbsolutePath(project.id, reference.raw),
    });
    const createdAt = "2026-07-16T00:01:00.000Z";
    const queuedJob: GenerationJob = {
      id: "job-1",
      projectId: project.id,
      kind: "initial",
      status: "queued",
      outputMode: "jpg",
      canvasPreset: "square",
      instruction: "Create the first direction",
      parentJobId: null,
      sourceAssetId: null,
      toneVersionId: null,
      prompts,
      candidates: [
        { candidateNumber: 1, status: "queued", assetId: null, error: null },
        { candidateNumber: 2, status: "queued", assetId: null, error: null },
      ],
      createdAt,
      updatedAt: createdAt,
      startedAt: null,
      completedAt: null,
    };
    await store.saveJob(project.id, queuedJob);
    const asset = await store.saveGeneratedAsset(project.id, {
      id: "asset-candidate-1",
      jobId: queuedJob.id,
      role: "candidate",
      candidateNumber: 1,
      toneVersionId: null,
      rawImage: { originalFileName: "generated.png", data: await pngBuffer("#00FF00") },
      processedImage: { originalFileName: "processed.jpg", data: await jpegBuffer() },
    });
    await store.saveJob(project.id, {
      ...queuedJob,
      status: "partial",
      candidates: [
        { candidateNumber: 1, status: "completed", assetId: asset.id, error: null },
        { candidateNumber: 2, status: "failed", assetId: null, error: "Generation failed" },
      ],
      updatedAt: "2026-07-16T00:02:00.000Z",
      completedAt: "2026-07-16T00:02:00.000Z",
    });

    const tone = await store.finalizeTone(project.id, asset.id);
    const reloadedStore = new ProjectStore({ workspaceRoot });
    const reloaded = await reloadedStore.getProject(project.id);

    expect(reloaded?.activeToneVersionId).toBe(tone.id);
    expect(reloaded?.toneVersions).toHaveLength(1);
    expect(reloaded?.assets.find((item) => item.id === asset.id)?.raw).not.toBeNull();
    expect(reloaded?.assets.find((item) => item.id === asset.id)?.processed).not.toBeNull();
    await expect(access(path.join(workspaceRoot, ...tone.exportPath.split("/")))).resolves.toBeUndefined();
    const json = JSON.parse(
      await readFile(path.join(workspaceRoot, "data", "projects", project.id, "project.json"), "utf8"),
    );
    expect(json.id).toBe(project.id);
    expect(json.toneVersions[0].label).toBe("Tone v1");
  });

  it("blocks project IDs and stored paths that try to leave their project directory", async () => {
    const workspaceRoot = await temporaryWorkspace();
    const store = new ProjectStore({ workspaceRoot });

    await expect(store.getProject("../outside")).rejects.toThrow();
    expect(() =>
      store.getAssetAbsolutePath("project-safe", {
        relativePath: "data/projects/project-safe/../outside.png",
        mimeType: "image/png",
        byteLength: 1,
        width: 1,
        height: 1,
        hasAlpha: true,
      }),
    ).toThrow("not a safe workspace-relative path");
  });

  it("fails loudly when project JSON is corrupt instead of silently returning an empty project", async () => {
    const workspaceRoot = await temporaryWorkspace();
    const store = new ProjectStore({
      workspaceRoot,
      idFactory: () => "fixed",
    });
    const project = await store.createProject({
      name: "Broken later",
      assetType: "illustration",
      concept: "Test persistence",
      outputMode: "jpg",
      canvasPreset: "landscape",
      referenceImage: { originalFileName: "reference.png", data: await pngBuffer() },
    });
    const projectFile = path.join(
      workspaceRoot,
      "data",
      "projects",
      project.id,
      "project.json",
    );
    const { writeFile } = await import("node:fs/promises");
    await writeFile(projectFile, "{not valid json", "utf8");

    await expect(store.getProject(project.id)).rejects.toThrow();
  });
});
