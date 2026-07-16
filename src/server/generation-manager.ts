import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  deriveJobStatus,
  generationJobSchema,
  type Asset,
  type CandidateNumber,
  type GenerationCandidate,
  type GenerationJob,
  type GenerationKind,
  type GenerationPromptSnapshot,
  type ToneProject,
} from "@/lib/domain";
import { getCodexBridge, type CodexBridge } from "@/server/codex/bridge";
import type { CodexImageResult } from "@/server/codex/types";
import {
  convertToJpeg,
  inspectImageBuffer,
  removeChromaKey,
} from "@/server/image-processing";
import { findPreservedRawPath } from "@/server/preserved-raw";
import { ProjectStore } from "@/server/project-store";
import {
  buildDerivativePrompts,
  buildInitialPrompts,
  buildRefinementPrompts,
} from "@/server/prompt-builder";

const TERMINAL_JOB_STATUSES = new Set<GenerationJob["status"]>([
  "completed",
  "partial",
  "failed",
]);

export interface StartGenerationInput {
  projectId: string;
  kind: GenerationKind;
  instruction?: string;
  sourceAssetId?: string;
  toneVersionId?: string;
}

export interface GenerationManagerDependencies {
  store: ProjectStore;
  bridge?: Pick<CodexBridge, "generate">;
  now?: () => Date;
  idFactory?: () => string;
}

type JobListener = (job: GenerationJob) => void;

function messageFromError(error: unknown): string {
  if (!(error instanceof Error)) return "이미지 생성에 실패했습니다.";
  const message = error.message.trim();
  if (message.length === 0) return "이미지 생성에 실패했습니다.";
  return message.length > 600 ? `${message.slice(0, 597)}...` : message;
}

function decodeBase64Image(result: string): Buffer {
  const trimmed = result.trim();
  const dataUrl = /^data:image\/(?:png|jpeg|jpg);base64,([\s\S]+)$/i.exec(trimmed);
  const encoded = dataUrl?.[1] ?? trimmed;
  if (!/^[A-Za-z0-9+/\s]+={0,2}$/.test(encoded)) {
    throw new Error("생성된 이미지 데이터를 읽을 수 없습니다.");
  }
  const buffer = Buffer.from(encoded.replace(/\s/g, ""), "base64");
  if (buffer.byteLength === 0) {
    throw new Error("생성된 이미지가 비어 있습니다.");
  }
  return buffer;
}

async function imageResultBuffer(image: CodexImageResult): Promise<Buffer> {
  if (image.savedPath) {
    try {
      return await readFile(path.resolve(image.savedPath));
    } catch {
      // Some App Server builds return a transient savedPath. The base64 result
      // is the authoritative fallback and does not trigger another generation.
    }
  }
  return decodeBase64Image(image.result);
}

function sourceLineage(project: ToneProject, asset: Asset): {
  threadId?: string;
  turnId?: string;
} {
  if (!asset.jobId || asset.candidateNumber === null) return {};
  const job = project.jobs.find((item) => item.id === asset.jobId);
  const candidate = job?.candidates.find(
    (item) => item.candidateNumber === asset.candidateNumber,
  );
  return {
    ...(candidate?.threadId ? { threadId: candidate.threadId } : {}),
    ...(candidate?.turnId ? { turnId: candidate.turnId } : {}),
  };
}

function refinementHistory(project: ToneProject, sourceAsset: Asset): string[] {
  if (!sourceAsset.jobId) return [];
  const jobs = new Map(project.jobs.map((job) => [job.id, job]));
  const result: string[] = [];
  const visited = new Set<string>();
  let job = jobs.get(sourceAsset.jobId);
  while (job) {
    if (visited.has(job.id)) break;
    visited.add(job.id);
    if (job.kind === "refine") result.unshift(job.instruction);
    job = job.parentJobId ? jobs.get(job.parentJobId) : undefined;
  }
  return result;
}

