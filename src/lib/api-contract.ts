import type { CanvasPreset, GenerationKind, OutputMode } from "@/lib/domain";
import type { ReferenceAnalysis } from "@/lib/reference-analysis";

export type StudioAssetRole = "reference" | "candidate" | "derivative";
export type StudioAssetStatus =
  | "queued"
  | "running"
  | "postprocessing"
  | "completed"
  | "failed";

export interface StudioAssetView {
  id: string;
  projectId: string;
  role: StudioAssetRole;
  candidateNumber: 1 | 2 | null;
  generationId: string | null;
  parentAssetId: string | null;
  toneVersionId: string | null;
  prompt: string | null;
  mimeType: "image/jpeg" | "image/png";
  status: StudioAssetStatus;
  downloadReady: boolean;
  createdAt: string;
}

export interface ToneVersionView {
  id: string;
  version: number;
  label: string;
  sourceAssetId: string;
  outputMode: OutputMode;
  recipe: string;
  createdAt: string;
}

export interface StudioProjectView {
  id: string;
  name: string;
  assetType: string;
  concept: string;
  outputMode: OutputMode;
  canvasPreset: CanvasPreset;
  referenceAssetId: string;
  selectedAssetId: string | null;
  activeToneVersionId: string | null;
  assets: StudioAssetView[];
  toneVersions: ToneVersionView[];
  latestJob: StudioJobView | null;
  createdAt: string;
  updatedAt: string;
}

export type StudioJobStatus =
  | "queued"
  | "running"
  | "postprocessing"
  | "completed"
  | "partial"
  | "failed"
  | "interrupted";

export interface StudioJobView {
  id: string;
  projectId: string;
  kind: GenerationKind;
  status: StudioJobStatus;
  completedCount: number;
  expectedCount: 2;
  error: string | null;
  candidates: Array<{
    candidateNumber: 1 | 2;
    status: StudioAssetStatus;
    assetId: string | null;
    error: string | null;
    fallbackJpgAvailable: boolean;
  }>;
}

export interface CodexStatusView {
  connected: boolean;
  accountType: "chatgpt" | null;
  planType: string | null;
  imageGeneration: boolean;
  message: string | null;
}

export interface BootstrapPayload {
  csrfToken: string;
  codex: CodexStatusView;
  projects: StudioProjectView[];
}

export interface ProjectsPayload {
  projects: StudioProjectView[];
}

export interface ProjectPayload {
  project: StudioProjectView;
}

export interface JobPayload {
  job: StudioJobView;
}

export type AnalyzeReferencePayload = ReferenceAnalysis;

export interface ApiErrorPayload {
  error: string;
}
