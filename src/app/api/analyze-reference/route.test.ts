import { access } from "node:fs/promises";

import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const analyzeImage = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/server/codex/bridge", () => ({
  getCodexBridge: () => ({ analyzeImage }),
}));

import { getSessionCookie, getSessionToken } from "@/server/security";
import { CodexBridgeError } from "@/server/codex/errors";
import { REFERENCE_ANALYSIS_OUTPUT_SCHEMA } from "@/server/reference-analysis-prompt";
import { POST } from "./route";

let validPng: Buffer;

beforeAll(async () => {
  validPng = await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 4,
      background: { r: 30, g: 40, b: 50, alpha: 1 },
    },
  }).png().toBuffer();
});

function analysisRequest(file: File): Request {
  const formData = new FormData();
  formData.set("reference", file);
  const token = getSessionToken();
  return new Request("http://127.0.0.1:4310/api/analyze-reference", {
    method: "POST",
    headers: {
      host: "127.0.0.1:4310",
      origin: "http://127.0.0.1:4310",
      cookie: getSessionCookie(token).split(";")[0],
      "x-tone-csrf": token,
    },
    body: formData,
  });
}

function validPngBlobPart(): ArrayBuffer {
  const bytes = new Uint8Array(validPng.byteLength);
  bytes.set(validPng);
  return bytes.buffer;
}

describe("POST /api/analyze-reference", () => {
  beforeEach(() => {
    analyzeImage.mockReset();
  });

  it("returns separate editable style and subject description fields and removes the temporary image", async () => {
    let imagePath = "";
    analyzeImage.mockImplementation(async (input: { localImagePath: string }) => {
      imagePath = input.localImagePath;
      await expect(access(imagePath)).resolves.toBeUndefined();
      return JSON.stringify({
        style: "청회색과 무광 표면, 굵고 둥근 외곽선을 사용하세요.",
        description: "오른쪽을 향한 새 한 마리가 두 날개를 펼치고 있습니다.",
      });
    });

    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "reference.png", { type: "image/png" })),
    );
    const payload = await response.json();

    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload).toEqual({
      style: "청회색과 무광 표면, 굵고 둥근 외곽선을 사용하세요.",
      description: "오른쪽을 향한 새 한 마리가 두 날개를 펼치고 있습니다.",
    });
    expect(analyzeImage).toHaveBeenCalledOnce();
    expect(analyzeImage).toHaveBeenCalledWith(
      expect.objectContaining({
        outputSchema: REFERENCE_ANALYSIS_OUTPUT_SCHEMA,
      }),
    );
    await expect(access(imagePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a legacy single-string response without returning partial data", async () => {
    analyzeImage.mockResolvedValue(
      "차가운 청회색 팔레트의 미니멀한 분위기로 생성하세요.",
    );

    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "reference.png", { type: "image/png" })),
    );
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload).toEqual({
      error: "레퍼런스 이미지 분석 중 문제가 발생했습니다. 다시 시도해 주세요.",
    });
    expect(payload).not.toHaveProperty("prompt");
    expect(payload).not.toHaveProperty("description");
    expect(analyzeImage).toHaveBeenCalledOnce();
  });

  it("rejects the former style and mood response without fallback", async () => {
    analyzeImage.mockResolvedValue(
      JSON.stringify({ style: "둥근 형태", mood: "차분하고 부드러움" }),
    );

    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "reference.png", { type: "image/png" })),
    );
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload).toEqual({
      error: "레퍼런스 이미지 분석 중 문제가 발생했습니다. 다시 시도해 주세요.",
    });
    expect(payload).not.toHaveProperty("description");
    expect(analyzeImage).toHaveBeenCalledOnce();
  });

  it("rejects a declared MIME type that does not match the decoded image", async () => {
    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "disguised.jpg", { type: "image/jpeg" })),
    );
    const payload = await response.json();

    expect(response.status).toBe(415);
    expect(payload.error).toContain("형식이 일치하지 않습니다");
    expect(analyzeImage).not.toHaveBeenCalled();
  });

  it("does not retry and removes the temporary image when analysis fails", async () => {
    let imagePath = "";
    analyzeImage.mockImplementation(async (input: { localImagePath: string }) => {
      imagePath = input.localImagePath;
      throw new Error("분석 연결이 중단되었습니다.");
    });

    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "reference.png", { type: "image/png" })),
    );
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload.error).toBe("레퍼런스 이미지 분석 중 문제가 발생했습니다. 다시 시도해 주세요.");
    expect(analyzeImage).toHaveBeenCalledOnce();
    await expect(access(imagePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns a retryable Korean message when Codex is unavailable", async () => {
    analyzeImage.mockRejectedValue(
      new CodexBridgeError("APP_SERVER_UNAVAILABLE", "internal connection detail"),
    );

    const response = await POST(
      analysisRequest(new File([validPngBlobPart()], "reference.png", { type: "image/png" })),
    );
    const payload = await response.json();

    expect(response.status).toBe(503);
    expect(payload.error).toBe(
      "ChatGPT 이미지 분석을 사용할 수 없습니다. 로그인 상태를 확인한 뒤 다시 시도해 주세요.",
    );
    expect(JSON.stringify(payload)).not.toContain("internal connection detail");
    expect(analyzeImage).toHaveBeenCalledOnce();
  });
});