function candidateRecord(candidateNumber: CandidateNumber): GenerationCandidate {
  return {
    candidateNumber,
    status: "queued",
    assetId: null,
    error: null,
    threadId: null,
    turnId: null,
    fallbackJpgAvailable: false,
  };
}

export class GenerationManager {
  private readonly store: ProjectStore;
  private readonly bridge: Pick<CodexBridge, "generate">;
  private readonly now: () => Date;
  private readonly idFactory: () => string;
  private readonly emitter = new EventEmitter();
  private readonly projectExecutions = new Map<string, Promise<void>>();
  private readonly mutationChains = new Map<string, Promise<void>>();
  private readonly jobProjects = new Map<string, string>();
  private readonly ready: Promise<void>;

  constructor(dependencies: GenerationManagerDependencies) {
    this.store = dependencies.store;
    this.bridge = dependencies.bridge ?? getCodexBridge();
    this.now = dependencies.now ?? (() => new Date());
    this.idFactory = dependencies.idFactory ?? randomUUID;
    this.emitter.setMaxListeners(100);
    this.ready = this.recoverInterruptedJobs();
  }

  async initialize(): Promise<void> {
    await this.ready;
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private async recoverInterruptedJobs(): Promise<void> {
    const projects = await this.store.listProjects();
    for (const project of projects) {
      for (const job of project.jobs) {
        this.jobProjects.set(job.id, project.id);
        if (TERMINAL_JOB_STATUSES.has(job.status)) continue;
        const completedAt = this.timestamp();
        const candidates = job.candidates.map((candidate) =>
          candidate.status === "completed"
            ? candidate
            : {
                ...candidate,
                status: "failed" as const,
                assetId: null,
                error:
                  "앱이 종료되거나 다시 시작되어 작업이 중단되었습니다. 자동 재생성하지 않았습니다.",
                fallbackJpgAvailable: false,
              },
        );
        await this.store.saveJob(project.id, {
          ...job,
          candidates,
          status: deriveJobStatus(candidates),
          updatedAt: completedAt,
          completedAt,
        });
      }
    }
  }

  private emit(job: GenerationJob): void {
    this.emitter.emit(job.id, job);
  }

  subscribe(jobId: string, listener: JobListener): () => void {
    this.emitter.on(jobId, listener);
    return () => this.emitter.off(jobId, listener);
  }

  async findJob(jobId: string): Promise<GenerationJob | null> {
    await this.ready;
    const knownProjectId = this.jobProjects.get(jobId);
    if (knownProjectId) return this.store.getJob(knownProjectId, jobId);
    for (const project of await this.store.listProjects()) {
      const job = project.jobs.find((item) => item.id === jobId);
      if (job) {
        this.jobProjects.set(job.id, project.id);
        return job;
      }
    }
    return null;
  }

  private async mutateJob(
    jobId: string,
    mutation: (job: GenerationJob) => GenerationJob,
  ): Promise<GenerationJob> {
    const previous = this.mutationChains.get(jobId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => gate);
    this.mutationChains.set(jobId, queued);
    await previous;

    try {
      const projectId = this.jobProjects.get(jobId);
      if (!projectId) throw new Error("생성 작업을 찾을 수 없습니다.");
      const existing = await this.store.getJob(projectId, jobId);
      if (!existing) throw new Error("생성 작업을 찾을 수 없습니다.");
      const next = generationJobSchema.parse(mutation(structuredClone(existing)));
      const saved = await this.store.saveJob(projectId, next);
      this.emit(saved);
      return saved;
    } finally {
      release();
      if (this.mutationChains.get(jobId) === queued) this.mutationChains.delete(jobId);
    }
  }

  private async buildPrompts(
    project: ToneProject,
    input: StartGenerationInput,
  ): Promise<{
    prompts: [GenerationPromptSnapshot, GenerationPromptSnapshot];
    sourceAsset: Asset | null;
    toneVersionId: string | null;
    instruction: string;
  }> {
    const reference = project.assets.find((asset) => asset.id === project.referenceAssetId);
    if (!reference) throw new Error("레퍼런스 이미지를 찾을 수 없습니다.");
    const referencePath = this.store.getAssetAbsolutePath(project.id, reference.raw);

    if (input.kind === "initial") {
      if (project.jobs.some((job) => job.kind === "initial")) {
        throw new Error("최초 후보가 이미 있습니다. 선택한 후보를 미세조정해 주세요.");
      }
      return {
        prompts: buildInitialPrompts({
          concept: project.concept,
          outputMode: project.outputMode,
          canvasPreset: project.canvasPreset,
          accumulatedInstructions: [],
          referenceImagePath: referencePath,
        }),
        sourceAsset: null,
        toneVersionId: null,
        instruction: "최초 방향 생성",
      };
    }

    if (input.kind === "refine") {
      const instruction = input.instruction?.trim() ?? "";
      if (!instruction) throw new Error("미세조정할 내용을 입력해 주세요.");
      const sourceAsset = project.assets.find((asset) => asset.id === input.sourceAssetId);
      if (!sourceAsset || sourceAsset.role === "reference" || !sourceAsset.processed) {
        throw new Error("미세조정할 완성 후보를 선택해 주세요.");
      }
      return {
        prompts: buildRefinementPrompts({
          concept: project.concept,
          outputMode: project.outputMode,
          canvasPreset: project.canvasPreset,
          accumulatedInstructions: refinementHistory(project, sourceAsset),
          referenceImagePath: referencePath,
          selectedAssetPath: this.store.getAssetAbsolutePath(
            project.id,
            sourceAsset.processed,
          ),
          refinementInstruction: instruction,
        }),
        sourceAsset,
        toneVersionId: null,
        instruction,
      };
    }

    const subject = input.instruction?.trim() ?? "";
    if (!subject) throw new Error("같은 톤으로 만들 새 대상을 설명해 주세요.");
    const tone = project.toneVersions.find(
      (item) => item.id === (input.toneVersionId ?? project.activeToneVersionId),
    );
    if (!tone) throw new Error("먼저 톤 기준 이미지를 확정해 주세요.");
    const sourceAsset = project.assets.find((asset) => asset.id === tone.sourceAssetId);
    if (!sourceAsset?.processed) throw new Error("톤 기준 이미지를 찾을 수 없습니다.");
    return {
      prompts: buildDerivativePrompts({
        concept: tone.conceptSnapshot,
        outputMode: project.outputMode,
        canvasPreset: project.canvasPreset,
        accumulatedInstructions: tone.instructionHistory,
        toneReferenceImagePath: this.store.getAssetAbsolutePath(
          project.id,
          sourceAsset.processed,
        ),
        toneLabel: tone.label,
        subject,
      }),
      sourceAsset,
      toneVersionId: tone.id,
      instruction: subject,
    };
  }

  async start(input: StartGenerationInput): Promise<GenerationJob> {
    await this.ready;
    if (this.projectExecutions.has(input.projectId)) {
      throw new Error("이 프로젝트에서 이미 이미지를 만들고 있습니다.");
    }
    const project = await this.store.getProject(input.projectId);
    if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
    const built = await this.buildPrompts(project, input);
    const now = this.timestamp();
    const job = generationJobSchema.parse({
      id: `job-${this.idFactory()}`,
      projectId: project.id,
      kind: input.kind,
      status: "queued",
      outputMode: project.outputMode,
      canvasPreset: project.canvasPreset,
      instruction: built.instruction,
      parentJobId: built.sourceAsset?.jobId ?? null,
      sourceAssetId: built.sourceAsset?.id ?? null,
      toneVersionId: built.toneVersionId,
      prompts: built.prompts,
      candidates: [candidateRecord(1), candidateRecord(2)],
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    });
    await this.store.saveJob(project.id, job);
    this.jobProjects.set(job.id, project.id);
    this.emit(job);

    const execution = this.execute(job.id, [1, 2]).finally(() => {
      this.projectExecutions.delete(project.id);
    });
    this.projectExecutions.set(project.id, execution);
    void execution.catch(() => undefined);
    return job;
  }

  async retry(jobId: string, candidateNumber: CandidateNumber): Promise<GenerationJob> {
    await this.ready;
    const job = await this.findJob(jobId);
    if (!job) throw new Error("생성 작업을 찾을 수 없습니다.");
    const activeExecution = this.projectExecutions.get(job.projectId);
    if (activeExecution) {
      if (!TERMINAL_JOB_STATUSES.has(job.status)) {
        throw new Error("이 프로젝트에서 이미 이미지를 만들고 있습니다.");
      }
      // A terminal update is emitted just before the background execution's
      // promise settles. Let that same execution finish so an immediate,
      // explicit retry does not fail during the tiny cleanup window.
      await activeExecution;
    }
    const candidate = job.candidates.find((item) => item.candidateNumber === candidateNumber);
    if (candidate?.status !== "failed") {
      throw new Error("실패한 후보만 다시 만들 수 있습니다.");
    }
    const reset = await this.mutateJob(job.id, (current) => {
      const candidates = current.candidates.map((item) =>
        item.candidateNumber === candidateNumber
          ? {
              ...item,
              status: "queued" as const,
              assetId: null,
              error: null,
              threadId: null,
              turnId: null,
              fallbackJpgAvailable: false,
            }
          : item,
      );
      return {
        ...current,
        status: deriveJobStatus(candidates),
        candidates,
        updatedAt: this.timestamp(),
        completedAt: null,
      };
    });
    const execution = this.execute(job.id, [candidateNumber]).finally(() => {
      this.projectExecutions.delete(job.projectId);
    });
    this.projectExecutions.set(job.projectId, execution);
    void execution.catch(() => undefined);
    return reset;
  }

  async retryPostProcessing(
    jobId: string,
    candidateNumber: CandidateNumber,
  ): Promise<GenerationJob> {
    await this.ready;
    const job = await this.findJob(jobId);
    if (!job) throw new Error("생성 작업을 찾을 수 없습니다.");
    const activeExecution = this.projectExecutions.get(job.projectId);
    if (activeExecution) {
      if (!TERMINAL_JOB_STATUSES.has(job.status)) {
        throw new Error("이 프로젝트에서 이미 이미지를 만들고 있습니다.");
      }
      await activeExecution;
    }
    const candidate = job.candidates.find((item) => item.candidateNumber === candidateNumber);
    if (candidate?.status !== "failed" || !candidate.fallbackJpgAvailable) {
      throw new Error("로컬에서 다시 처리할 보존 원본이 없습니다.");
    }
    const rawPath = await findPreservedRawPath(
      this.store,
      job.projectId,
      job.id,
      candidateNumber,
    );
    if (!rawPath) throw new Error("보존된 생성 원본을 찾을 수 없습니다.");

    const reset = await this.mutateJob(job.id, (current) => {
      const candidates = current.candidates.map((item) =>
        item.candidateNumber === candidateNumber
          ? {
              ...item,
              status: "post-processing" as const,
              assetId: null,
              error: null,
              fallbackJpgAvailable: false,
            }
          : item,
      );
      return {
        ...current,
        status: deriveJobStatus(candidates),
        candidates,
        updatedAt: this.timestamp(),
        completedAt: null,
      };
    });
    const execution = this.executePreservedCandidate(job.id, candidateNumber, rawPath).finally(
      () => {
        this.projectExecutions.delete(job.projectId);
      },
    );
    this.projectExecutions.set(job.projectId, execution);
    void execution.catch(() => undefined);
    return reset;
  }

  private async execute(jobId: string, candidates: CandidateNumber[]): Promise<void> {
    await Promise.allSettled(
      candidates.map((candidateNumber) => this.executeCandidate(jobId, candidateNumber)),
    );
  }

  private async preserveFailedRaw(
    projectId: string,
    jobId: string,
    candidateNumber: CandidateNumber,
    raw: Buffer,
  ): Promise<boolean> {
    const directory = path.join(this.store.projectsRoot, projectId, "failed");
    await mkdir(directory, { recursive: true });
    const inspection = await inspectImageBuffer(raw);
    const extension = inspection.mimeType === "image/jpeg" ? ".jpg" : ".png";
    const targetPath = path.join(
      directory,
      `${jobId}-candidate-${candidateNumber}-source${extension}`,
    );
    try {
      await writeFile(
        targetPath,
        raw,
        { flag: "wx" },
      );
      return true;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EEXIST"
      ) {
        return true;
      }
      return false;
    }
  }

