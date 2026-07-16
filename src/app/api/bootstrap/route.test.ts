import { beforeEach, describe, expect, it, vi } from "vitest";

const getReadiness = vi.fn();
const listProjects = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/server/codex/bridge", () => ({
  getCodexBridge: () => ({ getReadiness }),
}));
vi.mock("@/server/runtime", () => ({
  getProjectStore: () => ({ listProjects }),
  getGenerationManager: () => ({ initialize: vi.fn().mockResolvedValue(undefined) }),
}));

import { GET } from "./route";

describe("GET /api/bootstrap", () => {
  beforeEach(() => {
    getReadiness.mockReset();
    listProjects.mockReset();
    listProjects.mockResolvedValue([]);
  });

  it("sets the CSRF cookie and reports ChatGPT image readiness", async () => {
    getReadiness.mockResolvedValue({
      accountType: "chatgpt",
      email: "hidden@example.com",
      planType: "pro",
      imageGeneration: true,
      namespaceTools: true,
      webSearch: true,
    });
    const response = await GET(
      new Request("http://127.0.0.1:4310/api/bootstrap", {
        headers: { host: "127.0.0.1:4310" },
      }),
    );
    const payload = await response.json();

    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("tone_studio_session=");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(payload.csrfToken).toEqual(expect.any(String));
    expect(payload.codex).toEqual({
      connected: true,
      accountType: "chatgpt",
      planType: "pro",
      imageGeneration: true,
      message: null,
    });
    expect(JSON.stringify(payload)).not.toContain("hidden@example.com");
  });

  it("keeps local projects available when Codex is not ready", async () => {
    getReadiness.mockRejectedValue(new Error("ChatGPT 로그인이 필요합니다."));
    const response = await GET(
      new Request("http://localhost:4310/api/bootstrap", {
        headers: { host: "localhost:4310" },
      }),
    );
    const payload = await response.json();

    expect(response.status, JSON.stringify(payload)).toBe(200);
    expect(payload.projects).toEqual([]);
    expect(payload.codex).toMatchObject({
      connected: false,
      imageGeneration: false,
      message: "ChatGPT 로그인이 필요합니다.",
    });
  });
});
