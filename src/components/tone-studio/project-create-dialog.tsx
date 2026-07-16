"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  ImagePlus,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  Upload,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { AnalyzeReferencePayload, ApiErrorPayload } from "@/lib/api-contract";
import { REFERENCE_ANALYSIS_FIELD_MAX_LENGTH } from "@/lib/reference-analysis";
import { cn } from "@/lib/utils";

export type CreateProjectInput = {
  name: string;
  concept: string;
  assetType: string;
  outputMode: "jpg" | "transparent-png";
  canvasPreset: "square" | "landscape" | "portrait";
  reference: File;
};

type ProjectCreateDialogProps = {
  open: boolean;
  busy?: boolean;
  csrfToken: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: CreateProjectInput) => Promise<void>;
};

type AnalysisStatus = "idle" | "analyzing" | "completed" | "failed";
type AnalysisField = "style" | "description";

const ALLOWED_REFERENCE_TYPES = new Set(["image/jpeg", "image/png"]);

const outputOptions = [
  {
    value: "jpg" as const,
    title: "배경 포함 JPG",
    description: "사진 · 배너 · 일러스트",
  },
  {
    value: "transparent-png" as const,
    title: "투명 PNG",
    description: "아이콘 · 단일 오브젝트",
  },
];

const canvasOptions = [
  { value: "square" as const, label: "정사각형", ratio: "1:1" },
  { value: "landscape" as const, label: "가로형", ratio: "3:2" },
  { value: "portrait" as const, label: "세로형", ratio: "2:3" },
];

function referenceKey(file: File) {
  return [file.name, file.type, file.size, file.lastModified].join(":");
}

function composeConcept(style: string, description: string) {
  return `[스타일]\n${style.trim()}\n\n[레퍼런스 설명]\n${description.trim()}`;
}

function completedAnalysisMessage(fields: readonly AnalysisField[]) {
  if (fields.length === 0) return "자동 분석 완료 · 두 항목을 직접 수정할 수 있습니다.";
  if (fields.length === 2) return "직접 작성한 스타일과 설명을 모두 유지했습니다.";
  return fields[0] === "style"
    ? "직접 작성한 스타일은 유지하고 설명만 채웠습니다."
    : "직접 작성한 설명은 유지하고 스타일만 채웠습니다.";
}

function validateAnalysisPayload(
  payload: AnalyzeReferencePayload | ApiErrorPayload,
): AnalyzeReferencePayload {
  if (
    !("style" in payload) ||
    !("description" in payload) ||
    typeof payload.style !== "string" ||
    typeof payload.description !== "string"
  ) {
    throw new Error("이미지에서 스타일과 레퍼런스 설명을 모두 찾지 못했습니다.");
  }

  const style = payload.style.trim();
  const description = payload.description.trim();
  if (!style || !description) {
    throw new Error("이미지에서 스타일과 레퍼런스 설명을 모두 찾지 못했습니다.");
  }
  if (
    style.length > REFERENCE_ANALYSIS_FIELD_MAX_LENGTH ||
    description.length > REFERENCE_ANALYSIS_FIELD_MAX_LENGTH
  ) {
    throw new Error("추출된 스타일 또는 레퍼런스 설명이 너무 깁니다. 다시 분석해 주세요.");
  }

  return { style, description };
}

function ReferencePreview({ file }: { file: File }) {
  const imageRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (imageRef.current) imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    // This browser-local preview is uploaded only by an explicit analysis or
    // project-creation request after the user selects the image.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imageRef}
      alt="선택한 레퍼런스 미리보기"
      className="size-full object-cover"
    />
  );
}

