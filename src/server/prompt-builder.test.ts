import { describe, expect, it } from "vitest";

import {
  buildDerivativePrompts,
  buildInitialPrompts,
  buildRefinementPrompts,
} from "./prompt-builder";

describe("prompt builder", () => {
  it("builds two independent initial calls with complete tone invariants", () => {
    const prompts = buildInitialPrompts({
      concept: "Warm clay icons with soft top-left lighting",
      outputMode: "jpg",
      canvasPreset: "square",
      accumulatedInstructions: [],
      referenceImagePath: "C:/references/icon.png",
    });

    expect(prompts).toHaveLength(2);
    expect(prompts.map((item) => item.candidateNumber)).toEqual([1, 2]);
    for (const candidate of prompts) {
      expect(candidate.prompt).toContain("Generate exactly one image");
      expect(candidate.prompt).toContain("Warm clay icons with soft top-left lighting");
      expect(candidate.prompt).toContain("Do not use the OpenAI API");
      expect(candidate.referenceImagePaths).toEqual(["C:/references/icon.png"]);
    }
    expect(prompts[0].prompt).not.toBe(prompts[1].prompt);
  });

  it("repeats accumulated refinements and chroma-key rules in both refinement calls", () => {
    const prompts = buildRefinementPrompts({
      concept: "Rounded product icon",
      outputMode: "transparent-png",
      canvasPreset: "portrait",
      accumulatedInstructions: ["Use a cooler blue palette"],
      referenceImagePath: "C:/references/original.png",
      selectedAssetPath: "C:/candidates/selected.png",
      refinementInstruction: "Keep the form but reduce highlights",
    });

    for (const candidate of prompts) {
      expect(candidate.prompt).toContain("Use a cooler blue palette");
      expect(candidate.prompt).toContain("Keep the form but reduce highlights");
      expect(candidate.prompt).toContain("#00FF00 chroma-key background");
      expect(candidate.prompt).toContain("Do not attempt API transparency");
      expect(candidate.referenceImagePaths).toEqual([
        "C:/candidates/selected.png",
        "C:/references/original.png",
      ]);
    }
  });

  it("treats the immutable tone image as authoritative for derivative assets", () => {
    const prompts = buildDerivativePrompts({
      concept: "Minimal paper-cut office icons",
      outputMode: "transparent-png",
      canvasPreset: "square",
      accumulatedInstructions: ["Use navy shadows"],
      toneReferenceImagePath: "C:/tones/tone-v1.png",
      toneLabel: "Tone v1",
      subject: "a calendar icon",
    });

    for (const candidate of prompts) {
      expect(candidate.prompt).toContain("a calendar icon");
      expect(candidate.prompt).toContain("authoritative tone reference");
      expect(candidate.prompt).toContain("Use navy shadows");
      expect(candidate.referenceImagePaths).toEqual(["C:/tones/tone-v1.png"]);
    }
  });
});
