import { spawn } from "node:child_process";
import { createInterface, type Interface as ReadLineInterface } from "node:readline";

import { createSubscriptionOnlyEnvironment } from "./environment";
import { CodexBridgeError } from "./errors";
import { resolveNativeCodexExecutable } from "./executable";
import { parseServerMessage } from "./protocol";
import type {
  AppServerProcess,
  CodexBridgeDependencies,
  CodexSpawnOptions,
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcResponse,
  NotificationListener,
  SpawnCodexProcess,
} from "./types";

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

type CloseListener = (error: CodexBridgeError) => void;

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 1_500;
const MAX_STDERR_LENGTH = 8_192;

function defaultSpawnProcess(
  executable: string,
  args: readonly string[],
  options: CodexSpawnOptions,
): AppServerProcess {
  return spawn(executable, [...args], {
    cwd: options.cwd,
    env: options.env,
    windowsHide: options.windowsHide,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function createTimeout(ms: number, callback: () => void): ReturnType<typeof setTimeout> {
  const timeout = setTimeout(callback, ms);
  timeout.unref?.();
  return timeout;
}

export class CodexAppServerClient {
  private readonly resolveExecutable: () => string;
  private readonly spawnProcess: SpawnCodexProcess;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly processCwd: string;
  private readonly requestTimeoutMs: number;
  private readonly shutdownGraceMs: number;
  private readonly pendingRequests = new Map<JsonRpcId, PendingRequest>();
  private readonly notificationListeners = new Set<NotificationListener>();
  private readonly closeListeners = new Set<CloseListener>();

  private child: AppServerProcess | null = null;
  private reader: ReadLineInterface | null = null;
  private startPromise: Promise<void> | null = null;
  private nextRequestId = 1;
  private stderr = "";
  private closing = false;
  private closeNotified = false;

  constructor(dependencies: CodexBridgeDependencies = {}) {
    this.processCwd = dependencies.processCwd ?? process.cwd();
    this.resolveExecutable =
      dependencies.resolveExecutable ??
      (() => resolveNativeCodexExecutable(this.processCwd));
    this.spawnProcess = dependencies.spawnProcess ?? defaultSpawnProcess;
    this.environment = dependencies.environment ?? process.env;
    this.requestTimeoutMs =
      dependencies.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.shutdownGraceMs =
      dependencies.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  }

  get isRunning(): boolean {
    return (
      this.child !== null &&
      this.child.exitCode === null &&
      !this.child.killed
    );
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this.startProcess();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async startProcess(): Promise<void> {
    const executable = this.resolveExecutable();
    const child = this.spawnProcess(
      executable,
      ["app-server", "--listen", "stdio://"],
      {
        cwd: this.processCwd,
        env: createSubscriptionOnlyEnvironment(this.environment),
        windowsHide: true,
      },
    );

    this.child = child;
    this.closing = false;
    this.closeNotified = false;
    this.stderr = "";

    this.reader = createInterface({ input: child.stdout });
    this.reader.on("line", (line) => this.handleLine(line));
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (this.stderr.length >= MAX_STDERR_LENGTH) {
        return;
      }
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(
        -MAX_STDERR_LENGTH,
      );
    });
    child.on("error", (error) => {
      this.terminateWithError(
        child,
        new CodexBridgeError(
          "APP_SERVER_UNAVAILABLE",
          "Codex App Server could not be started.",
          { cause: error },
        ),
      );
    });
    child.on("exit", (code, signal) => {
      const details = this.stderr.trim();
      const reason = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
      this.terminateWithError(
        child,
        new CodexBridgeError(
          this.closing ? "ABORTED" : "APP_SERVER_EXITED",
          `Codex App Server exited (${reason}).${
            details ? ` ${details}` : ""
          }`,
        ),
      );
    });
  }

  onNotification(listener: NotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  onClose(listener: CloseListener): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  async request<T>(method: string, params?: unknown): Promise<T> {
    if (!this.isRunning || !this.child) {
      throw new CodexBridgeError(
        "APP_SERVER_UNAVAILABLE",
        "Codex App Server is not running.",
      );
    }

    const id = this.nextRequestId++;
    const promise = new Promise<unknown>((resolve, reject) => {
      const timeout = createTimeout(this.requestTimeoutMs, () => {
        this.pendingRequests.delete(id);
        reject(
          new CodexBridgeError(
            "REQUEST_TIMEOUT",
            `Codex App Server request timed out: ${method}`,
          ),
        );
      });
      this.pendingRequests.set(id, { method, resolve, reject, timeout });
    });

    try {
      await this.write({ id, method, ...(params === undefined ? {} : { params }) });
    } catch (error) {
      const pending = this.pendingRequests.get(id);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(id);
        pending.reject(
          new CodexBridgeError(
            "APP_SERVER_UNAVAILABLE",
            `The request could not be sent to Codex App Server: ${method}`,
            { cause: error },
          ),
        );
      }
    }

    return promise as Promise<T>;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    await this.write({ method, ...(params === undefined ? {} : { params }) });
  }

  private async write(message: object): Promise<void> {
    const child = this.child;
    if (!child || !this.isRunning || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new CodexBridgeError(
        "APP_SERVER_UNAVAILABLE",
        "The Codex App Server connection is closed.",
      );
    }

    await new Promise<void>((resolve, reject) => {
      child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  private handleLine(line: string): void {
    if (line.trim().length === 0) {
      return;
    }

    try {
      const message = parseServerMessage(line);
      if (message.kind === "response") {
        this.handleResponse(message);
        return;
      }
      if (message.kind === "notification") {
        this.handleNotification(message);
        return;
      }

      void this.write({
        id: message.id,
        error: {
          code: -32601,
          message: `Unsupported server request: ${message.method}`,
        },
      }).catch((error: unknown) => {
        this.failProtocol(error);
      });
    } catch (error) {
      this.failProtocol(error);
    }
  }

  private handleResponse(response: JsonRpcResponse): void {
    const pending = this.pendingRequests.get(response.id);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingRequests.delete(response.id);
    if (response.error) {
      pending.reject(
        new CodexBridgeError(
          "APP_SERVER_REQUEST_FAILED",
          `Codex App Server request failed (${pending.method}): ${response.error.message}`,
        ),
      );
      return;
    }
    pending.resolve(response.result);
  }

  private handleNotification(notification: JsonRpcNotification): void {
    for (const listener of this.notificationListeners) {
      listener(notification);
    }
  }

  private failProtocol(error: unknown): void {
    const protocolError =
      error instanceof CodexBridgeError
        ? error
        : new CodexBridgeError(
            "APP_SERVER_PROTOCOL_ERROR",
            "A Codex App Server message could not be processed.",
            { cause: error },
          );
    const child = this.child;
    if (!child) {
      return;
    }
    this.terminateWithError(child, protocolError);
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }

  private terminateWithError(
    child: AppServerProcess,
    error: CodexBridgeError,
  ): void {
    if (this.child !== child) {
      return;
    }

    this.reader?.close();
    this.reader = null;
    this.child = null;
    this.failPendingRequests(error);
    if (this.closeNotified) {
      return;
    }
    this.closeNotified = true;
    for (const listener of this.closeListeners) {
      listener(error);
    }
  }

  private failPendingRequests(error: CodexBridgeError): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }

    this.closing = true;
    this.failPendingRequests(
      new CodexBridgeError("ABORTED", "Codex App Server was shut down."),
    );
    child.stdin.end();

    if (this.shutdownGraceMs > 0) {
      await new Promise<void>((resolve) => {
        createTimeout(this.shutdownGraceMs, resolve);
      });
    }

    if (this.child === child && !child.killed) {
      child.kill("SIGTERM");
      this.terminateWithError(
        child,
        new CodexBridgeError("ABORTED", "Codex App Server was shut down."),
      );
    }
  }
}
