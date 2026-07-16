"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleDot,
  Download,
  FolderOpen,
  Layers3,
  LoaderCircle,
  Menu,
  Plus,
  RefreshCw,
  Sparkles,
  WandSparkles,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { CandidateErrorTile, CandidateTile } from "./candidate-tile";
import {
  type CreateProjectInput,
  ProjectCreateDialog,
} from "./project-create-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type {
  BootstrapPayload,
  CodexStatusView,
  StudioAssetView,
  StudioJobView,
  StudioProjectView,
} from "@/lib/api-contract";
import { cn } from "@/lib/utils";

type StudioAsset = StudioAssetView;
type StudioProject = StudioProjectView;
type StudioJob = StudioJobView;
type CodexStatus = CodexStatusView;
type ActionMode = "refine" | "derivative";

const terminalJobStates = new Set<StudioJob["status"]>([
  "completed",
  "partial",
  "failed",
  "interrupted",
]);

const stepLabels = ["레퍼런스", "방향 선택", "미세조정", "톤 확장"];

function DirectionControls({
  className,
  idSuffix,
  hasTone,
  actionMode,
  instruction,
  onActionModeChange,
  onInstructionChange,
}: {
  className?: string;
  idSuffix: "mobile" | "desktop";
  hasTone: boolean;
  actionMode: ActionMode;
  instruction: string;
  onActionModeChange: (mode: ActionMode) => void;
  onInstructionChange: (value: string) => void;
}) {
  return (
    <div className={cn("space-y-4", className)}>
      {hasTone ? (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-white/[0.035] p-1">
          <button
            type="button"
            onClick={() => onActionModeChange("derivative")}
            className={cn(
              "rounded-md px-2 py-2 text-xs transition-colors",
              actionMode === "derivative"
                ? "bg-white/9 text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            같은 톤 확장
          </button>
          <button
            type="button"
            onClick={() => onActionModeChange("refine")}
            className={cn(
              "rounded-md px-2 py-2 text-xs transition-colors",
              actionMode === "refine"
                ? "bg-white/9 text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            선택본 다듬기
          </button>
        </div>
      ) : null}

      <div>
        <label htmlFor={`direction-instruction-${idSuffix}`} className="text-xs text-muted-foreground">
          {actionMode === "derivative" && hasTone
            ? "같은 톤으로 만들 새 대상"
            : "수정할 내용을 한 문장으로"}
        </label>
        <Textarea
          id={`direction-instruction-${idSuffix}`}
          value={instruction}
          onChange={(event) => onInstructionChange(event.target.value)}
          placeholder={
            actionMode === "derivative" && hasTone
              ? "예: 같은 톤의 캘린더 아이콘"
              : "예: 색만 조금 더 차갑게, 형태는 그대로"
          }
          maxLength={800}
          className="mt-2 min-h-24 resize-none bg-white/[0.035] leading-6"
        />
        <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
          한 번에 한 가지만 바꾸면 원래 방향이 더 잘 유지됩니다.
        </p>
      </div>
    </div>
  );
}

function sortByDate<T extends { createdAt: string }>(items: T[]): T[] {
  return [...items].sort(
    (left, right) =>
      new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  );
}

function formatRelativeTime(value: string): string {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 60_000),
  );
  if (minutes < 1) return "방금 전";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

function getCurrentCandidates(
  project: StudioProject,
  generationId?: string | null,
): StudioAsset[] {
  const generated = sortByDate(
    project.assets.filter((asset) => asset.role !== "reference"),
  );
  if (generated.length === 0) return [];
  const latestGroup = generationId ?? project.latestJob?.id ?? generated.at(-1)?.generationId;
  if (!latestGroup) return generated.slice(-2);
  return generated.filter((asset) => asset.generationId === latestGroup).slice(-2);
}

function projectStage(project: StudioProject): number {
  const generated = project.assets.filter((asset) => asset.role !== "reference");
  if (generated.length === 0) return project.latestJob ? 2 : 1;
  if (!project.selectedAssetId) return 2;
  if (!project.activeToneVersionId) return 3;
  return 4;
}

export function ToneStudioApp() {
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [localSelectedAssetId, setLocalSelectedAssetId] = useState<string | null>(null);
  const [csrfToken, setCsrfToken] = useState("");
  const [codex, setCodex] = useState<CodexStatus>({
    connected: false,
    accountType: null,
    planType: null,
    imageGeneration: false,
    message: "Codex 연결을 확인하는 중입니다.",
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<StudioJob | null>(null);
  const [retryingCandidate, setRetryingCandidate] = useState<1 | 2 | null>(null);
  const [instruction, setInstruction] = useState("");
  const [actionMode, setActionMode] = useState<ActionMode>("refine");
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sourceRef = useRef<EventSource | null>(null);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );
  const currentJob =
    activeJob?.projectId === selectedProject?.id
      ? activeJob
      : selectedProject?.latestJob ?? null;
  const currentCandidates = useMemo(
    () =>
      selectedProject
        ? getCurrentCandidates(selectedProject, currentJob?.id)
        : [],
    [selectedProject, currentJob?.id],
  );
  const selectedAssetId =
    localSelectedAssetId &&
    selectedProject?.assets.some((asset) => asset.id === localSelectedAssetId)
      ? localSelectedAssetId
      : selectedProject?.selectedAssetId ?? currentCandidates[0]?.id ?? null;
  const selectedAsset = selectedProject?.assets.find(
    (asset) => asset.id === selectedAssetId,
  );
  const currentTone = selectedProject?.toneVersions.find(
    (tone) => tone.id === selectedProject.activeToneVersionId,
  );
  const toneAsset = selectedProject?.assets.find(
    (asset) => asset.id === currentTone?.sourceAssetId,
  );
  const ready =
    codex.connected && codex.accountType === "chatgpt" && codex.imageGeneration;
  const jobRunning =
    currentJob !== null && !terminalJobStates.has(currentJob.status);

  const replaceProject = useCallback((project: StudioProject) => {
    setProjects((current) => {
      const exists = current.some((item) => item.id === project.id);
      return exists
        ? current.map((item) => (item.id === project.id ? project : item))
        : [project, ...current];
    });
  }, []);

  const bootstrap = useCallback(async () => {
    const response = await fetch("/api/bootstrap", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const payload = (await response.json()) as BootstrapPayload & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "앱을 시작하지 못했습니다.");
    setProjects(payload.projects);
    setCsrfToken(payload.csrfToken);
    setCodex(payload.codex);
    setSelectedProjectId((current) => current ?? payload.projects[0]?.id ?? null);
    setActiveJob(payload.projects[0]?.latestJob ?? null);
    setActionMode(payload.projects[0]?.activeToneVersionId ? "derivative" : "refine");
    setLoading(false);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      bootstrap().catch((bootstrapError) => {
        setLoading(false);
        setError(
          bootstrapError instanceof Error
            ? bootstrapError.message
            : "앱을 시작하지 못했습니다.",
        );
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      sourceRef.current?.close();
    };
  }, [bootstrap]);

  function chooseProject(projectId: string) {
    const project = projects.find((item) => item.id === projectId);
    setSelectedProjectId(projectId);
    setLocalSelectedAssetId(null);
    setActiveJob(project?.latestJob ?? null);
    setActionMode(project?.activeToneVersionId ? "derivative" : "refine");
    setInstruction("");
    setError(null);
    setSidebarOpen(false);
  }

  async function apiRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.method && init.method !== "GET") headers.set("x-tone-csrf", csrfToken);
    if (init.body && !(init.body instanceof FormData)) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(url, {
      ...init,
      headers,
      credentials: "same-origin",
      cache: "no-store",
    });
    const payload = (await response.json()) as T & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "요청을 처리하지 못했습니다.");
    return payload;
  }

  async function refreshProject(projectId: string) {
    const payload = await apiRequest<{ project: StudioProject }>(
      `/api/projects/${projectId}`,
    );
    replaceProject(payload.project);
  }

  function listenToJob(job: StudioJob) {
    sourceRef.current?.close();
    setActiveJob(job);
    const source = new EventSource(`/api/jobs/${job.id}/events`);
    sourceRef.current = source;
    source.onmessage = (event) => {
      const nextJob = JSON.parse(event.data) as StudioJob;
      setActiveJob(nextJob);
      if (terminalJobStates.has(nextJob.status)) {
        source.close();
        refreshProject(nextJob.projectId).catch((refreshError) =>
          setError(refreshError instanceof Error ? refreshError.message : "결과를 불러오지 못했습니다."),
        );
      }
    };
    source.onerror = () => {
      source.close();
      setError("진행 상태 연결이 끊겼습니다. 결과는 보존되며 새로고침해 확인할 수 있습니다.");
    };
  }

  async function handleCreateProject(input: CreateProjectInput) {
    setCreating(true);
    try {
      const formData = new FormData();
      formData.set("name", input.name);
      formData.set("concept", input.concept);
      formData.set("assetType", input.assetType);
      formData.set("outputMode", input.outputMode);
      formData.set("canvasPreset", input.canvasPreset);
      formData.set("reference", input.reference);
      const payload = await apiRequest<{ project: StudioProject }>("/api/projects", {
        method: "POST",
        body: formData,
      });
      replaceProject(payload.project);
      setSelectedProjectId(payload.project.id);
      setLocalSelectedAssetId(null);
      setActiveJob(payload.project.latestJob);
    } finally {
      setCreating(false);
    }
  }

  async function handleSelectAsset(assetId: string) {
    if (!selectedProject) return;
    setLocalSelectedAssetId(assetId);
    try {
      const payload = await apiRequest<{ project: StudioProject }>(
        `/api/projects/${selectedProject.id}/select`,
        { method: "POST", body: JSON.stringify({ assetId }) },
      );
      replaceProject(payload.project);
    } catch (selectError) {
      setError(selectError instanceof Error ? selectError.message : "후보를 선택하지 못했습니다.");
    }
  }

  async function startGeneration(kind: StudioJob["kind"]) {
    if (!selectedProject || !ready || jobRunning) return;
    if (kind !== "initial" && !selectedAssetId) {
      setError("먼저 기준이 될 이미지를 선택해 주세요.");
      return;
    }
    if (kind !== "initial" && !instruction.trim()) {
      setError(
        kind === "derivative"
          ? "같은 톤으로 만들 새 대상을 설명해 주세요."
          : "수정할 내용을 한 문장으로 적어주세요.",
      );
      return;
    }

    setError(null);
    try {
      const payload = await apiRequest<{ job: StudioJob }>(
        `/api/projects/${selectedProject.id}/generate`,
        {
          method: "POST",
          body: JSON.stringify({
            kind,
            instruction: instruction.trim() || undefined,
            parentAssetId: selectedAssetId || undefined,
            toneVersionId:
              kind === "derivative" ? selectedProject.activeToneVersionId : undefined,
          }),
        },
      );
      setInstruction("");
      listenToJob(payload.job);
    } catch (generationError) {
      setError(
        generationError instanceof Error
          ? generationError.message
          : "이미지 생성을 시작하지 못했습니다.",
      );
    }
  }

  async function retryCandidate(
    candidateNumber: 1 | 2,
    mode: "regenerate" | "postprocess" = "regenerate",
  ) {
    if (!currentJob || jobRunning) return;
    setRetryingCandidate(candidateNumber);
    setError(null);
    try {
      const payload = await apiRequest<{ job: StudioJob }>(
        `/api/jobs/${currentJob.id}/retry`,
        {
          method: "POST",
          body: JSON.stringify({ candidateNumber, mode }),
        },
      );
      listenToJob(payload.job);
    } catch (retryError) {
      setError(
        retryError instanceof Error
          ? retryError.message
          : "실패한 후보를 다시 시작하지 못했습니다.",
      );
    } finally {
      setRetryingCandidate(null);
    }
  }

  async function finalizeTone() {
    if (!selectedProject || !selectedAssetId) return;
    try {
      const payload = await apiRequest<{ project: StudioProject }>(
        `/api/projects/${selectedProject.id}/finalize`,
        { method: "POST", body: JSON.stringify({ assetId: selectedAssetId }) },
      );
      replaceProject(payload.project);
      setFinalizeOpen(false);
      setActionMode("derivative");
    } catch (finalizeError) {
      setError(
        finalizeError instanceof Error
          ? finalizeError.message
          : "톤 기준을 확정하지 못했습니다.",
      );
    }
  }

  const stage = selectedProject ? projectStage(selectedProject) : 1;
  const historyAssets = selectedProject
    ? sortByDate(selectedProject.assets.filter((asset) => asset.role !== "reference"))
    : [];
  const expectedCount = currentJob?.expectedCount ?? 2;
  const completedCount = currentJob?.completedCount ?? 0;
  const hasGenerationAttempt = currentJob !== null;
  const candidateNumbers = [1, 2] as const;

  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="fixed inset-x-0 top-0 z-50 flex h-16 items-center border-b border-white/8 bg-background/96 px-4 backdrop-blur-md lg:px-5">
        <div className="flex w-full items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setSidebarOpen((value) => !value)}
              aria-label="프로젝트 목록 열기"
              aria-expanded={sidebarOpen}
              aria-controls="tone-project-navigation"
            >
              <Menu />
            </Button>
            <button
              type="button"
              onClick={() => {
                const firstProject = projects[0];
                if (firstProject) chooseProject(firstProject.id);
              }}
              className="group flex items-center gap-2.5"
            >
              <span className="grid size-7 place-items-center rounded-[8px] bg-primary text-primary-foreground transition-transform group-hover:rotate-3">
                <CircleDot className="size-4" />
              </span>
              <span className="font-mono text-[12px] font-semibold uppercase tracking-[0.17em]">
                Tone Studio
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  ready ? "bg-primary" : loading ? "animate-pulse bg-amber-400" : "bg-destructive",
                )}
              />
              <span>{ready ? `ChatGPT ${codex.planType ?? "Pro"}` : codex.message ?? "연결 필요"}</span>
              <span className="text-white/18">/</span>
              <span>API 키 없음</span>
            </div>
            <Button size="lg" onClick={() => setCreateOpen(true)}>
              <Plus />
              <span className="hidden sm:inline">새 프로젝트</span>
              <span className="sm:hidden">새로 만들기</span>
            </Button>
          </div>
        </div>
      </header>

      <div className="pt-16 lg:grid lg:min-h-svh lg:grid-cols-[248px_minmax(0,1fr)_336px]">
        {sidebarOpen ? (
          <button
            type="button"
            aria-label="프로젝트 목록 닫기"
            className="fixed inset-x-0 bottom-0 top-16 z-30 bg-black/55 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        ) : null}
        <nav
          id="tone-project-navigation"
          aria-label="톤 프로젝트"
          className={cn(
            "fixed inset-y-16 left-0 z-40 w-[280px] border-r border-white/8 bg-[#141614] transition-transform duration-300 lg:sticky lg:top-16 lg:h-[calc(100svh-4rem)] lg:w-auto lg:transform-none",
            sidebarOpen ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between px-4 pb-3 pt-5">
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                Projects · {projects.length}
              </p>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="새 프로젝트 만들기"
                onClick={() => setCreateOpen(true)}
              >
                <Plus />
              </Button>
            </div>
            <ScrollArea className="min-h-0 flex-1 px-2">
              <div className="space-y-1 pb-6">
                {loading
                  ? Array.from({ length: 3 }).map((_, index) => (
                      <div key={index} className="flex items-center gap-3 px-2.5 py-3">
                        <Skeleton className="size-10 rounded-lg" />
                        <div className="flex-1 space-y-2">
                          <Skeleton className="h-3 w-4/5" />
                          <Skeleton className="h-2.5 w-1/2" />
                        </div>
                      </div>
                    ))
                  : projects.map((project) => {
                      const tone = project.toneVersions.find(
                        (item) => item.id === project.activeToneVersionId,
                      );
                      return (
                        <button
                          key={project.id}
                          type="button"
                          onClick={() => chooseProject(project.id)}
                          className={cn(
                            "group flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors",
                            selectedProjectId === project.id
                              ? "bg-white/[0.07]"
                              : "hover:bg-white/[0.035]",
                          )}
                        >
                          <span className="relative size-10 shrink-0 overflow-hidden rounded-lg border border-white/8 bg-black/25">
                            <Image
                              src={`/api/assets/${tone?.sourceAssetId ?? project.referenceAssetId}`}
                              alt=""
                              fill
                              unoptimized
                              sizes="40px"
                              className="object-cover"
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-foreground">
                              {project.name}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              {tone ? `Tone v${tone.version}` : `Step ${projectStage(project)}`}
                              <span className="size-0.5 rounded-full bg-white/25" />
                              {formatRelativeTime(project.updatedAt)}
                            </span>
                          </span>
                          <ChevronRight className="size-3.5 text-white/18 transition-transform group-hover:translate-x-0.5 group-hover:text-white/40" />
                        </button>
                      );
                    })}
              </div>
            </ScrollArea>
            <div className="border-t border-white/7 px-4 py-4">
              <p className="text-[11px] leading-5 text-muted-foreground">
                생성 시 레퍼런스와 설명이 OpenAI로 전송됩니다. 결과와 작업 기록은 이 PC에 저장됩니다.
              </p>
            </div>
          </div>
        </nav>

        {sidebarOpen ? (
          <button
            type="button"
            aria-label="프로젝트 목록 닫기"
            className="fixed inset-0 z-30 bg-black/55 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        ) : null}

        <main className="studio-grid min-w-0 lg:min-h-[calc(100svh-4rem)]">
          <AnimatePresence mode="wait">
            {!selectedProject ? (
              <motion.section
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="flex min-h-[calc(100svh-4rem)] items-center justify-center px-6 py-16"
              >
                <div className="relative w-full max-w-[760px] overflow-hidden rounded-[28px] border border-white/10 bg-[#151715]/94 px-7 py-10 sm:px-12 sm:py-14">
                  <div className="absolute -right-20 -top-20 size-64 rounded-full border border-primary/12" />
                  <div className="absolute -right-8 top-10 size-28 rotate-12 rounded-[28px] border border-white/8 bg-white/[0.025]" />
                  <div className="relative max-w-[560px]">
                    <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-primary">
                      Reference → Direction → Tone
                    </p>
                    <h1 className="mt-5 text-balance text-[clamp(2.25rem,6vw,5.2rem)] font-medium leading-[0.94] tracking-[-0.065em]">
                      한 장의 기준으로,
                      <br />한 톤의 세계를 만드세요.
                    </h1>
                    <p className="mt-6 max-w-md text-sm leading-6 text-muted-foreground sm:text-base sm:leading-7">
                      레퍼런스를 올리고 방향을 고른 다음, 같은 결로 필요한 에셋을 이어서 만듭니다.
                    </p>
                    <Button size="lg" className="mt-8" onClick={() => setCreateOpen(true)}>
                      <Plus /> 첫 프로젝트 만들기
                      <ArrowRight />
                    </Button>
                  </div>
                </div>
              </motion.section>
            ) : (
              <motion.section
                key={selectedProject.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.24 }}
                className="min-h-[calc(100svh-4rem)] px-4 py-5 sm:px-6 sm:py-7 xl:px-8"
              >
                <div className="mx-auto max-w-[1120px]">
                  <div className="mb-6 flex items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                        Step {stage} / 4
                        <span className="h-px w-5 bg-primary/70" />
                        <span className="text-primary">{stepLabels[stage - 1]}</span>
                      </div>
                      <h1 className="mt-2 text-2xl font-medium tracking-[-0.045em] sm:text-3xl">
                        {selectedProject.name}
                      </h1>
                    </div>
                    {currentTone ? (
                      <Badge className="mt-1 border-primary/20 bg-primary/10 font-mono text-[10px] uppercase tracking-[0.12em] text-primary">
                        Tone v{currentTone.version}
                      </Badge>
                    ) : null}
                  </div>

                  {!hasGenerationAttempt && !jobRunning ? (
                    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_250px]">
                      <div
                        className={cn(
                          "relative overflow-hidden rounded-[22px] border border-white/10 bg-[#101210]",
                          selectedProject.canvasPreset === "square" && "aspect-square",
                          selectedProject.canvasPreset === "landscape" && "aspect-[3/2]",
                          selectedProject.canvasPreset === "portrait" && "mx-auto aspect-[2/3] w-full max-w-[560px]",
                          selectedProject.outputMode === "transparent-png" && "alpha-grid",
                        )}
                      >
                        <Image
                          src={`/api/assets/${selectedProject.referenceAssetId}`}
                          alt="레퍼런스 이미지"
                          fill
                          unoptimized
                          priority
                          sizes="(max-width: 1024px) 100vw, 65vw"
                          className="object-contain"
                        />
                        <span className="absolute left-4 top-4 rounded-full bg-black/70 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-white/75">
                          Reference
                        </span>
                      </div>
                      <div className="flex flex-col justify-end border-l border-white/8 pl-0 lg:pl-6">
                        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-primary">
                          Ready to explore
                        </p>
                        <h2 className="mt-3 text-xl font-medium tracking-[-0.03em]">
                          첫 방향을 두 가지로 탐색합니다
                        </h2>
                        <p className="mt-3 text-sm leading-6 text-muted-foreground">
                          두 후보는 각각 별도로 생성됩니다. 마음에 드는 방향 하나를 선택해 다음 단계로 이어가세요.
                        </p>
                        <Button
                          size="lg"
                          className="mt-6 w-full"
                          disabled={!ready}
                          onClick={() => startGeneration("initial")}
                        >
                          <Sparkles /> 후보 2개 만들기
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {jobRunning ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {Array.from({ length: expectedCount }).map((_, index) => (
                        <div
                          key={index}
                          className={cn(
                            "relative overflow-hidden rounded-[18px] border border-white/9 bg-[#121412]",
                            selectedProject.canvasPreset === "square" && "aspect-square",
                            selectedProject.canvasPreset === "landscape" && "aspect-[3/2]",
                            selectedProject.canvasPreset === "portrait" && "aspect-[2/3]",
                          )}
                        >
                          <div className="absolute inset-0 animate-pulse bg-[radial-gradient(circle_at_30%_25%,color-mix(in_oklch,var(--primary)_9%,transparent),transparent_40%)]" />
                          <div className="absolute inset-0 grid place-items-center">
                            <div className="text-center">
                              <LoaderCircle className="mx-auto size-5 animate-spin text-primary" />
                              <p className="mt-3 text-sm">후보 {index + 1} 생성 중</p>
                              <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                                {currentJob?.status === "postprocessing" ? "Background cleanup" : "Codex image generation"}
                              </p>
                            </div>
                          </div>
                          {index < completedCount ? (
                            <div className="absolute right-3 top-3 grid size-7 place-items-center rounded-full bg-primary text-primary-foreground">
                              <Check className="size-4" />
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {hasGenerationAttempt && !jobRunning ? (
                    <>
                      <div className="grid items-start gap-4 sm:grid-cols-2">
                        {candidateNumbers.map((candidateNumber) => {
                          const asset = currentCandidates.find(
                            (item) => item.candidateNumber === candidateNumber,
                          );
                          const candidate = currentJob?.candidates.find(
                            (item) => item.candidateNumber === candidateNumber,
                          );
                          if (asset) {
                            return (
                              <CandidateTile
                                key={asset.id}
                                asset={asset}
                                index={candidateNumber - 1}
                                selected={selectedAssetId === asset.id}
                                transparent={selectedProject.outputMode === "transparent-png"}
                                aspect={selectedProject.canvasPreset}
                                onSelect={(nextAsset) => handleSelectAsset(nextAsset.id)}
                              />
                            );
                          }
                          if (candidate?.status === "failed") {
                            return (
                              <CandidateErrorTile
                                key={candidateNumber}
                                index={candidateNumber - 1}
                                aspect={selectedProject.canvasPreset}
                                error={candidate.error}
                                retrying={retryingCandidate === candidateNumber}
                                onRetry={() => retryCandidate(candidateNumber)}
                                onReprocess={
                                  candidate.fallbackJpgAvailable
                                    ? () => retryCandidate(candidateNumber, "postprocess")
                                    : undefined
                                }
                                fallbackJpgHref={
                                  candidate.fallbackJpgAvailable
                                    ? `/api/jobs/${currentJob?.id}/candidates/${candidateNumber}/fallback-jpg`
                                    : undefined
                                }
                              />
                            );
                          }
                          return (
                            <div
                              key={candidateNumber}
                              className={cn(
                                "grid place-items-center rounded-[18px] border border-white/9 bg-[#121412]",
                                selectedProject.canvasPreset === "square" && "aspect-square",
                                selectedProject.canvasPreset === "landscape" && "aspect-[3/2]",
                                selectedProject.canvasPreset === "portrait" && "aspect-[2/3]",
                              )}
                            >
                              <p className="text-xs text-muted-foreground">결과를 불러오는 중입니다</p>
                            </div>
                          );
                        })}
                      </div>

                      {historyAssets.length > currentCandidates.length ? (
                        <div className="mt-10 border-t border-white/9 pt-5">
                          <div className="mb-3 flex items-center justify-between">
                            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                              Previous directions · {historyAssets.length - currentCandidates.length}
                            </p>
                            <span className="text-[11px] text-muted-foreground">선택해 이전 단계로 되돌아갈 수 있습니다</span>
                          </div>
                          <div className="flex gap-2 overflow-x-auto pb-2 thin-scrollbar">
                            {historyAssets
                              .filter((asset) => !currentCandidates.some((current) => current.id === asset.id))
                              .map((asset) => (
                                <button
                                  key={asset.id}
                                  type="button"
                                  onClick={() => handleSelectAsset(asset.id)}
                                  className={cn(
                                    "relative aspect-square w-20 shrink-0 overflow-hidden rounded-lg border transition-colors sm:w-24",
                                    selectedAssetId === asset.id ? "border-primary" : "border-white/10 hover:border-white/28",
                                    selectedProject.outputMode === "transparent-png" && "alpha-grid",
                                  )}
                                >
                                  <Image src={`/api/assets/${asset.id}`} alt="이전 후보" fill unoptimized sizes="96px" className="object-contain" />
                                </button>
                              ))}
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </motion.section>
            )}
          </AnimatePresence>
        </main>

        <aside
          aria-label="생성 방향과 세부 설정"
          className="border-l border-white/8 bg-[#141614] lg:sticky lg:top-16 lg:h-[calc(100svh-4rem)]"
        >
          {selectedProject ? (
            <ScrollArea className="h-full">
              <div
                className={cn(
                  "px-5 pt-6 lg:pb-7",
                  currentCandidates.length > 0 ? "pb-[22rem]" : "pb-28",
                )}
              >
                <div className="flex items-center justify-between">
                  <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">Direction</p>
                  <span className="font-mono text-[10px] text-white/30">{String(stage).padStart(2, "0")} / 04</span>
                </div>
                <div className="mt-4 grid grid-cols-4 gap-1.5">
                  {stepLabels.map((label, index) => {
                    const stepNumber = index + 1;
                    return (
                      <div key={label} className="min-w-0">
                        <div className={cn("h-0.5 rounded-full", stepNumber <= stage ? "bg-primary" : "bg-white/10")} />
                        <p className={cn("mt-2 truncate text-[10px]", stepNumber === stage ? "text-foreground" : "text-muted-foreground")}>{label}</p>
                      </div>
                    );
                  })}
                </div>

                <Separator className="my-6 bg-white/8" />

                <div>
                  <p className="text-xs text-muted-foreground">스타일 · 레퍼런스 설명</p>
                  <p className="mt-2 whitespace-pre-line text-sm leading-6 text-foreground/88">{selectedProject.concept}</p>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    <Badge variant="outline" className="border-white/10 font-normal text-muted-foreground">{selectedProject.assetType}</Badge>
                    <Badge variant="outline" className="border-white/10 font-normal text-muted-foreground">
                      {selectedProject.outputMode === "jpg" ? "JPG" : "투명 PNG"}
                    </Badge>
                    <Badge variant="outline" className="border-white/10 font-normal text-muted-foreground">{selectedProject.canvasPreset}</Badge>
                  </div>
                </div>

                {toneAsset ? (
                  <>
                    <Separator className="my-6 bg-white/8" />
                    <div>
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-muted-foreground">현재 톤 기준</p>
                        <span className="font-mono text-[10px] text-primary">v{currentTone?.version}</span>
                      </div>
                      <div className={cn("relative mt-3 aspect-[3/2] overflow-hidden rounded-xl border border-primary/24", selectedProject.outputMode === "transparent-png" && "alpha-grid")}>
                        <Image src={`/api/assets/${toneAsset.id}`} alt="현재 톤 기준 이미지" fill unoptimized sizes="296px" className="object-contain" />
                      </div>
                    </div>
                  </>
                ) : null}

                {currentCandidates.length > 0 ? (
                  <>
                    <Separator className="my-6 hidden bg-white/8 lg:block" />
                    <DirectionControls
                      className="hidden lg:block"
                      idSuffix="desktop"
                      hasTone={Boolean(currentTone)}
                      actionMode={actionMode}
                      instruction={instruction}
                      onActionModeChange={setActionMode}
                      onInstructionChange={setInstruction}
                    />
                  </>
                ) : null}

                {error ? (
                  <div className="mt-5 flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-xs leading-5 text-destructive">
                    <X className="mt-0.5 size-3.5 shrink-0" />
                    <p>{error}</p>
                  </div>
                ) : null}

                {!ready ? (
                  <div className="mt-5 rounded-xl border border-amber-400/15 bg-amber-400/[0.055] px-3.5 py-3">
                    <p className="text-xs font-medium text-amber-200">Codex 연결 확인이 필요합니다</p>
                    <p className="mt-1.5 text-[11px] leading-5 text-amber-100/60">
                      {codex.message ?? "Codex 앱에서 ChatGPT 계정으로 로그인한 뒤 다시 확인해 주세요."}
                    </p>
                    <Button variant="ghost" size="sm" className="mt-2 -ml-2 text-amber-200" onClick={() => bootstrap()}>
                      <RefreshCw /> 다시 확인
                    </Button>
                  </div>
                ) : null}

                <div className="modu-mobile-sticky-action -mx-5 mt-6 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 lg:mx-0 lg:px-0 lg:pb-0">
                  {currentCandidates.length > 0 ? (
                    <DirectionControls
                      className="mb-4 lg:hidden"
                      idSuffix="mobile"
                      hasTone={Boolean(currentTone)}
                      actionMode={actionMode}
                      instruction={instruction}
                      onActionModeChange={setActionMode}
                      onInstructionChange={setInstruction}
                    />
                  ) : null}
                  {!hasGenerationAttempt ? (
                    <Button className="h-11 w-full" disabled={!ready || jobRunning} onClick={() => startGeneration("initial")}>
                      {jobRunning ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
                      후보 2개 만들기
                    </Button>
                  ) : currentCandidates.length === 0 ? (
                    <div className="rounded-lg bg-white/[0.035] px-3 py-3 text-center text-xs leading-5 text-muted-foreground">
                      {jobRunning
                        ? "후보 두 개를 만들고 있습니다. 이 화면을 닫아도 자동으로 다시 생성하지 않습니다."
                        : "완성되지 않은 후보의 ‘이 후보만 다시 만들기’를 눌러주세요."}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Button
                        className="h-11 w-full"
                        disabled={!ready || !selectedAssetId || jobRunning}
                        onClick={() => startGeneration(actionMode === "derivative" && currentTone ? "derivative" : "refine")}
                      >
                        {jobRunning ? (
                          <LoaderCircle className="animate-spin" />
                        ) : actionMode === "derivative" && currentTone ? (
                          <Layers3 />
                        ) : (
                          <WandSparkles />
                        )}
                        {actionMode === "derivative" && currentTone ? "같은 톤 후보 2개" : "새 후보 2개 보기"}
                      </Button>
                      <div className="grid grid-cols-[1fr_auto] gap-2">
                        <Button
                          variant="outline"
                          className="h-10"
                          disabled={!selectedAssetId || jobRunning}
                          onClick={() => setFinalizeOpen(true)}
                        >
                          <Check />
                          {currentTone ? "새 톤 기준으로 확정" : "이 이미지를 톤 기준으로 확정"}
                        </Button>
                        {selectedAsset ? (
                          <Button variant="outline" size="icon-lg" asChild aria-label="선택 이미지 저장">
                            <a href={`/api/assets/${selectedAsset.id}/download`}>
                              <Download />
                            </a>
                          </Button>
                        ) : (
                          <Button variant="outline" size="icon-lg" disabled aria-label="선택 이미지 저장">
                            <Download />
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </ScrollArea>
          ) : (
            <div className="hidden h-full flex-col items-center justify-center px-8 text-center lg:flex">
              <FolderOpen className="size-6 text-white/20" />
              <p className="mt-3 text-sm text-muted-foreground">프로젝트를 선택하면 설정이 표시됩니다</p>
            </div>
          )}
        </aside>
      </div>

      <ProjectCreateDialog
        open={createOpen}
        busy={creating}
        csrfToken={csrfToken}
        onOpenChange={setCreateOpen}
        onSubmit={handleCreateProject}
      />

      <AlertDialog open={finalizeOpen} onOpenChange={setFinalizeOpen}>
        <AlertDialogContent className="border-white/10 bg-[#171917]">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {currentTone ? `Tone v${currentTone.version + 1}로 확정할까요?` : "이 이미지를 톤 기준으로 확정할까요?"}
            </AlertDialogTitle>
            <AlertDialogDescription className="leading-6">
              {currentTone
                ? `기존 Tone v${currentTone.version}과 그 톤으로 만든 이미지는 그대로 보존됩니다.`
                : "확정 후에는 이 이미지를 기준으로 같은 톤의 다른 에셋을 만들 수 있습니다."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={finalizeTone}>톤 기준 확정</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
