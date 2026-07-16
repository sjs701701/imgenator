import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CandidateNumber, GenerationJob, OutputMode } from "@/lib/domain";
import type { CodexBridge } from "@/server/codex/bridge";
import type {
  CodexGenerationRequest,
  CodexGenerationResult,
} from "@/server/codex/types";
import { GenerationManager } from "@/server/generation-manager";
import { ProjectStore } from "@/server/project-store";

vi.mock("server-only", () => ({}));

import { createFallbackJpgResponse } from "@/server/fallback-jpg";

const temporaryDirectories: string[] = [];

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

async function tinyPng(background = "#8563FF"): Promise<Buffer> {
  return await sharp({
    create: { width: 12, height: 12, channels: 3, background },
  })
    .png()
    .toBuffer();
}

async function tinyJpeg(background = "#8563FF"): Promise<Buffer> {
  return await sharp({
    create: { width: 12, height: 12, channels: 3, background },
  })
    .jpeg()
    .toBuffer();
}

async function chromaPng(): Promise<Buffer> {
  const subject = await sharp({
    create: { width: 12, height: 12, channels: 3, background: "#FF2D55" },
  })
    .png()
    .toBuffer();
  return await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#00FF00" },
  })
    .composite([{ input: subject, left: 10, top: 10 }])
    .png()
    .toBuffer();
}

function candidateFromRequest(request: CodexGenerationRequest): CandidateNumber {
  const match = /Candidate: ([12]) of 2/.exec(request.prompt);
  if (!match) throw new Error("The test request did not identify its candidate.");
  return match[1] === "1" ? 1 : 2;
}

function generatedResult(
  candidateNumber: CandidateNumber,
  image: Buffer,
  prefix = "initial",
): CodexGenerationResult {
  return {
    threadId: `${prefix}-thread-${candidateNumber}`,
    turnId: `${prefix}-turn-${candidateNumber}`,
    images: [
      {
        id: `${prefix}-image-${candidateNumber}`,
        status: "completed",
        revisedPrompt: null,
        result: image.toString("base64"),
        savedPath: null,
      },
    ],
  };
}

async function waitForJob(
  manager: GenerationManager,
  jobId: string,
  predicate: (job: GenerationJob) => boolean,
): Promise<GenerationJob> {
  const timeoutAt = Date.now() + 10_000;
  let lastJob: GenerationJob | null = null;
  while (Date.now() < timeoutAt) {
    const job = await manager.findJob(jobId);
    lastJob = job;
    if (job && predicate(job)) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out while waiting for generation job ${jobId}. Last state: ${JSON.stringify(lastJob)}`,
  );
}

async function waitForCallCount(
  calls: readonly CodexGenerationRequest[],
  expected: number,
): Promise<void> {
  const timeoutAt = Date.now() + 5_000;
  while (Date.now() < timeoutAt) {
    if (calls.length === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Expected ${expected} fake Codex calls, received ${calls.length}.`);
}

async function letBackgroundExecutionSettle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function createHarness(
  bridge: Pick<CodexBridge, "generate">,
  outputMode: OutputMode = "jpg",
) {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "tone-studio-generation-"));
  temporaryDirectories.push(workspaceRoot);
  let storeId = 0;
  let managerId = 0;
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 6, 16, 1, 0, tick++));
  const store = new ProjectStore({
    workspaceRoot,
    idFactory: () => `store-${++storeId}`,
    now,
  });
  const project = await store.createProject({
    name: "Fixture icon family",
    assetType: "icon",
    concept: "Soft geometric violet icons with restrained lighting",
    outputMode,
    canvasPreset: "square",
    referenceImage: {
      originalFileName: "reference.png",
      data: await tinyPng("#E5E5E5"),
    },
  });
  const manager = new GenerationManager({
    store,
    bridge,
    idFactory: () => `manager-${++managerId}`,
    now,
  });
  await manager.initialize();
  return { manager, project, store };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 }),
    ),
  );
});

