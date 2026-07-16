import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, link, mkdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import sharp from "sharp";

import { CHROMA_KEY_COLOR } from "@/lib/domain";

export { CHROMA_KEY_COLOR } from "@/lib/domain";

export interface ImageInspection {
  format: "jpeg" | "png";
  mimeType: "image/jpeg" | "image/png";
  byteLength: number;
  width: number;
  height: number;
  hasAlpha: boolean;
}

export interface JpegConversionOptions {
  inputPath: string;
  outputPath: string;
  quality?: number;
  background?: string;
}

export interface ChromaRemovalOptions {
  inputPath: string;
  outputPath: string;
  keyColor?: string;
  autoKey?: "none" | "corners" | "border";
  helperPath?: string;
  pythonExecutable?: string;
}

export interface TransparentImageInspection extends ImageInspection {
  transparentPixels: number;
  partiallyTransparentPixels: number;
  opaquePixels: number;
}

export class ImageProcessingError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ImageProcessingError";
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

async function assertDoesNotExist(filePath: string): Promise<void> {
  try {
    await access(filePath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  throw new ImageProcessingError(`Refusing to overwrite an existing image: ${filePath}`);
}

function temporaryImagePath(outputPath: string): string {
  const extension = path.extname(outputPath);
  const baseName = path.basename(outputPath, extension);
  return path.join(path.dirname(outputPath), `.${baseName}.${randomUUID()}.tmp${extension}`);
}

function assertHexColor(value: string): void {
  if (!/^#[0-9A-Fa-f]{6}$/.test(value)) {
    throw new ImageProcessingError("The chroma key and JPEG background must be a six-digit hex color.");
  }
}

function normalizeFormat(format: string | undefined): "jpeg" | "png" {
  if (format === "jpeg" || format === "png") return format;
  throw new ImageProcessingError(`Unsupported image format: ${format ?? "unknown"}`);
}

export async function inspectImageFile(filePath: string): Promise<ImageInspection> {
  const [metadata, fileStats] = await Promise.all([sharp(filePath).metadata(), stat(filePath)]);
  const format = normalizeFormat(metadata.format);
  if (metadata.width === undefined || metadata.height === undefined) {
    throw new ImageProcessingError(`Image dimensions could not be read: ${filePath}`);
  }

  return {
    format,
    mimeType: format === "jpeg" ? "image/jpeg" : "image/png",
    byteLength: fileStats.size,
    width: metadata.width,
    height: metadata.height,
    hasAlpha: metadata.hasAlpha,
  };
}

export async function inspectImageBuffer(buffer: Buffer): Promise<Omit<ImageInspection, "byteLength">> {
  const metadata = await sharp(buffer).metadata();
  const format = normalizeFormat(metadata.format);
  if (metadata.width === undefined || metadata.height === undefined) {
    throw new ImageProcessingError("Image dimensions could not be read from the supplied buffer.");
  }

  return {
    format,
    mimeType: format === "jpeg" ? "image/jpeg" : "image/png",
    width: metadata.width,
    height: metadata.height,
    hasAlpha: metadata.hasAlpha,
  };
}

export async function convertToJpeg(options: JpegConversionOptions): Promise<ImageInspection> {
  const quality = options.quality ?? 92;
  const background = options.background ?? "#FFFFFF";
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
    throw new ImageProcessingError("JPEG quality must be an integer between 1 and 100.");
  }
  assertHexColor(background);

  const outputExtension = path.extname(options.outputPath).toLowerCase();
  if (outputExtension !== ".jpg" && outputExtension !== ".jpeg") {
    throw new ImageProcessingError("JPEG output paths must end in .jpg or .jpeg.");
  }

  await assertDoesNotExist(options.outputPath);
  await mkdir(path.dirname(options.outputPath), { recursive: true });
  const temporaryPath = temporaryImagePath(options.outputPath);

  try {
    await sharp(options.inputPath)
      .flatten({ background })
      .jpeg({ quality, chromaSubsampling: "4:4:4" })
      .toFile(temporaryPath);

    const inspection = await inspectImageFile(temporaryPath);
    if (inspection.format !== "jpeg" || inspection.hasAlpha) {
      throw new ImageProcessingError("JPEG conversion did not produce a valid opaque JPEG image.");
    }

    await link(temporaryPath, options.outputPath);
    return { ...inspection, byteLength: (await stat(options.outputPath)).size };
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function firstAccessiblePath(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
  return null;
}

export async function resolveChromaHelperPath(explicitPath?: string): Promise<string> {
  const codexHome = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(homedir(), ".codex");
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [path.join(codexHome, "skills", ".system", "imagegen", "scripts", "remove_chroma_key.py")];
  const resolved = await firstAccessiblePath(candidates);
  if (resolved === null) {
    throw new ImageProcessingError(
      "The installed Codex remove_chroma_key.py helper could not be found. No API fallback is available.",
    );
  }
  return resolved;
}

async function resolvePythonExecutable(explicitPath?: string): Promise<string> {
  if (explicitPath) return explicitPath;
  if (process.env.TONE_STUDIO_PYTHON) return process.env.TONE_STUDIO_PYTHON;

  const bundledPython = path.join(
    homedir(),
    ".cache",
    "codex-runtimes",
    "codex-primary-runtime",
    "dependencies",
    "python",
    process.platform === "win32" ? "python.exe" : "bin/python",
  );
  return (await firstAccessiblePath([bundledPython])) ?? "python";
}

function environmentWithoutApiCredentials(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  const blocked = new Set([
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "OPENAI_BASE_URL",
    "OPENAI_ORG_ID",
    "OPENAI_PROJECT_ID",
  ]);
  for (const key of Object.keys(environment)) {
    if (blocked.has(key.toUpperCase())) delete environment[key];
  }
  return environment;
}

async function executeHelper(executable: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(
      executable,
      [...args],
      {
        env: environmentWithoutApiCredentials(),
        windowsHide: true,
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      },
      (error, _stdout, stderr) => {
        if (error) {
          const detail = stderr.trim();
          reject(
            new ImageProcessingError(
              detail.length > 0
                ? `Transparent PNG processing failed: ${detail}`
                : "Transparent PNG processing failed while running the installed helper.",
              { cause: error },
            ),
          );
          return;
        }
        resolve();
      },
    );
  });
}

export async function inspectTransparentPng(filePath: string): Promise<TransparentImageInspection> {
  const inspection = await inspectImageFile(filePath);
  if (inspection.format !== "png" || !inspection.hasAlpha) {
    throw new ImageProcessingError("Transparent output must be a PNG with an alpha channel.");
  }

  const { data, info } = await sharp(filePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) {
    throw new ImageProcessingError("Transparent output was not decoded as RGBA.");
  }

  let transparentPixels = 0;
  let partiallyTransparentPixels = 0;
  let opaquePixels = 0;
  for (let index = 3; index < data.length; index += 4) {
    const alpha = data[index];
    if (alpha === 0) transparentPixels += 1;
    else if (alpha === 255) opaquePixels += 1;
    else partiallyTransparentPixels += 1;
  }

  if (transparentPixels + partiallyTransparentPixels === 0) {
    throw new ImageProcessingError("Chroma-key removal produced no transparent pixels.");
  }
  if (opaquePixels + partiallyTransparentPixels === 0) {
    throw new ImageProcessingError("Chroma-key removal produced a fully transparent image.");
  }

  return { ...inspection, transparentPixels, partiallyTransparentPixels, opaquePixels };
}

export async function removeChromaKey(
  options: ChromaRemovalOptions,
): Promise<TransparentImageInspection> {
  const outputExtension = path.extname(options.outputPath).toLowerCase();
  if (outputExtension !== ".png") {
    throw new ImageProcessingError("Transparent output paths must end in .png.");
  }

  const keyColor = options.keyColor ?? CHROMA_KEY_COLOR;
  const autoKey = options.autoKey ?? "border";
  assertHexColor(keyColor);
  await assertDoesNotExist(options.outputPath);
  await mkdir(path.dirname(options.outputPath), { recursive: true });

  const [helperPath, pythonExecutable] = await Promise.all([
    resolveChromaHelperPath(options.helperPath),
    resolvePythonExecutable(options.pythonExecutable),
  ]);
  const temporaryPath = temporaryImagePath(options.outputPath);

  try {
    await executeHelper(pythonExecutable, [
      helperPath,
      "--input",
      options.inputPath,
      "--out",
      temporaryPath,
      "--key-color",
      keyColor,
      "--auto-key",
      autoKey,
      "--soft-matte",
      "--transparent-threshold",
      "12",
      "--opaque-threshold",
      "96",
      "--edge-contract",
      "1",
      "--edge-feather",
      "0.5",
      "--despill",
      "--force",
    ]);

    const inspection = await inspectTransparentPng(temporaryPath);
    await link(temporaryPath, options.outputPath);
    return { ...inspection, byteLength: (await stat(options.outputPath)).size };
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
