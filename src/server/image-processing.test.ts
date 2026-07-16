import { mkdtemp, readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";

import {
  convertToJpeg,
  inspectImageFile,
  removeChromaKey,
} from "./image-processing";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "tone-studio-processing-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("image processing", () => {
  it("converts a source image to an opaque JPEG", async () => {
    const directory = await temporaryDirectory();
    const sourcePath = path.join(directory, "source.png");
    const outputPath = path.join(directory, "result.jpg");
    await sharp({
      create: { width: 24, height: 24, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.4 } },
    })
      .png()
      .toFile(sourcePath);

    const result = await convertToJpeg({ inputPath: sourcePath, outputPath });

    expect(result.format).toBe("jpeg");
    expect(result.hasAlpha).toBe(false);
    expect((await readFile(outputPath)).byteLength).toBeGreaterThan(0);
  });

  it("runs the installed chroma helper and validates real RGBA transparency", async () => {
    const directory = await temporaryDirectory();
    const sourcePath = path.join(directory, "green-source.png");
    const outputPath = path.join(directory, "transparent.png");
    const redSquare = await sharp({
      create: { width: 12, height: 12, channels: 3, background: "#FF0000" },
    })
      .png()
      .toBuffer();
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#00FF00" },
    })
      .composite([{ input: redSquare, left: 10, top: 10 }])
      .png()
      .toFile(sourcePath);

    const helperPath = path.join(
      homedir(),
      ".codex",
      "skills",
      ".system",
      "imagegen",
      "scripts",
      "remove_chroma_key.py",
    );
    const pythonExecutable = path.join(
      homedir(),
      ".cache",
      "codex-runtimes",
      "codex-primary-runtime",
      "dependencies",
      "python",
      process.platform === "win32" ? "python.exe" : "bin/python",
    );
    const result = await removeChromaKey({
      inputPath: sourcePath,
      outputPath,
      helperPath,
      pythonExecutable,
    });

    expect(result.format).toBe("png");
    expect(result.hasAlpha).toBe(true);
    expect(result.transparentPixels + result.partiallyTransparentPixels).toBeGreaterThan(0);
    expect(result.opaquePixels + result.partiallyTransparentPixels).toBeGreaterThan(0);
    expect((await inspectImageFile(outputPath)).hasAlpha).toBe(true);
  });

  it("samples a generated near-green border instead of requiring exact #00FF00", async () => {
    const directory = await temporaryDirectory();
    const sourcePath = path.join(directory, "generated-green-source.png");
    const outputPath = path.join(directory, "generated-green-transparent.png");
    const redSquare = await sharp({
      create: { width: 12, height: 12, channels: 3, background: "#FF0000" },
    })
      .png()
      .toBuffer();
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#10E516" },
    })
      .composite([{ input: redSquare, left: 10, top: 10 }])
      .png()
      .toFile(sourcePath);

    const result = await removeChromaKey({ inputPath: sourcePath, outputPath });
    const { data, info } = await sharp(outputPath)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const cornerAlpha = data[3];

    expect(info.channels).toBe(4);
    expect(cornerAlpha).toBe(0);
    expect(result.transparentPixels).toBeGreaterThan(700);
    expect(result.opaquePixels + result.partiallyTransparentPixels).toBeGreaterThan(100);
  });

  it("does not substitute an API workflow when the installed helper is missing", async () => {
    const directory = await temporaryDirectory();
    const outputPath = path.join(directory, "transparent.png");
    await expect(
      removeChromaKey({
        inputPath: path.join(directory, "source.png"),
        outputPath,
        helperPath: path.join(directory, "missing-helper.py"),
      }),
    ).rejects.toThrow("No API fallback is available");
  });
});
