import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildReferenceAnalysisPrompt,
  normalizeReferenceAnalysis,
  REFERENCE_ANALYSIS_OUTPUT_SCHEMA,
} from "./reference-analysis-prompt";

describe("reference analysis prompt", () => {
  it("separates reusable style from the subject description and excludes mood", () => {
    const prompt = buildReferenceAnalysisPrompt();

    expect(prompt).toContain("style과 description 두 항목으로 명확히 분리");
    expect(prompt).toContain("색상 팔레트와 대비");
    expect(prompt).toContain("재질과 표면 질감");
    expect(prompt).toContain("형태 언어");
    expect(prompt).toContain("렌더링과 표현 방식");
    expect(prompt).toContain("구도와 여백");
    expect(prompt).toContain("중심 오브젝트가 무엇인지");
    expect(prompt).toContain("개수와 상대적 위치");
    expect(prompt).toContain("결합되거나 겹치는 방식");
    expect(prompt).toContain("방향과 시점");
    expect(prompt).toContain("동작이나 자세");
    expect(prompt).toContain("description에는 색과 팔레트");
    expect(prompt).toContain("전체 화면의 구도와 여백");
    expect(prompt).toContain("오브젝트 내부 요소의 상대적 위치만");
    expect(prompt).toContain("분위기와 감정");
    expect(prompt).toContain("신원");
    expect(prompt).toContain("브랜드");
    expect(prompt).toContain("style과 description만 가진 JSON 객체");
  });

  it("exports a strict schema for two bounded fields", () => {
    expect(REFERENCE_ANALYSIS_OUTPUT_SCHEMA).toEqual({
      type: "object",
      properties: {
        style: { type: "string", minLength: 1, maxLength: 1_200 },
        description: { type: "string", minLength: 1, maxLength: 1_200 },
      },
      required: ["style", "description"],
      additionalProperties: false,
    });
  });

  it("parses and trims a strict style and description response", () => {
    expect(
      normalizeReferenceAnalysis(
        '{"style":"  청회색과 무광의 둥근 형태 언어  ","description":"  오른쪽을 향한 새 한 마리가 두 날개를 펼치고 있다.  "}',
      ),
    ).toEqual({
      style: "청회색과 무광의 둥근 형태 언어",
      description: "오른쪽을 향한 새 한 마리가 두 날개를 펼치고 있다.",
    });
  });

  it("normalizes a fenced JSON response", () => {
    expect(
      normalizeReferenceAnalysis(
        '```json\r\n{"style":"굵고 둥근 외곽선","description":"원 두 개가 세로로 겹쳐 연결되어 있다."}\r\n```',
      ),
    ).toEqual({
      style: "굵고 둥근 외곽선",
      description: "원 두 개가 세로로 겹쳐 연결되어 있다.",
    });
  });

  it("rejects the former style and mood response and a single-string response", () => {
    expect(() =>
      normalizeReferenceAnalysis(
        '{"style":"둥근 형태","mood":"부드럽고 친근함"}',
      ),
    ).toThrow("style과 description만 있어야 합니다");
    expect(() =>
      normalizeReferenceAnalysis("오른쪽을 향한 새 한 마리"),
    ).toThrow("올바른 JSON 형식이 아닙니다");
    expect(() =>
      normalizeReferenceAnalysis('{"prompt":"오른쪽을 향한 새 한 마리"}'),
    ).toThrow("style과 description만 있어야 합니다");
  });

  it("rejects missing, empty, non-string, oversized, and extra fields", () => {
    expect(() =>
      normalizeReferenceAnalysis('{"style":"굵은 외곽선"}'),
    ).toThrow("style과 description만 있어야 합니다");
    expect(() =>
      normalizeReferenceAnalysis('{"style":"굵은 외곽선","description":"   "}'),
    ).toThrow("description 문장이 비어 있습니다");
    expect(() =>
      normalizeReferenceAnalysis('{"style":42,"description":"별 한 개"}'),
    ).toThrow("style 문장이 없습니다");
    expect(() =>
      normalizeReferenceAnalysis(
        JSON.stringify({ style: "가".repeat(1_201), description: "별 한 개" }),
      ),
    ).toThrow("style 문장이 허용 길이를 초과했습니다");
    expect(() =>
      normalizeReferenceAnalysis(
        '{"style":"굵은 선","description":"별 한 개","mood":"차분함"}',
      ),
    ).toThrow("style과 description만 있어야 합니다");
  });
});
