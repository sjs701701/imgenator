"use client";

import Image from "next/image";
import { Check, Download, ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { motion } from "motion/react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type CandidateAssetView = {
  id: string;
  role?: string;
  prompt?: string | null;
  mimeType?: string | null;
  createdAt?: string;
  generationId?: string | null;
  parentAssetId?: string | null;
  toneVersionId?: string | null;
  status?: string;
};

type CandidateTileProps = {
  asset: CandidateAssetView;
  index: number;
  selected: boolean;
  transparent?: boolean;
  aspect?: "square" | "landscape" | "portrait";
  onSelect: (asset: CandidateAssetView) => void;
};

const aspectClasses = {
  square: "aspect-square",
  landscape: "aspect-[3/2]",
  portrait: "aspect-[2/3] max-h-[70vh]",
};

export function CandidateTile({
  asset,
  index,
  selected,
  transparent = false,
  aspect = "square",
  onSelect,
}: CandidateTileProps) {
  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 18, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: index * 0.08, duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
      className="group relative min-w-0"
    >
      <button
        type="button"
        onClick={() => onSelect(asset)}
        className={cn(
          "relative block w-full overflow-hidden rounded-[18px] border bg-[#101210] text-left transition-[border-color,transform] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          aspectClasses[aspect],
          transparent && "alpha-grid",
          selected
            ? "border-primary shadow-[0_0_0_1px_color-mix(in_oklch,var(--primary)_42%,transparent)]"
            : "border-white/10 hover:border-white/24",
        )}
        aria-pressed={selected}
        aria-label={`후보 ${index + 1}${selected ? ", 선택됨" : ""}`}
      >
        <Image
          src={`/api/assets/${asset.id}`}
          alt={`생성 후보 ${index + 1}`}
          fill
          unoptimized
          sizes="(max-width: 1024px) 100vw, 42vw"
          className="object-contain transition-transform duration-500 group-hover:scale-[1.015]"
        />
        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between bg-gradient-to-t from-black/78 via-black/18 to-transparent px-4 pb-4 pt-14 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-white/68">
            Candidate {String(index + 1).padStart(2, "0")}
          </span>
        </div>
        {selected ? (
          <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">
            <Check className="size-3.5" /> 선택됨
          </span>
        ) : null}
      </button>

      <div className="mt-3 flex items-center justify-between px-0.5">
        <button
          type="button"
          onClick={() => onSelect(asset)}
          className={cn(
            "text-sm transition-colors",
            selected ? "text-primary" : "text-muted-foreground hover:text-foreground",
          )}
        >
          후보 {index + 1} {selected ? "· 선택됨" : "· 이 방향 선택"}
        </button>
        <Button variant="ghost" size="icon-sm" asChild aria-label="이미지 내려받기">
          <a href={`/api/assets/${asset.id}/download`}>
            <Download />
          </a>
        </Button>
      </div>
    </motion.article>
  );
}

export function CandidateErrorTile({
  index,
  aspect = "square",
  error,
  retrying = false,
  onRetry,
  onReprocess,
  fallbackJpgHref,
}: {
  index: number;
  aspect?: "square" | "landscape" | "portrait";
  error?: string | null;
  retrying?: boolean;
  onRetry?: () => void;
  onReprocess?: () => void;
  fallbackJpgHref?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-[18px] border border-dashed border-white/12 bg-black/18 px-6 text-center",
        aspectClasses[aspect],
      )}
    >
      <span className="grid size-11 place-items-center rounded-full bg-white/[0.04] text-muted-foreground">
        <ImageOff className="size-5" />
      </span>
      <p className="mt-4 text-sm">후보 {index + 1}을 완성하지 못했습니다</p>
      <p className="mt-1 max-w-56 text-xs leading-5 text-muted-foreground">
        완성된 이미지는 그대로 두고 이 후보만 다시 만들 수 있습니다.
      </p>
      {error ? (
        <p className="mt-2 line-clamp-2 max-w-64 text-[11px] leading-4 text-destructive/80">
          {error}
        </p>
      ) : null}
      {onRetry || onReprocess || fallbackJpgHref ? (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {onReprocess ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retrying}
              onClick={onReprocess}
            >
              {retrying ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
              투명 처리 다시 시도
            </Button>
          ) : null}
          {onRetry ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retrying}
              onClick={onRetry}
            >
              {retrying ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
              {onReprocess ? "새 이미지 다시 만들기" : "이 후보만 다시 만들기"}
            </Button>
          ) : null}
          {fallbackJpgHref ? (
            <Button variant="ghost" size="sm" asChild>
              <a href={fallbackJpgHref}>
                <Download /> 원본을 JPG로 저장
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
