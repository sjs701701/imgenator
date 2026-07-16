import { z } from "zod";

export const CHROMA_KEY_COLOR = "#00FF00" as const;
export const OUTPUT_MODES = ["jpg", "transparent-png"] as const;
export const CANVAS_PRESETS = ["square", "landscape", "portrait"] as const;
export const GENERATION_KINDS = ["initial", "refine", "derivative"] as const;
export const GENERATION_JOB_STATUSES = [
  "queued",
  "generating",
  "post-processing",
  "completed",
  "partial",
  "failed",
] as const;
export const CANDIDATE_STATUSES = [
  "queued",
  "generating",
  "post-processing",
  "completed",
  "failed",
] as const;

export const outputModeSchema = z.enum(OUTPUT_MODES);
export const canvasPresetSchema = z.enum(CANVAS_PRESETS);
export const generationKindSchema = z.enum(GENERATION_KINDS);
export const generationJobStatusSchema = z.enum(GENERATION_JOB_STATUSES);
export const candidateStatusSchema = z.enum(CANDIDATE_STATUSES);
export const candidateNumberSchema = z.union([z.literal(1), z.literal(2)]);

export type OutputMode = z.infer<typeof outputModeSchema>;
export type CanvasPreset = z.infer<typeof canvasPresetSchema>;
export type GenerationKind = z.infer<typeof generationKindSchema>;
export type GenerationJobStatus = z.infer<typeof generationJobStatusSchema>;
export type CandidateStatus = z.infer<typeof candidateStatusSchema>;
export type CandidateNumber = z.infer<typeof candidateNumberSchema>;

export const safeIdentifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
    "Identifier may contain only letters, numbers, underscores, and hyphens.",
  );

const isoTimestampSchema = z.string().datetime({ offset: true });

const storedRelativePathSchema = z.string().min(1).refine((value) => {
  if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return false;
  }

  const segments = value.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}, "Stored paths must be safe workspace-relative POSIX paths.");

export const imageMimeTypeSchema = z.enum(["image/jpeg", "image/png"]);

export const storedImageFileSchema = z
  .object({
    relativePath: storedRelativePathSchema,
    mimeType: imageMimeTypeSchema,
    byteLength: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    hasAlpha: z.boolean(),
  })
  .strict();

export type StoredImageFile = z.infer<typeof storedImageFileSchema>;

export const assetSchema = z
  .object({
    id: safeIdentifierSchema,
    projectId: safeIdentifierSchema,
    jobId: safeIdentifierSchema.nullable(),
    role: z.enum(["reference", "candidate", "derivative"]),
    candidateNumber: candidateNumberSchema.nullable(),
    outputMode: outputModeSchema.nullable(),
    toneVersionId: safeIdentifierSchema.nullable(),
    originalFileName: z.string().min(1).max(255),
    raw: storedImageFileSchema,
    processed: storedImageFileSchema.nullable(),
    createdAt: isoTimestampSchema,
  })
  .strict()
  .superRefine((asset, context) => {
    if (asset.role === "reference") {
      if (
        asset.jobId !== null ||
        asset.candidateNumber !== null ||
        asset.outputMode !== null ||
        asset.toneVersionId !== null
      ) {
        context.addIssue({
          code: "custom",
          message: "Reference assets cannot belong to a job, candidate, output mode, or tone version.",
        });
      }
      return;
    }

    if (asset.jobId === null || asset.candidateNumber === null || asset.outputMode === null) {
      context.addIssue({
        code: "custom",
        message: "Generated assets require a job, candidate number, and output mode.",
      });
    }

    if (asset.role === "candidate" && asset.toneVersionId !== null) {
      context.addIssue({
        code: "custom",
        message: "Candidate assets are not tied to an existing tone version.",
      });
    }

    if (asset.role === "derivative" && asset.toneVersionId === null) {
      context.addIssue({
        code: "custom",
        message: "Derivative assets must retain the tone version they were generated from.",
      });
    }
  });

export type Asset = z.infer<typeof assetSchema>;

