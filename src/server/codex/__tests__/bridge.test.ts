import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { CodexBridge } from "../bridge";
import type {
  AppServerProcess,
  CodexSpawnOptions,
  SpawnCodexProcess,
} from "../types";

interface ClientMessage {
  readonly id?: number | string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

interface MockServerOptions {
  readonly account?: unknown;
  readonly imageGeneration?: boolean;
  readonly completeTurn?: boolean;
  readonly analysisOutcome?: "completed" | "timeout" | "failed" | "empty";
}

class MockAppServerProcess extends EventEmitter implements AppServerProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  readonly messages: ClientMessage[] = [];
  killed = false;
  exitCode: number | null = null;
  private inputBuffer = "";
  private turnSequence = 0;

  constructor(private readonly options: MockServerOptions = {}) {
    super();
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        this.inputBuffer += chunk.toString();
        const lines = this.inputBuffer.split("\n");
        this.inputBuffer = lines.pop() ?? "";
        try {
          for (const line of lines) {
            if (line.trim()) {
              this.handle(JSON.parse(line) as ClientMessage);
            }
          }
          callback();
        } catch (error) {
          callback(error instanceof Error ? error : new Error(String(error)));
        }
      },
    });
  }

  override on(
    event: "error" | "exit",
    listener:
      | ((error: Error) => void)
      | ((code: number | null, signal: NodeJS.Signals | null) => void),
  ): this {
    return super.on(event, listener);
  }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    if (this.killed) {
      return false;
    }
    this.killed = true;
    const exitSignal = typeof signal === "string" ? signal : null;
    this.emit("exit", null, exitSignal);
    return true;
  }

  private send(message: object): void {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  private respond(message: ClientMessage, result: unknown): void {
    if (message.id === undefined) {
      throw new Error(`Expected request id for ${message.method}`);
    }
    this.send({ id: message.id, result });
  }

  private handle(message: ClientMessage): void {
    this.messages.push(message);
    switch (message.method) {
      case "initialize":
        this.respond(message, {
          userAgent: "codex-test",
          codexHome: resolve(".codex-test"),
          platformFamily: "windows",
          platformOs: "windows",
        });
        return;
      case "initialized":
        return;
      case "account/read":
        this.respond(message, {
          account:
            this.options.account === undefined
              ? {
                  type: "chatgpt",
                  email: "pro@example.com",
                  planType: "pro",
                }
              : this.options.account,
          requiresOpenaiAuth: true,
        });
        return;
      case "modelProvider/capabilities/read":
        this.respond(message, {
          namespaceTools: true,
          imageGeneration: this.options.imageGeneration ?? true,
          webSearch: true,
        });
        return;
      case "thread/start":
        this.respond(message, {
          thread: {
            id: String(message.params?.developerInstructions).includes(
              "text-only reference-image analyst",
            )
              ? "thread-analysis"
              : "thread-new",
          },
        });
        return;
      case "thread/fork":
        this.respond(message, { thread: { id: "thread-forked" } });
        return;
      case "turn/start": {
        this.turnSequence += 1;
        const turnId = `turn-${this.turnSequence}`;
        const threadId = String(message.params?.threadId);
        this.respond(message, {
          turn: { id: turnId, status: "inProgress", error: null },
        });
        if (threadId === "thread-analysis") {
          const outcome = this.options.analysisOutcome ?? "completed";
          if (outcome === "timeout") {
            return;
          }
          if (outcome === "failed") {
            this.send({
              method: "turn/completed",
              params: {
                threadId,
                turn: {
                  id: turnId,
                  status: "failed",
                  error: { message: "vision unavailable" },
                },
              },
            });
            return;
          }
          if (outcome === "completed") {
            this.send({
              method: "item/agentMessage/delta",
              params: {
                threadId,
                turnId,
                itemId: "message-1",
                delta: "차분한 ",
              },
            });
            this.send({
              method: "item/agentMessage/delta",
              params: {
                threadId,
                turnId,
                itemId: "message-1",
                delta: "라임 톤",
              },
            });
            this.send({
              method: "item/completed",
              params: {
                threadId,
                turnId,
                completedAtMs: Date.now(),
                item: {
                  type: "agentMessage",
                  id: "message-1",
                  text: "완성된 레퍼런스 분석문",
                  phase: "final_answer",
                  memoryCitation: null,
                },
              },
            });
          }
          this.send({
            method: "turn/completed",
            params: {
              threadId,
              turn: { id: turnId, status: "completed", error: null },
            },
          });
          return;
        }
        if (this.options.completeTurn !== false) {
          this.send({
            method: "item/completed",
            params: {
              threadId,
              turnId,
              completedAtMs: Date.now(),
              item: {
                type: "imageGeneration",
                id: "image-1",
                status: "completed",
                revisedPrompt: "revised studio icon",
                result: "base64-image-result",
                savedPath: resolve("generated", "image-1.png"),
              },
            },
          });
          this.send({
            method: "turn/completed",
            params: {
              threadId,
              turn: { id: turnId, status: "completed", error: null },
            },
          });
        }
        return;
      }
      case "turn/interrupt":
        this.respond(message, {});
        return;
      default:
        throw new Error(`Unexpected client method: ${message.method}`);
    }
  }
}