  private async postProcess(
    job: GenerationJob,
    candidateNumber: CandidateNumber,
    raw: Buffer,
  ): Promise<{ originalFileName: string; data: Buffer }> {
    const directory = await mkdtemp(path.join(tmpdir(), "tone-studio-"));
    const inspection = await inspectImageBuffer(raw);
    const inputExtension = inspection.mimeType === "image/jpeg" ? ".jpg" : ".png";
    const inputPath = path.join(
      directory,
      `candidate-${candidateNumber}-source${inputExtension}`,
    );
    const outputPath = path.join(
      directory,
      job.outputMode === "jpg" ? `candidate-${candidateNumber}.jpg` : `candidate-${candidateNumber}.png`,
    );
    try {
      await writeFile(inputPath, raw, { flag: "wx" });
      if (job.outputMode === "jpg") {
        await convertToJpeg({ inputPath, outputPath });
      } else {
        await removeChromaKey({ inputPath, outputPath });
      }
      return {
        originalFileName: path.basename(outputPath),
        data: await readFile(outputPath),
      };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async saveCompletedCandidate(
    job: GenerationJob,
    candidateNumber: CandidateNumber,
    raw: Buffer,
    processed: { originalFileName: string; data: Buffer },
  ): Promise<void> {
    const rawInspection = await inspectImageBuffer(raw);
    const rawExtension = rawInspection.mimeType === "image/jpeg" ? ".jpg" : ".png";
    const asset = await this.store.saveGeneratedAsset(job.projectId, {
      jobId: job.id,
      role: job.kind === "derivative" ? "derivative" : "candidate",
      candidateNumber,
      toneVersionId: job.toneVersionId,
      rawImage: {
        originalFileName: `candidate-${candidateNumber}-source${rawExtension}`,
        data: raw,
      },
      processedImage: processed,
    });

    await this.mutateJob(job.id, (current) => {
      const candidates = current.candidates.map((candidate) =>
        candidate.candidateNumber === candidateNumber
          ? {
              ...candidate,
              status: "completed" as const,
              assetId: asset.id,
              error: null,
              fallbackJpgAvailable: false,
            }
          : candidate,
      );
      const status = deriveJobStatus(candidates);
      const now = this.timestamp();
      return {
        ...current,
        candidates,
        status,
        updatedAt: now,
        completedAt: TERMINAL_JOB_STATUSES.has(status) ? now : null,
      };
    });
  }

  private async executePreservedCandidate(
    jobId: string,
    candidateNumber: CandidateNumber,
    rawPath: string,
  ): Promise<void> {
    let raw: Buffer | null = null;
    try {
      const job = await this.findJob(jobId);
      if (!job) throw new Error("생성 작업을 찾을 수 없습니다.");
      raw = await readFile(rawPath);
      const processed = await this.postProcess(job, candidateNumber, raw);
      await this.saveCompletedCandidate(job, candidateNumber, raw, processed);
    } catch (error) {
      const job = await this.findJob(jobId);
      let fallbackJpgAvailable = false;
      if (job && raw) {
        fallbackJpgAvailable = await this.preserveFailedRaw(
          job.projectId,
          job.id,
          candidateNumber,
          raw,
        );
      }
      await this.mutateJob(jobId, (current) => {
        const candidates = current.candidates.map((candidate) =>
          candidate.candidateNumber === candidateNumber
            ? {
                ...candidate,
                status: "failed" as const,
                assetId: null,
                error: messageFromError(error),
                fallbackJpgAvailable,
              }
            : candidate,
        );
        const status = deriveJobStatus(candidates);
        const now = this.timestamp();
        return {
          ...current,
          candidates,
          status,
          updatedAt: now,
          completedAt: TERMINAL_JOB_STATUSES.has(status) ? now : null,
        };
      });
    }
  }

  private async executeCandidate(
    jobId: string,
    candidateNumber: CandidateNumber,
  ): Promise<void> {
    let raw: Buffer | null = null;
    try {
      const generating = await this.mutateJob(jobId, (job) => {
        const candidates = job.candidates.map((candidate) =>
          candidate.candidateNumber === candidateNumber
            ? { ...candidate, status: "generating" as const, error: null }
            : candidate,
        );
        const now = this.timestamp();
        return {
          ...job,
          candidates,
          status: deriveJobStatus(candidates),
          startedAt: job.startedAt ?? now,
          updatedAt: now,
          completedAt: null,
        };
      });
      const project = await this.store.getProject(generating.projectId);
      if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
      const prompt = generating.prompts.find(
        (item) => item.candidateNumber === candidateNumber,
      );
      if (!prompt) throw new Error("후보 프롬프트를 찾을 수 없습니다.");
      const sourceAsset = generating.sourceAssetId
        ? project.assets.find((asset) => asset.id === generating.sourceAssetId)
        : undefined;
      const lineage = sourceAsset ? sourceLineage(project, sourceAsset) : {};
      const result = await this.bridge.generate({
        prompt: prompt.prompt,
        cwd: this.store.workspaceRoot,
        localImagePaths: prompt.referenceImagePaths,
        ...(lineage.threadId ? { sourceThreadId: lineage.threadId } : {}),
        ...(lineage.turnId ? { lastTurnId: lineage.turnId } : {}),
      });
      const image = result.images[0];
      if (!image) throw new Error("Codex가 이미지를 반환하지 않았습니다. 자동 재시도하지 않았습니다.");
      raw = await imageResultBuffer(image);

      await this.mutateJob(jobId, (job) => {
        const candidates = job.candidates.map((candidate) =>
          candidate.candidateNumber === candidateNumber
            ? {
                ...candidate,
                status: "post-processing" as const,
                threadId: result.threadId,
                turnId: result.turnId,
              }
            : candidate,
        );
        return {
          ...job,
          candidates,
          status: deriveJobStatus(candidates),
          updatedAt: this.timestamp(),
        };
      });

      const processed = await this.postProcess(generating, candidateNumber, raw);
      await this.saveCompletedCandidate(generating, candidateNumber, raw, processed);
    } catch (error) {
      const job = await this.findJob(jobId);
      let fallbackJpgAvailable = false;
      if (job && raw) {
        fallbackJpgAvailable =
          job.outputMode === "transparent-png" &&
          (await this.preserveFailedRaw(job.projectId, job.id, candidateNumber, raw));
      }
      await this.mutateJob(jobId, (current) => {
        const candidates = current.candidates.map((candidate) =>
          candidate.candidateNumber === candidateNumber
            ? {
                ...candidate,
                status: "failed" as const,
                assetId: null,
                error: messageFromError(error),
                fallbackJpgAvailable,
              }
            : candidate,
        );
        const status = deriveJobStatus(candidates);
        const now = this.timestamp();
        return {
          ...current,
          candidates,
          status,
          updatedAt: now,
          completedAt: TERMINAL_JOB_STATUSES.has(status) ? now : null,
        };
      });
    }
  }
}