export const generationCandidateSchema = z
  .object({
    candidateNumber: candidateNumberSchema,
    status: candidateStatusSchema,
    assetId: safeIdentifierSchema.nullable(),
    error: z.string().min(1).nullable(),
    threadId: z.string().min(1).nullable().optional(),
    turnId: z.string().min(1).nullable().optional(),
    fallbackJpgAvailable: z.boolean().optional(),
  })
  .strict()
  .superRefine((candidate, context) => {
    if (candidate.status === "completed" && candidate.assetId === null) {
      context.addIssue({ code: "custom", message: "A completed candidate requires an asset." });
    }
    if (candidate.status !== "completed" && candidate.assetId !== null) {
      context.addIssue({
        code: "custom",
        message: "Only completed candidates may reference an asset.",
      });
    }
    if (candidate.status === "failed" && candidate.error === null) {
      context.addIssue({ code: "custom", message: "A failed candidate requires an error." });
    }
    if (candidate.status !== "failed" && candidate.error !== null) {
      context.addIssue({ code: "custom", message: "Only failed candidates may retain an error." });
    }
    if ((candidate.threadId ?? null) === null && (candidate.turnId ?? null) !== null) {
      context.addIssue({
        code: "custom",
        message: "A saved Codex turn requires its source thread.",
      });
    }
    if (candidate.fallbackJpgAvailable && candidate.status !== "failed") {
      context.addIssue({
        code: "custom",
        message: "JPG fallback is available only for a failed post-processing candidate.",
      });
    }
  });

export type GenerationCandidate = z.infer<typeof generationCandidateSchema>;

