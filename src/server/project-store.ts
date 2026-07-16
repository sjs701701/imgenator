import { randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  assetSchema,
  generationJobSchema,
  safeIdentifierSchema,
  toneProjectSchema,
  type Asset,
  type CanvasPreset,
  type GenerationJob,
  type OutputMode,
  type StoredImageFile,
  type ToneProject,
  type ToneVersion,
} from "@/lib/domain";
import { inspectImageBuffer } from "@/server/image-processing";

export interface ProjectStoreOptions {
  workspaceRoot?: string;
  idFactory?: () => string;
  now?: () => Date;
}

export interface BinaryImageInput {
  originalFileName: string;
  data: Buffer;
}

export interface CreateProjectInput {
  name: string;
  assetType: string;
  concept: string;
  outputMode: OutputMode;
  canvasPreset: CanvasPreset;
  referenceImage: BinaryImageInput;
}

export interface UpdateProjectInput {
  name?: string;
  assetType?: string;
  concept?: string;
  outputMode?: OutputMode;
  canvasPreset?: CanvasPreset;
  selectedAssetId?: string | null;
}

export interface SaveGeneratedAssetInput {
  id?: string;
  jobId: string;
  role: "candidate" | "derivative";
  candidateNumber: 1 | 2;
  toneVersionId: string | null;
  rawImage: BinaryImageInput;
  processedImage?: BinaryImageInput;
}

type ProjectMutation<T> = (project: ToneProject) => Promise<T>;

const ATOMIC_REPLACE_RETRY_DELAYS_MS = [5, 10, 20, 40, 80, 160, 320, 500] as const;

function fileErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function assertInside(parentDirectory: string, candidatePath: string): void {
  const relative = path.relative(parentDirectory, candidatePath);
  if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    return;
  }
  throw new Error(`Path escapes its allowed directory: ${candidatePath}`);
}

function assertSafeOriginalFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (trimmed.length === 0 || trimmed.length > 255) {
    throw new Error("Original image file names must contain between 1 and 255 characters.");
  }
  if (path.basename(trimmed) !== trimmed || path.win32.basename(trimmed) !== trimmed) {
    throw new Error("Original image file names cannot contain directory segments.");
  }
  return trimmed;
}

function extensionForMimeType(mimeType: "image/jpeg" | "image/png"): ".jpg" | ".png" {
  return mimeType === "image/jpeg" ? ".jpg" : ".png";
}

function serializeProject(project: ToneProject): Buffer {
  const validated = toneProjectSchema.parse(project);
  return Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, "utf8");
}

export class ProjectStore {
  readonly workspaceRoot: string;
  readonly projectsRoot: string;
  readonly outputRoot: string;

  private readonly idFactory: () => string;
  private readonly now: () => Date;
  private readonly projectLocks = new Map<string, Promise<void>>();