export function ProjectCreateDialog({
  open,
  busy = false,
  csrfToken,
  onOpenChange,
  onSubmit,
}: ProjectCreateDialogProps) {
  const inputId = useId();
  const analysisHintId = useId();
  const [name, setName] = useState("");
  const [style, setStyle] = useState("");
  const [description, setDescription] = useState("");
  const [assetType, setAssetType] = useState("icon");
  const [outputMode, setOutputMode] = useState<CreateProjectInput["outputMode"]>(
    "transparent-png",
  );
  const [canvasPreset, setCanvasPreset] = useState<
    CreateProjectInput["canvasPreset"]
  >("square");
  const [reference, setReference] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysisStatus, setAnalysisStatus] =
    useState<AnalysisStatus>("idle");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [preservedManualFields, setPreservedManualFields] = useState<
    AnalysisField[]
  >([]);
  const activeReferenceKeyRef = useRef<string | null>(null);
  const analysisRequestRef = useRef(0);
  const styleEditVersionRef = useRef(0);
  const descriptionEditVersionRef = useRef(0);
  const activeEditBaselineRef = useRef({ style: 0, description: 0 });
  const analysisAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => analysisAbortRef.current?.abort();
  }, []);

  function reset() {
    analysisRequestRef.current += 1;
    analysisAbortRef.current?.abort();
    analysisAbortRef.current = null;
    activeReferenceKeyRef.current = null;
    setName("");
    setStyle("");
    setDescription("");
    setAssetType("icon");
    setOutputMode("transparent-png");
    setCanvasPreset("square");
    setReference(null);
    setError(null);
    setAnalysisStatus("idle");
    setAnalysisError(null);
    setPreservedManualFields([]);
  }

  async function analyzeReference(file: File, fileKey: string) {
    const requestId = analysisRequestRef.current + 1;
    const editBaseline = activeEditBaselineRef.current;
    analysisRequestRef.current = requestId;
    analysisAbortRef.current?.abort();

    const controller = new AbortController();
    analysisAbortRef.current = controller;
    setAnalysisStatus("analyzing");
    setAnalysisError(null);
    setPreservedManualFields([]);

    try {
      const formData = new FormData();
      formData.set("reference", file);

      const response = await fetch("/api/analyze-reference", {
        method: "POST",
        headers: { "x-tone-csrf": csrfToken },
        body: formData,
        signal: controller.signal,
      });

      const payload = (await response.json()) as
        | AnalyzeReferencePayload
        | ApiErrorPayload;

      if (!response.ok) {
        throw new Error(
          "error" in payload
            ? payload.error
            : "레퍼런스 이미지를 분석하지 못했습니다.",
        );
      }
      const analysis = validateAnalysisPayload(payload);

      if (
        requestId !== analysisRequestRef.current ||
        fileKey !== activeReferenceKeyRef.current
      ) {
        return;
      }

      const styleWasEdited =
        editBaseline.style !== styleEditVersionRef.current;
      const descriptionWasEdited =
        editBaseline.description !== descriptionEditVersionRef.current;
      const preservedFields: AnalysisField[] = [];

      if (styleWasEdited) preservedFields.push("style");
      else setStyle(analysis.style);

      if (descriptionWasEdited) preservedFields.push("description");
      else setDescription(analysis.description);

      setPreservedManualFields(preservedFields);
      setAnalysisStatus("completed");
    } catch (analysisFailure) {
      if (
        controller.signal.aborted ||
        requestId !== analysisRequestRef.current ||
        fileKey !== activeReferenceKeyRef.current
      ) {
        return;
      }

      setAnalysisStatus("failed");
      setAnalysisError(
        analysisFailure instanceof Error
          ? analysisFailure.message
          : "레퍼런스 이미지를 분석하지 못했습니다.",
      );
    } finally {
      if (requestId === analysisRequestRef.current) {
        analysisAbortRef.current = null;
      }
    }
  }

  function acceptFile(file: File | undefined) {
    if (!file) return;
    if (!ALLOWED_REFERENCE_TYPES.has(file.type)) {
      setError("지원하지 않는 파일입니다. JPG 또는 PNG를 선택해 주세요.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError("레퍼런스 이미지는 20MB 이하로 선택해 주세요.");
      return;
    }

    const nextReferenceKey = referenceKey(file);
    setReference(file);
    setError(null);
    if (!name) setName(file.name.replace(/\.[^.]+$/, ""));

    // Re-selecting or dropping the exact same file keeps the user's edits and
    // never spends another analysis request. A failed analysis is retried only
    // through the explicit button below.
    if (nextReferenceKey === activeReferenceKeyRef.current) return;

    activeReferenceKeyRef.current = nextReferenceKey;
    activeEditBaselineRef.current = {
      style: styleEditVersionRef.current,
      description: descriptionEditVersionRef.current,
    };
    setStyle("");
    setDescription("");
    void analyzeReference(file, nextReferenceKey);
  }

  function retryAnalysis() {
    if (!reference || analysisStatus === "analyzing") return;
    void analyzeReference(reference, referenceKey(reference));
  }

  function handleOpenChange(nextOpen: boolean) {
    if (busy) return;
    if (!nextOpen && analysisStatus === "analyzing") {
      analysisRequestRef.current += 1;
      analysisAbortRef.current?.abort();
      analysisAbortRef.current = null;
      setAnalysisStatus("failed");
      setAnalysisError(
        "분석이 중단되었습니다. 필요하면 다시 분석해 주세요.",
      );
    }
    onOpenChange(nextOpen);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (analysisStatus === "analyzing") return;
    if (!reference) {
      setError("레퍼런스 이미지를 먼저 추가해 주세요.");
      return;
    }
    if (!name.trim() || !style.trim() || !description.trim()) {
      setError("프로젝트 이름, 스타일, 레퍼런스 설명을 모두 입력해 주세요.");
      return;
    }

    try {
      setError(null);
      await onSubmit({
        name: name.trim(),
        concept: composeConcept(style, description),
        assetType,
        outputMode,
        canvasPreset,
        reference,
      });
      reset();
      onOpenChange(false);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "프로젝트를 만들지 못했습니다.",
      );
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
    >
      <DialogContent className="tone-project-dialog max-h-[92svh] overflow-y-auto border-white/10 bg-[#171917] p-0 text-foreground sm:max-w-[720px]">
        <DialogHeader className="border-b border-white/8 px-6 py-5 sm:px-8">
          <div className="mb-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            <span className="size-1.5 rounded-full bg-primary" />
            New tone project
          </div>
          <DialogTitle className="text-2xl font-medium tracking-[-0.035em]">
            레퍼런스에서 톤을 시작합니다
          </DialogTitle>
          <DialogDescription className="max-w-lg text-sm leading-6 text-muted-foreground">
            이미지를 선택하면 시각 스타일과 아이콘·오브젝트가 무엇을 나타내고
            어떻게 구성됐는지를 나누어 정리합니다. 생성 전에 각각 직접 다듬을 수
            있습니다.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleSubmit}
          className="space-y-7 px-6 pb-28 pt-6 sm:px-8 sm:pb-6"
        >
          <div className="grid gap-6 sm:grid-cols-[220px_1fr]">
            <div className="space-y-2">
              <Label htmlFor={inputId}>레퍼런스 이미지</Label>
              <label
                htmlFor={inputId}
                className={cn(
                  "group relative flex aspect-square cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed border-white/16 bg-black/20 transition-colors",
                  "hover:border-primary/55 hover:bg-primary/[0.035] focus-within:border-primary/55",
                )}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  acceptFile(event.dataTransfer.files[0]);
                }}
              >
                {reference ? (
                  <ReferencePreview file={reference} />
                ) : (
                  <div className="flex flex-col items-center gap-3 px-5 text-center">
                    <span className="grid size-11 place-items-center rounded-full bg-white/[0.055] text-muted-foreground transition-colors group-hover:text-primary">
                      <ImagePlus className="size-5" />
                    </span>
                    <div>
                      <p className="text-sm text-foreground">이미지를 놓아주세요</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        JPG · PNG · 최대 20MB
                      </p>
                    </div>
                  </div>
                )}
                {reference ? (
                  <span className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 rounded-md bg-black/70 px-2 py-1.5 text-[11px] text-white backdrop-blur-sm">
                    <Upload className="size-3" /> 다른 이미지 선택
                  </span>
                ) : null}
              </label>
              <input
                id={inputId}
                type="file"
                accept="image/jpeg,image/png"
                className="sr-only"
                onChange={(event) => {
                  acceptFile(event.target.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
            </div>

            <div className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="project-name">프로젝트 이름</Label>
                <Input
                  id="project-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="예: 문구 서비스 아이콘"
                  maxLength={80}
                  className="h-10 bg-white/[0.035]"
                />
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-medium">레퍼런스 분석</p>
                  {analysisStatus === "analyzing" ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex items-center gap-1.5 text-xs text-primary"
                    >
                      <LoaderCircle className="size-3.5 animate-spin" />
                      스타일·구성 분석 중
                    </div>
                  ) : null}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="project-style" className="text-xs text-muted-foreground">
                    스타일
                  </Label>
                  <Textarea
                    id="project-style"
                    value={style}
                    onChange={(event) => {
                      styleEditVersionRef.current += 1;
                      setStyle(event.target.value);
                    }}
                    placeholder={
                      reference
                        ? "색상, 재질, 형태, 표현 방식, 구도 같은 시각적 특징"
                        : "이미지를 선택하면 스타일을 자동으로 분석합니다."
                    }
                    maxLength={REFERENCE_ANALYSIS_FIELD_MAX_LENGTH}
                    aria-busy={analysisStatus === "analyzing"}
                    aria-describedby={analysisHintId}
                    className="min-h-24 resize-none bg-white/[0.035] leading-6"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="project-description" className="text-xs text-muted-foreground">
                    레퍼런스 설명
                  </Label>
                  <Textarea
                    id="project-description"
                    value={description}
                    onChange={(event) => {
                      descriptionEditVersionRef.current += 1;
                      setDescription(event.target.value);
                    }}
                    placeholder={
                      reference
                        ? "주요 오브젝트, 구성 요소, 개수, 위치와 방향"
                        : "이미지를 선택하면 대상과 구성을 자동으로 설명합니다."
                    }
                    maxLength={REFERENCE_ANALYSIS_FIELD_MAX_LENGTH}
                    aria-busy={analysisStatus === "analyzing"}
                    aria-describedby={analysisHintId}
                    className="min-h-24 resize-none bg-white/[0.035] leading-6"
                  />
                </div>

                <div
                  id={analysisHintId}
                  aria-live="polite"
                  className="min-h-5 text-xs leading-5"
                >
                  {analysisStatus === "completed" ? (
                    <p className="flex items-center gap-1.5 text-primary/90">
                      <Sparkles className="size-3.5" />
                      {completedAnalysisMessage(preservedManualFields)}
                    </p>
                  ) : null}
                  {analysisStatus === "failed" ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-destructive">
                      <p>{analysisError ?? "이미지를 분석하지 못했습니다."}</p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={retryAnalysis}
                        className="h-7 px-2 text-destructive hover:text-destructive"
                      >
                        <RefreshCw className="size-3" />
                        다시 분석
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="space-y-2">
                <Label>에셋 종류</Label>
                <Select value={assetType} onValueChange={setAssetType}>
                  <SelectTrigger className="h-10 w-full bg-white/[0.035]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="icon">아이콘</SelectItem>
                    <SelectItem value="illustration">일러스트</SelectItem>
                    <SelectItem value="photo">사진</SelectItem>
                    <SelectItem value="background">배경 이미지</SelectItem>
                    <SelectItem value="other">기타 에셋</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <Label>출력 방식</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {outputOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setOutputMode(option.value)}
                  className={cn(
                    "flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors",
                    outputMode === option.value
                      ? "border-primary/70 bg-primary/[0.08]"
                      : "border-white/9 bg-white/[0.025] hover:border-white/18",
                  )}
                >
                  <span>
                    <span className="block text-sm font-medium">{option.title}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "size-3 rounded-full border",
                      outputMode === option.value
                        ? "border-primary bg-primary shadow-[0_0_0_3px_color-mix(in_oklch,var(--primary)_16%,transparent)]"
                        : "border-white/25",
                    )}
                  />
                </button>
              ))}
            </div>
            {outputMode === "transparent-png" ? (
              <p className="text-xs leading-5 text-muted-foreground">
                투명 PNG는 윤곽이 분명한 아이콘과 단일 오브젝트에 최적화되어
                있습니다. 털·유리·연기처럼 복잡한 가장자리는 제한될 수 있습니다.
              </p>
            ) : null}
          </div>

          <div className="space-y-3">
            <Label>화면 비율</Label>
            <div className="grid grid-cols-3 gap-2">
              {canvasOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCanvasPreset(option.value)}
                  className={cn(
                    "rounded-xl border px-3 py-3 text-left transition-colors",
                    canvasPreset === option.value
                      ? "border-primary/70 bg-primary/[0.08]"
                      : "border-white/9 bg-white/[0.025] hover:border-white/18",
                  )}
                >
                  <span className="block text-sm font-medium">{option.label}</span>
                  <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">
                    {option.ratio}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {error ? (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
              <X className="mt-0.5 size-4 shrink-0" />
              <p>{error}</p>
            </div>
          ) : null}

          <div className="modu-mobile-sticky-action tone-project-mobile-sticky-action flex items-center justify-end gap-2 pt-3 sm:border-t sm:border-white/8 sm:pt-5">
            <Button
              type="button"
              variant="ghost"
              size="lg"
              disabled={busy}
              onClick={() => handleOpenChange(false)}
            >
              취소
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={busy || analysisStatus === "analyzing"}
              className="min-w-36"
            >
              {busy || analysisStatus === "analyzing" ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <ImagePlus />
              )}
              {analysisStatus === "analyzing" ? "레퍼런스 분석 중" : "프로젝트 만들기"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