export const generationPromptSnapshotSchema = z
  .object({
    candidateNumber: candidateNumberSchema,
    prompt: z.string().min(1),
    referenceImagePaths: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type GenerationPromptSnapshot = z.infer<typeof generationPromptSnapshotSchema>;

export const generationJobSchema = z
  .object({
    id: safeIdentifierSchema,
    projectId: safeIdentifierSchema,
    kind: generationKindSchema,
    status: generationJobStatusSchema,
    outputMode: outputModeSchema,
    canvasPreset: canvasPresetSchema,
    instruction: z.string().min(1),
    parentJobId: safeIdentifierSchema.nullable(),
    sourceAssetId: safeIdentifierSchema.nullable(),
    toneVersionId: safeIdentifierSchema.nullable(),
    prompts: z.array(generationPromptSnapshotSchema).length(2),
    candidates: z.array(generationCandidateSchema).length(2),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
    startedAt: isoTimestampSchema.nullable(),
    completedAt: isoTimestampSchema.nullable(),
  })
  .strict()
  .superRefine((job, context) => {
    const candidateNumbers = new Set(job.candidates.map((candidate) => candidate.candidateNumber));
    const promptNumbers = new Set(job.prompts.map((prompt) => prompt.candidateNumber));
    if (candidateNumbers.size !== 2 || promptNumbers.size !== 2) {
      context.addIssue({ code: "custom", message: "Every job requires one record for candidates 1 and 2." });
    }

    if (job.kind === "initial" && (job.sourceAssetId !== null || job.toneVersionId !== null)) {
      context.addIssue({
        code: "custom",
        message: "Initial jobs cannot depend on a generated asset or tone version.",
      });
    }
    if (job.kind === "refine" && job.sourceAssetId === null) {
      context.addIssue({ code: "custom", message: "Refinement jobs require a selected source asset." });
    }
    if (job.kind === "derivative" && (job.sourceAssetId === null || job.toneVersionId === null)) {
      context.addIssue({
        code: "custom",
        message: "Derivative jobs require both a tone source asset and tone version.",
      });
    }

    const statuses = job.candidates.map((candidate) => candidate.status);
    if (job.status === "completed" && !statuses.every((status) => status === "completed")) {
      context.addIssue({ code: "custom", message: "Completed jobs require two completed candidates." });
    }
    if (job.status === "failed" && !statuses.every((status) => status === "failed")) {
      context.addIssue({ code: "custom", message: "Failed jobs require two failed candidates." });
    }
    if (
      job.status === "partial" &&
      !(statuses.includes("completed") && statuses.includes("failed"))
    ) {
      context.addIssue({
        code: "custom",
        message: "Partially completed jobs require at least one success and one failure.",
      });
    }
  });

export type GenerationJob = z.infer<typeof generationJobSchema>;

export const toneVersionSchema = z
  .object({
    id: safeIdentifierSchema,
    projectId: safeIdentifierSchema,
    version: z.number().int().positive(),
    label: z.string().min(1),
    sourceAssetId: safeIdentifierSchema,
    outputMode: outputModeSchema,
    exportPath: storedRelativePathSchema,
    conceptSnapshot: z.string().min(1),
    instructionHistory: z.array(z.string().min(1)),
    createdAt: isoTimestampSchema,
  })
  .strict();

export type ToneVersion = z.infer<typeof toneVersionSchema>;

export const toneProjectSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: safeIdentifierSchema,
    name: z.string().trim().min(1).max(120),
    assetType: z.string().trim().min(1).max(120),
    concept: z.string().trim().min(1).max(8_000),
    outputMode: outputModeSchema,
    canvasPreset: canvasPresetSchema,
    referenceAssetId: safeIdentifierSchema,
    selectedAssetId: safeIdentifierSchema.nullable(),
    activeToneVersionId: safeIdentifierSchema.nullable(),
    jobs: z.array(generationJobSchema),
    assets: z.array(assetSchema),
    toneVersions: z.array(toneVersionSchema),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .strict()
  .superRefine((project, context) => {
    const assetIds = new Set(project.assets.map((asset) => asset.id));
    const jobIds = new Set(project.jobs.map((job) => job.id));
    const toneIds = new Set(project.toneVersions.map((tone) => tone.id));
    const toneVersionNumbers = new Set(project.toneVersions.map((tone) => tone.version));
    if (assetIds.size !== project.assets.length) {
      context.addIssue({ code: "custom", message: "Asset IDs must be unique within a project." });
    }
    if (jobIds.size !== project.jobs.length) {
      context.addIssue({ code: "custom", message: "Job IDs must be unique within a project." });
    }
    if (toneIds.size !== project.toneVersions.length) {
      context.addIssue({ code: "custom", message: "Tone version IDs must be unique within a project." });
    }
    if (toneVersionNumbers.size !== project.toneVersions.length) {
      context.addIssue({ code: "custom", message: "Tone version numbers must be unique within a project." });
    }

    const reference = project.assets.find((asset) => asset.id === project.referenceAssetId);
    if (reference?.role !== "reference") {
      context.addIssue({ code: "custom", message: "referenceAssetId must identify the reference asset." });
    }
    if (project.selectedAssetId !== null && !assetIds.has(project.selectedAssetId)) {
      context.addIssue({ code: "custom", message: "selectedAssetId must identify a project asset." });
    }
    if (project.activeToneVersionId !== null && !toneIds.has(project.activeToneVersionId)) {
      context.addIssue({
        code: "custom",
        message: "activeToneVersionId must identify a preserved tone version.",
      });
    }
    const latestTone = project.toneVersions.reduce<z.infer<typeof toneVersionSchema> | null>(
      (latest, tone) => (latest === null || tone.version > latest.version ? tone : latest),
      null,
    );
    if (latestTone === null && project.activeToneVersionId !== null) {
      context.addIssue({ code: "custom", message: "A project without tone versions cannot have an active tone." });
    }
    if (latestTone !== null && project.activeToneVersionId !== latestTone.id) {
      context.addIssue({ code: "custom", message: "The latest preserved tone version must be active." });
    }
    if (project.jobs.some((job) => job.projectId !== project.id)) {
      context.addIssue({ code: "custom", message: "Every job must belong to its containing project." });
    }
    if (project.assets.some((asset) => asset.projectId !== project.id)) {
      context.addIssue({ code: "custom", message: "Every asset must belong to its containing project." });
    }
    if (project.toneVersions.some((tone) => tone.projectId !== project.id)) {
      context.addIssue({ code: "custom", message: "Every tone version must belong to its containing project." });
    }
    if (project.toneVersions.some((tone) => !assetIds.has(tone.sourceAssetId))) {
      context.addIssue({ code: "custom", message: "Every tone version must retain its source asset." });
    }
  });

export type ToneProject = z.infer<typeof toneProjectSchema>;

export function deriveJobStatus(candidates: readonly GenerationCandidate[]): GenerationJobStatus {
  if (candidates.length !== 2 || new Set(candidates.map((item) => item.candidateNumber)).size !== 2) {
    throw new Error("A generation job must contain exactly candidates 1 and 2.");
  }

  const statuses = candidates.map((candidate) => candidate.status);
  if (statuses.every((status) => status === "completed")) return "completed";
  if (statuses.every((status) => status === "failed")) return "failed";
  if (statuses.includes("completed") && statuses.includes("failed")) return "partial";
  if (statuses.includes("post-processing")) return "post-processing";
  if (statuses.includes("generating")) return "generating";
  return "queued";
}
