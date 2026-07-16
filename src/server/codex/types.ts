import type { Readable, Writable } from "node:stream";

export const CODEX_VERSION = "0.144.5" as const;

export type CodexPlanType =
  | "free"
  | "go"
  | "plus"
  | "pro"
  | "prolite"
  | "team"
  | "self_serve_business_usage_based"
  | "business"
  | "enterprise_cbp_usage_based"
  | "enterprise"
  | "edu"
  | "unknown";

export interface CodexReadiness {
  readonly accountType: "chatgpt";
  readonly email: string | null;
  readonly planType: CodexPlanType;
  readonly imageGeneration: true;
  readonly namespaceTools: boolean;
  readonly webSearch: boolean;
}

export interface CodexImageResult {
  readonly id: string;
  readonly status: string;
  readonly revisedPrompt: string | null;
  readonly result: string;
  readonly savedPath: string | null;
}

export interface CodexGenerationRequest {
  readonly prompt: string;
  readonly cwd: string;
  readonly localImagePaths?: readonly string[];
  readonly sourceThreadId?: string;
  readonly lastTurnId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface CodexGenerationResult {
  readonly threadId: string;
  readonly turnId: string;
  readonly images: readonly CodexImageResult[];
}

/** A value that can be serialized without loss as JSON. */
export type CodexJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly CodexJsonValue[]
  | { readonly [key: string]: CodexJsonValue };

/**
 * Runs a single, text-only visual analysis turn for one local reference image.
 * The bridge never retries this request and never falls back to an API key.
 */
export interface CodexImageAnalysisRequest {
  readonly prompt: string;
  readonly cwd: string;
  readonly localImagePath: string;
  /** Optional JSON Schema constraining the analysis turn's final message. */
  readonly outputSchema?: CodexJsonValue;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface CodexThreadOptions {
  readonly cwd: string;
}

export interface CodexForkOptions extends CodexThreadOptions {
  readonly threadId: string;
  readonly lastTurnId?: string;
}

export interface CodexThreadResult {
  readonly threadId: string;
}

export type JsonRpcId = number | string;

export interface JsonRpcErrorBody {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly kind: "response";
  readonly id: JsonRpcId;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorBody;
}

export interface JsonRpcNotification {
  readonly kind: "notification";
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcServerRequest {
  readonly kind: "serverRequest";
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

export type JsonRpcServerMessage =
  | JsonRpcResponse
  | JsonRpcNotification
  | JsonRpcServerRequest;

export interface AppServerProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(
    event: "error",
    listener: (error: Error) => void,
  ): AppServerProcess;
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): AppServerProcess;
}

export interface CodexSpawnOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly windowsHide: boolean;
}

export type SpawnCodexProcess = (
  executable: string,
  args: readonly string[],
  options: CodexSpawnOptions,
) => AppServerProcess;

export interface CodexBridgeDependencies {
  readonly resolveExecutable?: () => string;
  readonly spawnProcess?: SpawnCodexProcess;
  readonly environment?: NodeJS.ProcessEnv;
  readonly processCwd?: string;
  readonly requestTimeoutMs?: number;
  readonly shutdownGraceMs?: number;
}

export type NotificationListener = (
  notification: JsonRpcNotification,
) => void;
