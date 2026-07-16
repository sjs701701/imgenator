import "server-only";

import type {
  GenerationCandidate,
  GenerationJob,
  ToneProject,
  ToneVersion,
} from "@/lib/domain";
import type {
  StudioAssetStatus,
  StudioAssetView,
  StudioJobStatus,
  StudioJobView,
  StudioProjectView,
  ToneVersionView,
} from "@/lib/api-contract";

function normalizeJobStatus(status: GenerationJob["status"]): StudioJobStatus {
  if (status === "generating") return "running";
  if (status === "post-processing") return "postprocessing";
  return status;
}

function normalizeCandidateStatus(
  status: GenerationCandidate["status"],
): StudioAssetStatus {
  if (status === "generating") return "running";
  if (status === "post-processing") return "postprocessing";
  return status;
}

function assetStatus(job: GenerationJob | null, assetId: string): StudioAssetStatus {
  if (job === null) return "completed";
  const matchingCandidate = job.candidates.find((candidate) => candidate.assetId === assetId);
  if (matchingCandidate) return normalizeCandidateStatus(matchingCandidate.status);

  const normalizedJobStatus = normalizeJobStatus(job.status);
  if (normalizedJobStatus === "partial") return "completed";
  if (normalizedJobStatus === "interrupted") return "failed";
  return normalizedJobStatus;
}

function toneRecipe(tone: ToneVersion): string {
  return [tone.conceptSnapshot, ...tone.instructionHistory].join(" · ");
}

export function toToneVersionView(tone: ToneVersion): ToneVersionView {
  return {
    id: tone.id,
    version: tone.version,
    label: tone.label,
    sourceAssetId: tone.sourceAssetId,
    outputMode: tone.outputMode,
    recipe: toneRecipe(tone),
    createdAt: tone.createdAt,
  };
}

export function toProjectView(project: ToneProject): StudioProjectView {
  const jobsById = new Map(project.jobs.map((job) => [job.id, job]));
  const assets: StudioAssetView[] = project.assets.map((asset) => {
    const job = asset.jobId === null ? null : jobsById.get(asset.jobId);
    if (asset.jobId !== null && job === undefined) {
      throw new Error(`Asset ${asset.id} references missing generation job ${asset.jobId}.`);
    }
    const resolvedJob = job ?? null;
    const displayFile = asset.processed ?? asset.raw;
    return {
      id: asset.id,
      projectId: asset.projectId,
      role: asset.role,
      candidateNumber: asset.candidateNumber,
      generationId: asset.jobId,
      parentAssetId: resolvedJob?.sourceAssetId ?? null,
      toneVersionId: asset.toneVersionId,
      prompt: resolvedJob?.instruction ?? null,
      mimeType: displayFile.mimeType,
      status: assetStatus(resolvedJob, asset.id),
      downloadReady: asset.role === "reference" || asset.processed !== null,
      createdAt: asset.createdAt,
    };
  });

  return {
    id: project.id,
    name: project.name,
    assetType: project.assetType,
    concept: project.concept,
    outputMode: project.outputMode,
    canvasPreset: project.canvasPreset,
    referenceAssetId: project.referenceAssetId,
    selectedAssetId: project.selectedAssetId,
    activeToneVersionId: project.activeToneVersionId,
    assets,
    toneVersions: project.toneVersions.map(toToneVersionView),
    latestJob:
      project.jobs.length === 0
        ? null
        : toJobView(
            [...project.jobs].sort((left, right) =>
              left.createdAt.localeCompare(right.createdAt),
            )[project.jobs.length - 1],
          ),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

export function toJobView(job: GenerationJob): StudioJobView {
  const errors = job.candidates.flatMap((candidate) =>
    candidate.error === null ? [] : [candidate.error],
  );
  return {
    id: job.id,
    projectId: job.projectId,
    kind: job.kind,
    status: normalizeJobStatus(job.status),
    completedCount: job.candidates.filter((candidate) => candidate.status === "completed").length,
    expectedCount: 2,
    error: errors.length === 0 ? null : errors.join("\n"),
    candidates: job.candidates.map((candidate) => ({
      candidateNumber: candidate.candidateNumber,
      status: normalizeCandidateStatus(candidate.status),
      assetId: candidate.assetId,
      error: candidate.error,
      fallbackJpgAvailable: candidate.fallbackJpgAvailable ?? false,
    })),
  };
}
