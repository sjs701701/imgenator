import { describe, expect, it } from "vitest";

import { CodexBridgeError } from "../errors";
import {
  resolveCodexTarget,
  resolveNativeCodexExecutable,
} from "../executable";
import { CODEX_VERSION } from "../types";

describe("native Codex executable resolution", () => {
  it("maps Windows x64 to the pinned platform package", () => {
    expect(resolveCodexTarget("win32", "x64")).toEqual({
      packageName: "@openai/codex-win32-x64",
      packageVersion: `${CODEX_VERSION}-win32-x64`,
      triple: "x86_64-pc-windows-msvc",
      executableName: "codex.exe",
    });
  });

  it("fails clearly on unsupported targets", () => {
    expect(() => resolveCodexTarget("win32", "ia32")).toThrowError(
      CodexBridgeError,
    );
  });

  it("resolves the installed native binary without spawning it", () => {
    expect(resolveNativeCodexExecutable(process.cwd())).toMatch(
      /codex(?:\.exe)?$/i,
    );
  });
});
