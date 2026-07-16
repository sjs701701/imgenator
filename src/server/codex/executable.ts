import { realpathSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { CodexBridgeError } from "./errors";
import { CODEX_VERSION } from "./types";

interface CodexTarget {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly triple: string;
  readonly executableName: "codex" | "codex.exe";
}

interface PackageMetadata {
  readonly version: string;
}

const TARGETS: Readonly<Record<string, CodexTarget>> = {
  "linux:x64": {
    packageName: "@openai/codex-linux-x64",
    packageVersion: `${CODEX_VERSION}-linux-x64`,
    triple: "x86_64-unknown-linux-musl",
    executableName: "codex",
  },
  "linux:arm64": {
    packageName: "@openai/codex-linux-arm64",
    packageVersion: `${CODEX_VERSION}-linux-arm64`,
    triple: "aarch64-unknown-linux-musl",
    executableName: "codex",
  },
  "darwin:x64": {
    packageName: "@openai/codex-darwin-x64",
    packageVersion: `${CODEX_VERSION}-darwin-x64`,
    triple: "x86_64-apple-darwin",
    executableName: "codex",
  },
  "darwin:arm64": {
    packageName: "@openai/codex-darwin-arm64",
    packageVersion: `${CODEX_VERSION}-darwin-arm64`,
    triple: "aarch64-apple-darwin",
    executableName: "codex",
  },
  "win32:x64": {
    packageName: "@openai/codex-win32-x64",
    packageVersion: `${CODEX_VERSION}-win32-x64`,
    triple: "x86_64-pc-windows-msvc",
    executableName: "codex.exe",
  },
  "win32:arm64": {
    packageName: "@openai/codex-win32-arm64",
    packageVersion: `${CODEX_VERSION}-win32-arm64`,
    triple: "aarch64-pc-windows-msvc",
    executableName: "codex.exe",
  },
};

export function resolveCodexTarget(
  platform: NodeJS.Platform,
  arch: string,
): CodexTarget {
  const target = TARGETS[`${platform}:${arch}`];
  if (!target) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `Unsupported operating system or CPU: ${platform} (${arch})`,
    );
  }
  return target;
}

function readPackageMetadata(packageJsonPath: string): PackageMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  } catch (error) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `Codex package metadata could not be read: ${packageJsonPath}`,
      { cause: error },
    );
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("version" in parsed) ||
    typeof parsed.version !== "string"
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `Codex package version metadata is invalid: ${packageJsonPath}`,
    );
  }

  return { version: parsed.version };
}

function assertContainedPath(root: string, candidate: string): void {
  const pathFromRoot = relative(root, candidate);
  if (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith(`..${sep}`) &&
      pathFromRoot !== ".." &&
      !isAbsolute(pathFromRoot))
  ) {
    return;
  }

  throw new CodexBridgeError(
    "APP_SERVER_UNAVAILABLE",
    "The Codex executable resolves outside its platform package.",
  );
}

/** Resolves the pinned native binary directly, without a shell or JS launcher. */
export function resolveNativeCodexExecutable(
  projectRoot = process.cwd(),
  platform = process.platform,
  arch = process.arch,
): string {
  const target = resolveCodexTarget(platform, arch);
  const requireFromProject = createRequire(join(resolve(projectRoot), "package.json"));

  let basePackageJson: string;
  let platformPackageJson: string;
  try {
    basePackageJson = requireFromProject.resolve("@openai/codex/package.json");
    platformPackageJson = requireFromProject.resolve(
      `${target.packageName}/package.json`,
    );
  } catch (error) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `The Codex ${CODEX_VERSION} executable is missing. Reinstall the project dependencies.`,
      { cause: error },
    );
  }

  const baseMetadata = readPackageMetadata(basePackageJson);
  const platformMetadata = readPackageMetadata(platformPackageJson);
  if (
    baseMetadata.version !== CODEX_VERSION ||
    platformMetadata.version !== target.packageVersion
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `Codex version mismatch. Version ${CODEX_VERSION} is required.`,
    );
  }

  const platformRoot = realpathSync(dirname(platformPackageJson));
  const expectedExecutable = join(
    platformRoot,
    "vendor",
    target.triple,
    "bin",
    target.executableName,
  );

  let executable: string;
  try {
    executable = realpathSync(expectedExecutable);
    if (!statSync(executable).isFile()) {
      throw new Error("Resolved path is not a file.");
    }
  } catch (error) {
    throw new CodexBridgeError(
      "APP_SERVER_UNAVAILABLE",
      `The native Codex executable is missing: ${expectedExecutable}`,
      { cause: error },
    );
  }

  assertContainedPath(platformRoot, executable);
  return executable;
}