  constructor(options: ProjectStoreOptions = {}) {
    this.workspaceRoot = path.resolve(
      options.workspaceRoot ?? process.cwd(),
    );
    this.projectsRoot = path.join(
      this.workspaceRoot,
      "data",
      "projects",
    );
    this.outputRoot = path.join(
      this.workspaceRoot,
      "output",
      "tone-studio",
    );
    assertInside(this.workspaceRoot, this.projectsRoot);
    assertInside(this.workspaceRoot, this.outputRoot);
    this.idFactory = options.idFactory ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  async initialize(): Promise<void> {
    await Promise.all([
      mkdir(this.projectsRoot, { recursive: true }),
      mkdir(this.outputRoot, { recursive: true }),
    ]);
  }

  private validateId(value: string): string {
    return safeIdentifierSchema.parse(value);
  }

  private projectDirectory(projectId: string): string {
    const directory = path.resolve(
      this.projectsRoot,
      this.validateId(projectId),
    );
    assertInside(this.projectsRoot, directory);
    return directory;
  }

  private projectFile(projectId: string): string {
    return path.join(
      this.projectDirectory(projectId),
      "project.json",
    );
  }

  private workspaceRelative(absolutePath: string): string {
    const resolved = path.resolve(absolutePath);
    assertInside(this.workspaceRoot, resolved);
    return path.relative(this.workspaceRoot, resolved).split(path.sep).join("/");
  }

  private resolveStoredProjectPath(projectId: string, relativePath: string): string {
    if (
      path.posix.isAbsolute(relativePath) ||
      path.win32.isAbsolute(relativePath) ||
      relativePath.includes("\\") ||
      relativePath.split("/").some((segment) => segment === ".." || segment === ".")
    ) {
      throw new Error("Stored image path is not a safe workspace-relative path.");
    }
    const absolutePath = path.resolve(
      this.workspaceRoot,
      ...relativePath.split("/"),
    );
    assertInside(this.projectDirectory(projectId), absolutePath);
    return absolutePath;
  }

  private async withProjectLock<T>(projectId: string, mutation: ProjectMutation<T>): Promise<T> {
    const safeProjectId = this.validateId(projectId);
    const previous = this.projectLocks.get(safeProjectId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => gate);
    this.projectLocks.set(safeProjectId, queued);
    await previous;

    try {
      const project = await this.requireProjectUnlocked(safeProjectId);
      return await mutation(project);
    } finally {
      release();
      if (this.projectLocks.get(safeProjectId) === queued) this.projectLocks.delete(safeProjectId);
    }
  }

  private async atomicWrite(targetPath: string, data: Buffer, overwrite: boolean): Promise<void> {
    await mkdir(path.dirname(targetPath), { recursive: true });
    const temporaryPath = path.join(
      path.dirname(targetPath),
      `.${path.basename(targetPath)}.${randomUUID()}.tmp`,
    );
    const temporaryFile = await open(temporaryPath, "wx");
    try {
      await temporaryFile.writeFile(data);
      await temporaryFile.sync();
    } finally {
      await temporaryFile.close();
    }

    try {
      if (!overwrite) {
        try {
          await access(targetPath);
        } catch (error) {
          if (fileErrorCode(error) !== "ENOENT") throw error;
          await link(temporaryPath, targetPath);
          return;
        }
        throw new Error(`Refusing to overwrite an immutable file: ${targetPath}`);
      }
      await this.replaceFileAtomically(temporaryPath, targetPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  private async replaceFileAtomically(sourcePath: string, targetPath: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(sourcePath, targetPath);
        return;
      } catch (error) {
        const code = fileErrorCode(error);
        const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
        const retryDelay = ATOMIC_REPLACE_RETRY_DELAYS_MS[attempt];
        if (!retryable || retryDelay === undefined) {
          throw new Error("Could not atomically replace the project data file.", { cause: error });
        }
        await delay(retryDelay);
      }
    }
  }

  private async readProjectUnlocked(projectId: string): Promise<ToneProject | null> {
    try {
      const contents = await readFile(this.projectFile(projectId), "utf8");
      return toneProjectSchema.parse(JSON.parse(contents));
    } catch (error) {
      if (fileErrorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  private async requireProjectUnlocked(projectId: string): Promise<ToneProject> {
    const project = await this.readProjectUnlocked(projectId);
    if (project === null) throw new Error(`Tone project not found: ${projectId}`);
    return project;
  }

  private async writeProjectUnlocked(project: ToneProject): Promise<ToneProject> {
    const validated = toneProjectSchema.parse(project);
    await this.atomicWrite(this.projectFile(validated.id), serializeProject(validated), true);
    return validated;
  }

  private nextId(prefix: string): string {
    return this.validateId(`${prefix}-${this.idFactory()}`);
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private async buildStoredImage(
    projectId: string,
    folder: "raw" | "processed",
    fileStem: string,
    image: BinaryImageInput,
  ): Promise<StoredImageFile> {
    const inspection = await inspectImageBuffer(image.data);
    const extension = extensionForMimeType(inspection.mimeType);
    const absolutePath = path.join(
      this.projectDirectory(projectId),
      folder,
      `${fileStem}${extension}`,
    );
    assertInside(this.projectDirectory(projectId), absolutePath);
    await this.atomicWrite(absolutePath, image.data, false);
    return {
      relativePath: this.workspaceRelative(absolutePath),
      mimeType: inspection.mimeType,
      byteLength: image.data.byteLength,
      width: inspection.width,
      height: inspection.height,
      hasAlpha: inspection.hasAlpha,
    };
  }

  private async validateProcessedImage(
    outputMode: OutputMode,
    image: BinaryImageInput,
  ): Promise<void> {
    assertSafeOriginalFileName(image.originalFileName);
    const inspection = await inspectImageBuffer(image.data);
    if (outputMode === "jpg" && (inspection.mimeType !== "image/jpeg" || inspection.hasAlpha)) {
      throw new Error("JPG jobs require an opaque JPEG processed image.");
    }
    if (
      outputMode === "transparent-png" &&
      (inspection.mimeType !== "image/png" || !inspection.hasAlpha)
    ) {
      throw new Error("Transparent PNG jobs require a processed PNG with alpha.");
    }
  }

  async createProject(input: CreateProjectInput): Promise<ToneProject> {
    await this.initialize();
    const projectId = this.nextId("project");
    const referenceAssetId = this.nextId("asset");
    const projectDirectory = this.projectDirectory(projectId);
    await mkdir(projectDirectory, { recursive: false });

    try {
      const raw = await this.buildStoredImage(
        projectId,
        "raw",
        `reference-${referenceAssetId}`,
        input.referenceImage,
      );
      const createdAt = this.timestamp();
      const referenceAsset = assetSchema.parse({
        id: referenceAssetId,
        projectId,
        jobId: null,
        role: "reference",
        candidateNumber: null,
        outputMode: null,
        toneVersionId: null,
        originalFileName: assertSafeOriginalFileName(input.referenceImage.originalFileName),
        raw,
        processed: null,
        createdAt,
      });
      const project = toneProjectSchema.parse({
        schemaVersion: 1,
        id: projectId,
        name: input.name,
        assetType: input.assetType,
        concept: input.concept,
        outputMode: input.outputMode,
        canvasPreset: input.canvasPreset,
        referenceAssetId,
        selectedAssetId: null,
        activeToneVersionId: null,
        jobs: [],
        assets: [referenceAsset],
        toneVersions: [],
        createdAt,
        updatedAt: createdAt,
      });
      return await this.writeProjectUnlocked(project);
    } catch (error) {
      await rm(projectDirectory, { recursive: true, force: true });
      throw error;
    }
  }

  async listProjects(): Promise<ToneProject[]> {
    await this.initialize();
    const entries = await readdir(this.projectsRoot, { withFileTypes: true });
    const projects: ToneProject[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const parsedId = safeIdentifierSchema.safeParse(entry.name);
      if (!parsedId.success) {
        throw new Error(`Unsafe project directory found in the data store: ${entry.name}`);
      }
      const project = await this.requireProjectUnlocked(parsedId.data);
      projects.push(project);
    }
    return projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async getProject(projectId: string): Promise<ToneProject | null> {
    await this.initialize();
    return await this.readProjectUnlocked(this.validateId(projectId));
  }

  async updateProject(projectId: string, input: UpdateProjectInput): Promise<ToneProject> {
    return await this.withProjectLock(projectId, async (project) => {
      if (input.selectedAssetId !== undefined && input.selectedAssetId !== null) {
        this.validateId(input.selectedAssetId);
        if (!project.assets.some((asset) => asset.id === input.selectedAssetId)) {
          throw new Error(`Selected asset does not belong to project ${project.id}.`);
        }
      }
      const updated = toneProjectSchema.parse({
        ...project,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.assetType !== undefined ? { assetType: input.assetType } : {}),
        ...(input.concept !== undefined ? { concept: input.concept } : {}),
        ...(input.outputMode !== undefined ? { outputMode: input.outputMode } : {}),
        ...(input.canvasPreset !== undefined ? { canvasPreset: input.canvasPreset } : {}),
        ...(input.selectedAssetId !== undefined
          ? { selectedAssetId: input.selectedAssetId }
          : {}),
        updatedAt: this.timestamp(),
      });
      return await this.writeProjectUnlocked(updated);
    });
  }

  async saveProject(project: ToneProject): Promise<ToneProject> {
    const validated = toneProjectSchema.parse(project);
    return await this.withProjectLock(validated.id, async (existing) => {
      if (JSON.stringify(existing.toneVersions) !== JSON.stringify(validated.toneVersions)) {
        throw new Error("Tone versions are immutable and may only be appended by finalizeTone().");
      }
      return await this.writeProjectUnlocked({ ...validated, updatedAt: this.timestamp() });
    });
  }

  async saveJob(projectId: string, job: GenerationJob): Promise<GenerationJob> {
    const validatedJob = generationJobSchema.parse(job);
    if (validatedJob.projectId !== this.validateId(projectId)) {
      throw new Error("Generation job projectId does not match the target project.");
    }

    return await this.withProjectLock(projectId, async (project) => {
      if (
        validatedJob.parentJobId !== null &&
        !project.jobs.some((item) => item.id === validatedJob.parentJobId)
      ) {
        throw new Error(`Generation parent job not found: ${validatedJob.parentJobId}`);
      }
      if (
        validatedJob.sourceAssetId !== null &&
        !project.assets.some((asset) => asset.id === validatedJob.sourceAssetId)
      ) {
        throw new Error(`Generation source asset not found: ${validatedJob.sourceAssetId}`);
      }
      if (
        validatedJob.toneVersionId !== null &&
        !project.toneVersions.some((tone) => tone.id === validatedJob.toneVersionId)
      ) {
        throw new Error(`Generation tone version not found: ${validatedJob.toneVersionId}`);
      }
      for (const candidate of validatedJob.candidates) {
        if (candidate.assetId !== null && !project.assets.some((asset) => asset.id === candidate.assetId)) {
          throw new Error(`Generation candidate references a missing asset: ${candidate.assetId}`);
        }
      }
      const existingIndex = project.jobs.findIndex((item) => item.id === validatedJob.id);
      const jobs = [...project.jobs];
      if (existingIndex === -1) jobs.push(validatedJob);
      else jobs[existingIndex] = validatedJob;
      await this.writeProjectUnlocked(
        toneProjectSchema.parse({ ...project, jobs, updatedAt: this.timestamp() }),
      );
      return validatedJob;
    });
  }

  async getJob(projectId: string, jobId: string): Promise<GenerationJob | null> {
    const project = await this.getProject(projectId);
    if (project === null) return null;
    const safeJobId = this.validateId(jobId);
    return project.jobs.find((job) => job.id === safeJobId) ?? null;
  }

  async findAsset(projectId: string, assetId: string): Promise<Asset | null> {
    const project = await this.getProject(projectId);
    if (project === null) return null;
    const safeAssetId = this.validateId(assetId);
    return project.assets.find((asset) => asset.id === safeAssetId) ?? null;
  }

  async saveGeneratedAsset(projectId: string, input: SaveGeneratedAssetInput): Promise<Asset> {
    return await this.withProjectLock(projectId, async (project) => {
      const job = project.jobs.find((item) => item.id === this.validateId(input.jobId));
      if (!job) throw new Error(`Generation job not found: ${input.jobId}`);
      if (input.role === "derivative" && job.kind !== "derivative") {
        throw new Error("Derivative assets must belong to derivative jobs.");
      }
      if (input.role === "candidate" && job.kind === "derivative") {
        throw new Error("Derivative jobs cannot produce regular candidate assets.");
      }
      if (input.toneVersionId !== job.toneVersionId) {
        throw new Error("Asset toneVersionId must match its generation job.");
      }
      if (
        project.assets.some(
          (asset) =>
            asset.jobId === job.id && asset.candidateNumber === input.candidateNumber,
        )
      ) {
        throw new Error(`Candidate ${input.candidateNumber} already has a saved asset for this job.`);
      }

      const assetId = input.id ? this.validateId(input.id) : this.nextId("asset");
      if (project.assets.some((asset) => asset.id === assetId)) {
        throw new Error(`Asset ID already exists: ${assetId}`);
      }
      if (input.processedImage) {
        await this.validateProcessedImage(job.outputMode, input.processedImage);
      }
      const raw = await this.buildStoredImage(
        project.id,
        "raw",
        `${assetId}-source`,
        input.rawImage,
      );
      const processed = input.processedImage
        ? await this.buildStoredImage(
            project.id,
            "processed",
            `${assetId}-final`,
            input.processedImage,
          )
        : null;
      const asset = assetSchema.parse({
        id: assetId,
        projectId: project.id,
        jobId: job.id,
        role: input.role,
        candidateNumber: input.candidateNumber,
        outputMode: job.outputMode,
        toneVersionId: input.toneVersionId,
        originalFileName: assertSafeOriginalFileName(input.rawImage.originalFileName),
        raw,
        processed,
        createdAt: this.timestamp(),
      });
      await this.writeProjectUnlocked(
        toneProjectSchema.parse({
          ...project,
          assets: [...project.assets, asset],
          updatedAt: this.timestamp(),
        }),
      );
      return asset;
    });
  }

  async attachProcessedAsset(
    projectId: string,
    assetId: string,
    processedImage: BinaryImageInput,
  ): Promise<Asset> {
    return await this.withProjectLock(projectId, async (project) => {
      const safeAssetId = this.validateId(assetId);
      const assetIndex = project.assets.findIndex((asset) => asset.id === safeAssetId);
      if (assetIndex === -1) throw new Error(`Asset not found: ${safeAssetId}`);
      const existing = project.assets[assetIndex];
      if (existing.role === "reference") throw new Error("Reference assets are never post-processed.");
      if (existing.processed !== null) throw new Error("Processed assets are immutable.");

      if (existing.outputMode === null) {
        throw new Error("Generated assets must retain their output mode.");
      }
      await this.validateProcessedImage(existing.outputMode, processedImage);

      const processed = await this.buildStoredImage(
        project.id,
        "processed",
        `${existing.id}-final`,
        processedImage,
      );
      const updatedAsset = assetSchema.parse({ ...existing, processed });
      const assets = [...project.assets];
      assets[assetIndex] = updatedAsset;
      await this.writeProjectUnlocked(
        toneProjectSchema.parse({ ...project, assets, updatedAt: this.timestamp() }),
      );
      return updatedAsset;
    });
  }

  getAssetAbsolutePath(projectId: string, file: StoredImageFile): string {
    return this.resolveStoredProjectPath(projectId, file.relativePath);
  }

  private instructionHistory(project: ToneProject, sourceAsset: Asset): string[] {
    if (sourceAsset.jobId === null) return [];
    const jobsById = new Map(project.jobs.map((job) => [job.id, job]));
    const history: string[] = [];
    const visited = new Set<string>();
    let currentJob: GenerationJob | undefined = jobsById.get(sourceAsset.jobId);
    while (currentJob) {
      if (visited.has(currentJob.id)) throw new Error("A cycle was found in generation job history.");
      visited.add(currentJob.id);
      if (currentJob.kind === "refine") history.unshift(currentJob.instruction);
      if (currentJob.parentJobId === null) break;
      const parentJob = jobsById.get(currentJob.parentJobId);
      if (!parentJob) throw new Error(`Generation parent job not found: ${currentJob.parentJobId}`);
      currentJob = parentJob;
    }
    return history;
  }

  async finalizeTone(projectId: string, assetId: string): Promise<ToneVersion> {
    return await this.withProjectLock(projectId, async (project) => {
      const safeAssetId = this.validateId(assetId);
      const asset = project.assets.find((item) => item.id === safeAssetId);
      if (!asset || asset.role === "reference") {
        throw new Error("Only a generated asset can become a tone reference.");
      }
      if (asset.processed === null || asset.outputMode === null) {
        throw new Error("The selected asset must finish local post-processing before finalization.");
      }
      if (asset.jobId === null) {
        throw new Error("Finalized assets must retain their generation job.");
      }
      const generationJob = project.jobs.find((job) => job.id === asset.jobId);
      const completedCandidate = generationJob?.candidates.find(
        (candidate) =>
          candidate.candidateNumber === asset.candidateNumber &&
          candidate.status === "completed" &&
          candidate.assetId === asset.id,
      );
      if (!generationJob || !completedCandidate) {
        throw new Error("The selected asset must be recorded as a completed generation candidate.");
      }
      if (project.toneVersions.some((tone) => tone.sourceAssetId === asset.id)) {
        throw new Error("This asset is already an immutable tone version.");
      }

      const version = project.toneVersions.reduce(
        (highest, tone) => Math.max(highest, tone.version),
        0,
      ) + 1;
      const extension = asset.outputMode === "jpg" ? ".jpg" : ".png";
      const exportAbsolutePath = path.join(
        this.outputRoot,
        project.id,
        `tone-v${version}${extension}`,
      );
      assertInside(this.outputRoot, exportAbsolutePath);
      const sourcePath = this.resolveStoredProjectPath(project.id, asset.processed.relativePath);
      const exportBytes = await readFile(sourcePath);
      await this.atomicWrite(exportAbsolutePath, exportBytes, false);

      const createdAt = this.timestamp();
      const toneVersion: ToneVersion = {
        id: this.nextId("tone"),
        projectId: project.id,
        version,
        label: `Tone v${version}`,
        sourceAssetId: asset.id,
        outputMode: asset.outputMode,
        exportPath: this.workspaceRelative(exportAbsolutePath),
        conceptSnapshot: project.concept,
        instructionHistory: this.instructionHistory(project, asset),
        createdAt,
      };

      try {
        await this.writeProjectUnlocked(
          toneProjectSchema.parse({
            ...project,
            selectedAssetId: asset.id,
            activeToneVersionId: toneVersion.id,
            toneVersions: [...project.toneVersions, toneVersion],
            updatedAt: createdAt,
          }),
        );
      } catch (error) {
        await rm(exportAbsolutePath, { force: true });
        throw error;
      }
      return toneVersion;
    });
  }
}