function createHarness(options: MockServerOptions = {}) {
  const processes: MockAppServerProcess[] = [];
  const spawns: Array<{
    executable: string;
    args: readonly string[];
    options: CodexSpawnOptions;
  }> = [];
  const spawnProcess: SpawnCodexProcess = (executable, args, spawnOptions) => {
    const process = new MockAppServerProcess(options);
    processes.push(process);
    spawns.push({ executable, args, options: spawnOptions });
    return process;
  };
  const bridge = new CodexBridge({
    resolveExecutable: () => resolve("native", "codex.exe"),
    spawnProcess,
    processCwd: process.cwd(),
    environment: {
      NODE_ENV: "test",
      OPENAI_API_KEY: "must-not-leak",
      Codex_Api_Key: "must-not-leak-case-insensitively",
      OPENAI_BASE_URL: "https://example.invalid",
      TONE_STUDIO_SAFE: "kept",
    },
    requestTimeoutMs: 100,
    shutdownGraceMs: 0,
  });
  return { bridge, processes, spawns };
}

function methods(process: MockAppServerProcess): string[] {
  return process.messages.map((message) => message.method);
}

describe("CodexBridge", () => {
  it("starts the pinned native app-server with subscription-only environment", async () => {
    const { bridge, processes, spawns } = createHarness();

    await expect(bridge.getReadiness()).resolves.toMatchObject({
      accountType: "chatgpt",
      planType: "pro",
      imageGeneration: true,
    });

    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      args: ["app-server", "--listen", "stdio://"],
      options: { windowsHide: true },
    });
    expect(spawns[0].options.env.OPENAI_API_KEY).toBeUndefined();
    expect(spawns[0].options.env.Codex_Api_Key).toBeUndefined();
    expect(spawns[0].options.env.OPENAI_BASE_URL).toBeUndefined();
    expect(spawns[0].options.env.TONE_STUDIO_SAFE).toBe("kept");
    expect(methods(processes[0]).slice(0, 4)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "modelProvider/capabilities/read",
    ]);

    await bridge.shutdown();
    expect(processes[0].killed).toBe(true);
  });

  it("blocks API-key accounts before any thread starts", async () => {
    const { bridge, processes } = createHarness({ account: { type: "apiKey" } });

    await expect(bridge.connect()).rejects.toMatchObject({
      code: "ACCOUNT_NOT_CHATGPT",
    });
    expect(methods(processes[0])).not.toContain("thread/start");
  });

  it("blocks accounts without image generation capability", async () => {
    const { bridge, processes } = createHarness({ imageGeneration: false });

    await expect(bridge.connect()).rejects.toMatchObject({
      code: "IMAGE_GENERATION_UNAVAILABLE",
    });
    expect(methods(processes[0])).not.toContain("thread/start");
  });

  it("passes local images and collects the completed image result without retrying", async () => {
    const { bridge, processes } = createHarness();
    const referencePath = resolve("data", "reference.png");

    await expect(
      bridge.generate({
        prompt: "Create a lime studio icon.",
        cwd: process.cwd(),
        localImagePaths: [referencePath],
      }),
    ).resolves.toEqual({
      threadId: "thread-new",
      turnId: "turn-1",
      images: [
        {
          id: "image-1",
          status: "completed",
          revisedPrompt: "revised studio icon",
          result: "base64-image-result",
          savedPath: resolve("generated", "image-1.png"),
        },
      ],
    });

    const turnRequests = processes[0].messages.filter(
      (message) => message.method === "turn/start",
    );
    expect(turnRequests).toHaveLength(1);
    expect(turnRequests[0].params?.input).toEqual([
      {
        type: "text",
        text: "Create a lime studio icon.",
        text_elements: [],
      },
      { type: "localImage", detail: "original", path: referencePath },
    ]);
    expect(turnRequests[0].params).not.toHaveProperty("outputSchema");
    await bridge.shutdown();
  });

  it("passes an output schema only to the requested analysis turn", async () => {
    const { bridge, processes } = createHarness();
    const outputSchema = {
      type: "object",
      additionalProperties: false,
      properties: {
        style: { type: "string" },
        mood: { type: "string" },
      },
      required: ["style", "mood"],
    } as const;

    await bridge.analyzeImage({
      prompt: "Separate the visual style and mood.",
      cwd: process.cwd(),
      localImagePath: resolve("data", "reference.png"),
      outputSchema,
    });
    await bridge.generate({
      prompt: "Create one icon.",
      cwd: process.cwd(),
    });

    const turnRequests = processes[0].messages.filter(
      (message) => message.method === "turn/start",
    );
    expect(turnRequests).toHaveLength(2);
    expect(turnRequests[0].params?.outputSchema).toEqual(outputSchema);
    expect(turnRequests[1].params).not.toHaveProperty("outputSchema");
    await bridge.shutdown();
  });

  it("forks the selected source thread for refinement", async () => {
    const { bridge, processes } = createHarness();

    const result = await bridge.generate({
      prompt: "Keep the shape and cool the colors.",
      cwd: process.cwd(),
      sourceThreadId: "thread-selected",
      lastTurnId: "turn-selected",
    });

    expect(result.threadId).toBe("thread-forked");
    const fork = processes[0].messages.find(
      (message) => message.method === "thread/fork",
    );
    expect(fork?.params).toMatchObject({
      threadId: "thread-selected",
      lastTurnId: "turn-selected",
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    expect(methods(processes[0])).not.toContain("thread/start");
    await bridge.shutdown();
  });

  it("analyzes one local image as text without enabling tools or retrying", async () => {
    const { bridge, processes } = createHarness();
    const referencePath = resolve("data", "reference.png");

    await expect(
      bridge.analyzeImage({
        prompt: "이미지의 시각적 분위기를 한국어 프롬프트로 정리해 주세요.",
        cwd: process.cwd(),
        localImagePath: referencePath,
      }),
    ).resolves.toBe("완성된 레퍼런스 분석문");

    const mockProcess = processes[0];
    const threadStart = mockProcess.messages.find(
      (message) =>
        message.method === "thread/start" &&
        String(message.params?.developerInstructions).includes(
          "text-only reference-image analyst",
        ),
    );
    expect(threadStart?.params).toMatchObject({
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
    });
    expect(threadStart?.params).not.toHaveProperty("environments");
    expect(threadStart?.params).not.toHaveProperty("dynamicTools");
    expect(String(threadStart?.params?.developerInstructions)).toContain(
      "Do not call any tool, including image generation",
    );
    expect(String(threadStart?.params?.developerInstructions)).toContain(
      "return only valid JSON matching it exactly",
    );

    const turnRequests = mockProcess.messages.filter(
      (message) => message.method === "turn/start",
    );
    expect(turnRequests).toHaveLength(1);
    expect(turnRequests[0].params?.input).toEqual([
      {
        type: "text",
        text: "이미지의 시각적 분위기를 한국어 프롬프트로 정리해 주세요.",
        text_elements: [],
      },
      { type: "localImage", detail: "original", path: referencePath },
    ]);
    expect(turnRequests[0].params).not.toHaveProperty("outputSchema");
    await bridge.shutdown();
  });

  it("fails a text analysis turn once without retrying", async () => {
    const { bridge, processes } = createHarness({ analysisOutcome: "failed" });

    await expect(
      bridge.analyzeImage({
        prompt: "분위기를 분석해 주세요.",
        cwd: process.cwd(),
        localImagePath: resolve("data", "reference.png"),
      }),
    ).rejects.toMatchObject({
      code: "TURN_FAILED",
      message: "Reference image analysis failed: vision unavailable",
    });

    expect(
      methods(processes[0]).filter((method) => method === "turn/start"),
    ).toHaveLength(1);
    await bridge.shutdown();
  });

  it("interrupts a timed-out text analysis once and never retries", async () => {
    const { bridge, processes } = createHarness({ analysisOutcome: "timeout" });

    await expect(
      bridge.analyzeImage({
        prompt: "분위기를 분석해 주세요.",
        cwd: process.cwd(),
        localImagePath: resolve("data", "reference.png"),
        timeoutMs: 10,
      }),
    ).rejects.toMatchObject({
      code: "REQUEST_TIMEOUT",
      message: "Reference image analysis timed out.",
    });

    const mockProcess = processes[0];
    expect(
      methods(mockProcess).filter((method) => method === "turn/start"),
    ).toHaveLength(1);
    expect(
      methods(mockProcess).filter((method) => method === "turn/interrupt"),
    ).toHaveLength(1);
    await bridge.shutdown();
  });

  it("interrupts a timed-out turn once and never retries generation", async () => {
    const { bridge, processes } = createHarness({ completeTurn: false });

    await expect(
      bridge.generate({
        prompt: "Create one icon.",
        cwd: process.cwd(),
        timeoutMs: 10,
      }),
    ).rejects.toMatchObject({
      code: "REQUEST_TIMEOUT",
    });

    const mockProcess = processes[0];
    expect(
      methods(mockProcess).filter((method) => method === "turn/start"),
    ).toHaveLength(1);
    expect(
      methods(mockProcess).filter((method) => method === "turn/interrupt"),
    ).toHaveLength(1);
    await bridge.shutdown();
  });
});
