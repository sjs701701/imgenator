import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  assertLoopbackRequest,
  assertMutationRequest,
  getSessionCookie,
  getSessionToken,
} from "./security";

describe("local request security", () => {
  it("accepts a same-origin mutation only with both session proofs", () => {
    const token = getSessionToken();
    const cookie = getSessionCookie(token).split(";")[0];
    const request = new Request("http://127.0.0.1:4310/api/projects", {
      method: "POST",
      headers: {
        host: "127.0.0.1:4310",
        origin: "http://127.0.0.1:4310",
        cookie,
        "x-tone-csrf": token,
      },
    });

    expect(() => assertMutationRequest(request)).not.toThrow();
  });

  it("rejects cross-site origins and requests missing the CSRF header", () => {
    const token = getSessionToken();
    const cookie = getSessionCookie(token).split(";")[0];
    expect(() =>
      assertMutationRequest(
        new Request("http://localhost:4310/api/projects", {
          method: "POST",
          headers: {
            host: "localhost:4310",
            origin: "http://malicious.example",
            cookie,
            "x-tone-csrf": token,
          },
        }),
      ),
    ).toThrow("다른 사이트");
    expect(() =>
      assertMutationRequest(
        new Request("http://localhost:4310/api/projects", {
          method: "POST",
          headers: { host: "localhost:4310", origin: "http://localhost:4310", cookie },
        }),
      ),
    ).toThrow("세션이 만료");
  });

  it("rejects a non-loopback host even if the URL itself looks local", () => {
    expect(() =>
      assertLoopbackRequest(
        new Request("http://localhost:4310/api/bootstrap", {
          headers: { host: "tone-studio.example" },
        }),
      ),
    ).toThrow("허용되지 않은 호스트");
  });
});