describe("GenerationManager", () => {
  it("starts exactly two independent candidate generations and preserves both results", async () => {
    const calls: CodexGenerationRequest[] = [];
    const pending = new Map<CandidateNumber, Deferred<CodexGenerationResult>>();
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        calls.push(request);
        const candidateNumber = candidateFromRequest(request);
        const completion = deferred<CodexGenerationResult>();
        pending.set(candidateNumber, completion);
        return await completion.promise;
      },
    };
    const image = await tinyPng();
    const { manager, project, store } = await createHarness(bridge);

    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    await waitForCallCount(calls, 2);

    expect(calls.map(candidateFromRequest).sort()).toEqual([1, 2]);
    expect(calls.every((request) => request.sourceThreadId === undefined)).toBe(true);
    expect(calls.every((request) => request.localImagePaths?.length === 1)).toBe(true);
    expect(pending.size).toBe(2);

    pending.get(1)?.resolve(generatedResult(1, image));
    pending.get(2)?.resolve(generatedResult(2, image));
    const completed = await waitForJob(
      manager,
      queued.id,
      (job) => job.status === "completed",
    );

    expect(completed.candidates).toEqual([
      expect.objectContaining({
        candidateNumber: 1,
        status: "completed",
        threadId: "initial-thread-1",
        turnId: "initial-turn-1",
      }),
      expect.objectContaining({
        candidateNumber: 2,
        status: "completed",
        threadId: "initial-thread-2",
        turnId: "initial-turn-2",
      }),
    ]);
    const persisted = await store.getProject(project.id);
    const generatedAssets = persisted?.assets.filter((asset) => asset.role === "candidate") ?? [];
    expect(generatedAssets).toHaveLength(2);
    expect(generatedAssets.map((asset) => asset.candidateNumber).sort()).toEqual([1, 2]);
    expect(generatedAssets.every((asset) => asset.raw.mimeType === "image/png")).toBe(true);
    expect(generatedAssets.every((asset) => asset.processed?.mimeType === "image/jpeg")).toBe(
      true,
    );
  }, 20_000);

  it("keeps a JPEG source separate from the processed JPG output", async () => {
    const image = await tinyJpeg();
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        const candidateNumber = candidateFromRequest(request);
        return generatedResult(candidateNumber, image, "jpeg-source");
      },
    };
    const { manager, project, store } = await createHarness(bridge, "jpg");

    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    const completed = await waitForJob(
      manager,
      queued.id,
      (job) => job.status === "completed",
    );

    expect(completed.candidates.every((candidate) => candidate.status === "completed")).toBe(true);
    const persisted = await store.getProject(project.id);
    const generatedAssets = persisted?.assets.filter((asset) => asset.role === "candidate") ?? [];
    expect(generatedAssets).toHaveLength(2);
    expect(generatedAssets.every((asset) => asset.raw.mimeType === "image/jpeg")).toBe(true);
    expect(generatedAssets.every((asset) => asset.processed?.mimeType === "image/jpeg")).toBe(true);
  }, 20_000);

  it("keeps a PNG source separate from a transparent PNG output", async () => {
    const image = await chromaPng();
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        const candidateNumber = candidateFromRequest(request);
        return generatedResult(candidateNumber, image, "transparent-source");
      },
    };
    const { manager, project, store } = await createHarness(bridge, "transparent-png");

    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    const completed = await waitForJob(
      manager,
      queued.id,
      (job) => job.status === "completed",
    );

    expect(completed.candidates.every((candidate) => candidate.status === "completed")).toBe(true);
    const persisted = await store.getProject(project.id);
    const generatedAssets = persisted?.assets.filter((asset) => asset.role === "candidate") ?? [];
    expect(generatedAssets).toHaveLength(2);
    expect(generatedAssets.every((asset) => asset.raw.mimeType === "image/png")).toBe(true);
    expect(generatedAssets.every((asset) => asset.processed?.mimeType === "image/png")).toBe(true);
    expect(generatedAssets.every((asset) => asset.processed?.hasAlpha === true)).toBe(true);
  }, 30_000);

  it("keeps a successful candidate after partial failure and retries only the failed slot", async () => {
    const calls: CodexGenerationRequest[] = [];
    const attempts = new Map<CandidateNumber, number>();
    const image = await tinyPng("#CDFF58");
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        calls.push(request);
        const candidateNumber = candidateFromRequest(request);
        const attempt = (attempts.get(candidateNumber) ?? 0) + 1;
        attempts.set(candidateNumber, attempt);
        if (candidateNumber === 2 && attempt === 1) {
          throw new Error("planned candidate 2 failure");
        }
        return generatedResult(candidateNumber, image, `attempt-${attempt}`);
      },
    };
    const { manager, project, store } = await createHarness(bridge);

    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    const partial = await waitForJob(manager, queued.id, (job) => job.status === "partial");
    const preservedAssetId = partial.candidates[0].assetId;

    expect(partial.candidates[0]).toMatchObject({ status: "completed" });
    expect(partial.candidates[1]).toMatchObject({
      status: "failed",
      error: "planned candidate 2 failure",
    });
    expect(calls).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(calls).toHaveLength(2);

    const reset = await manager.retry(queued.id, 2);
    expect(reset.candidates[0]).toMatchObject({
      status: "completed",
      assetId: preservedAssetId,
    });
    expect(reset.candidates[1]).toMatchObject({ status: "queued", assetId: null, error: null });

    const completed = await waitForJob(
      manager,
      queued.id,
      (job) => job.status === "completed",
    );
    expect(attempts.get(1)).toBe(1);
    expect(attempts.get(2)).toBe(2);
    expect(calls).toHaveLength(3);
    expect(completed.candidates[0].assetId).toBe(preservedAssetId);
    expect(completed.candidates[1]).toMatchObject({ status: "completed" });

    const persisted = await store.getProject(project.id);
    expect(persisted?.assets.filter((asset) => asset.role === "candidate")).toHaveLength(2);
  }, 20_000);

  it("forks both refinement candidates from the selected candidate lineage", async () => {
    const calls: CodexGenerationRequest[] = [];
    const image = await tinyPng("#4477AA");
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        calls.push(request);
        const candidateNumber = candidateFromRequest(request);
        const prefix = request.prompt.includes("Workflow: refine") ? "refine" : "initial";
        return generatedResult(candidateNumber, image, prefix);
      },
    };
    const { manager, project } = await createHarness(bridge);

    const initial = await manager.start({ projectId: project.id, kind: "initial" });
    const initialCompleted = await waitForJob(
      manager,
      initial.id,
      (job) => job.status === "completed",
    );
    const selectedAssetId = initialCompleted.candidates[0].assetId;
    expect(selectedAssetId).not.toBeNull();
    await letBackgroundExecutionSettle();

    const refinement = await manager.start({
      projectId: project.id,
      kind: "refine",
      instruction: "색만 차갑게, 형태는 유지",
      sourceAssetId: selectedAssetId ?? undefined,
    });
    const refined = await waitForJob(
      manager,
      refinement.id,
      (job) => job.status === "completed",
    );

    expect(refined.parentJobId).toBe(initial.id);
    expect(refined.sourceAssetId).toBe(selectedAssetId);
    const refinementCalls = calls.filter((request) => request.prompt.includes("Workflow: refine"));
    expect(refinementCalls).toHaveLength(2);
    for (const request of refinementCalls) {
      expect(request.sourceThreadId).toBe("initial-thread-1");
      expect(request.lastTurnId).toBe("initial-turn-1");
      expect(request.localImagePaths).toHaveLength(2);
      expect(request.localImagePaths?.[0]).toMatch(/processed[\\/]asset-/);
    }
  }, 20_000);

  it("preserves a transparent-processing failure and offers the raw image as JPG", async () => {
    const image = await tinyPng("#8563FF");
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        const candidateNumber = candidateFromRequest(request);
        return generatedResult(candidateNumber, image, "transparent-failure");
      },
    };
    const { manager, project, store } = await createHarness(
      bridge,
      "transparent-png",
    );

    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    const failed = await waitForJob(
      manager,
      queued.id,
      (job) => job.status === "failed",
    );
    expect(failed.candidates).toEqual([
      expect.objectContaining({
        status: "failed",
        fallbackJpgAvailable: true,
        error: "Chroma-key removal produced a fully transparent image.",
      }),
      expect.objectContaining({
        status: "failed",
        fallbackJpgAvailable: true,
        error: "Chroma-key removal produced a fully transparent image.",
      }),
    ]);

    const response = await createFallbackJpgResponse(failed.id, 1, {
      manager,
      store,
    });
    const jpeg = Buffer.from(await response.arrayBuffer());
    const metadata = await sharp(jpeg).metadata();
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-disposition")).toContain("candidate-1-original.jpg");
    expect(metadata.format).toBe("jpeg");
    expect(metadata.hasAlpha).toBe(false);
  }, 30_000);

  it("reprocesses a preserved raw image without another Codex generation", async () => {
    const calls: CodexGenerationRequest[] = [];
    const invalidChromaImage = await tinyPng("#8563FF");
    const bridge: Pick<CodexBridge, "generate"> = {
      async generate(request) {
        calls.push(request);
        const candidateNumber = candidateFromRequest(request);
        return generatedResult(candidateNumber, invalidChromaImage, "preserved-recovery");
      },
    };
    const { manager, project, store } = await createHarness(bridge, "transparent-png");
    const queued = await manager.start({ projectId: project.id, kind: "initial" });
    const failed = await waitForJob(manager, queued.id, (job) => job.status === "failed");
    await letBackgroundExecutionSettle();

    const preservedPath = path.join(
      store.projectsRoot,
      project.id,
      "failed",
      `${failed.id}-candidate-1-source.png`,
    );
    await writeFile(preservedPath, await chromaPng());

    const reset = await manager.retryPostProcessing(failed.id, 1);
    expect(reset.candidates[0]).toMatchObject({
      status: "post-processing",
      threadId: "preserved-recovery-thread-1",
      turnId: "preserved-recovery-turn-1",
    });
    const recovered = await waitForJob(manager, failed.id, (job) => job.status === "partial");

    expect(calls).toHaveLength(2);
    expect(recovered.candidates[0]).toMatchObject({
      status: "completed",
      fallbackJpgAvailable: false,
    });
    expect(recovered.candidates[1]).toMatchObject({ status: "failed" });
  }, 30_000);
});
