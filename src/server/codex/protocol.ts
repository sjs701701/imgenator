import { CodexBridgeError } from "./errors";
import type {
  CodexImageResult,
  CodexPlanType,
  JsonRpcErrorBody,
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcServerMessage,
} from "./types";

const PLAN_TYPES = new Set<CodexPlanType>([
  "free",
  "go",
  "plus",
  "pro",
  "prolite",
  "team",
  "self_serve_business_usage_based",
  "business",
  "enterprise_cbp_usage_based",
  "enterprise",
  "edu",
  "unknown",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "number" || typeof value === "string";
}

function parseErrorBody(value: unknown): JsonRpcErrorBody {
  if (
    !isRecord(value) ||
    typeof value.code !== "number" ||
    typeof value.message !== "string"
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "Codex App Server returned an invalid error response.",
    );
  }

  return {
    code: value.code,
    message: value.message,
    ...(hasOwn(value, "data") ? { data: value.data } : {}),
  };
}

export function parseServerMessage(line: string): JsonRpcServerMessage {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "Codex App Server returned a message that is not valid JSON.",
      { cause: error },
    );
  }

  if (!isRecord(value)) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "Codex App Server messages must be objects.",
    );
  }

  const hasId = hasOwn(value, "id");
  const hasMethod = hasOwn(value, "method");
  if (hasId && !isJsonRpcId(value.id)) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex App Server message ID is invalid.",
    );
  }

  if (hasId && hasMethod) {
    if (typeof value.method !== "string") {
      throw new CodexBridgeError(
        "APP_SERVER_PROTOCOL_ERROR",
        "The Codex App Server request method is invalid.",
      );
    }
    return {
      kind: "serverRequest",
      id: value.id as JsonRpcId,
      method: value.method,
      ...(hasOwn(value, "params") ? { params: value.params } : {}),
    };
  }

  if (hasId) {
    const hasResult = hasOwn(value, "result");
    const hasError = hasOwn(value, "error");
    if (hasResult === hasError) {
      throw new CodexBridgeError(
        "APP_SERVER_PROTOCOL_ERROR",
        "A Codex App Server response must contain exactly one result or error.",
      );
    }
    return hasError
      ? {
          kind: "response",
          id: value.id as JsonRpcId,
          error: parseErrorBody(value.error),
        }
      : {
          kind: "response",
          id: value.id as JsonRpcId,
          result: value.result,
        };
  }

  if (hasMethod && typeof value.method === "string") {
    return {
      kind: "notification",
      method: value.method,
      ...(hasOwn(value, "params") ? { params: value.params } : {}),
    };
  }

  throw new CodexBridgeError(
    "APP_SERVER_PROTOCOL_ERROR",
    "The Codex App Server message has neither a method nor an ID.",
  );
}

export interface AccountReadResult {
  readonly account:
    | null
    | { readonly type: "apiKey" }
    | {
        readonly type: "chatgpt";
        readonly email: string | null;
        readonly planType: CodexPlanType;
      }
    | { readonly type: "amazonBedrock" };
  readonly requiresOpenaiAuth: boolean;
}

export function parseAccountReadResult(value: unknown): AccountReadResult {
  if (
    !isRecord(value) ||
    typeof value.requiresOpenaiAuth !== "boolean" ||
    !(value.account === null || isRecord(value.account))
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex account response is invalid.",
    );
  }

  if (value.account === null) {
    return {
      account: null,
      requiresOpenaiAuth: value.requiresOpenaiAuth,
    };
  }

  const type = value.account.type;
  if (type === "apiKey") {
    return { account: { type }, requiresOpenaiAuth: value.requiresOpenaiAuth };
  }
  if (type === "amazonBedrock") {
    return { account: { type }, requiresOpenaiAuth: value.requiresOpenaiAuth };
  }
  if (
    type === "chatgpt" &&
    (value.account.email === null || typeof value.account.email === "string") &&
    typeof value.account.planType === "string" &&
    PLAN_TYPES.has(value.account.planType as CodexPlanType)
  ) {
    return {
      account: {
        type,
        email: value.account.email,
        planType: value.account.planType as CodexPlanType,
      },
      requiresOpenaiAuth: value.requiresOpenaiAuth,
    };
  }

  throw new CodexBridgeError(
    "APP_SERVER_PROTOCOL_ERROR",
    "The Codex account type could not be determined.",
  );
}

export interface CapabilitiesReadResult {
  readonly namespaceTools: boolean;
  readonly imageGeneration: boolean;
  readonly webSearch: boolean;
}

export function parseCapabilitiesReadResult(
  value: unknown,
): CapabilitiesReadResult {
  if (
    !isRecord(value) ||
    typeof value.namespaceTools !== "boolean" ||
    typeof value.imageGeneration !== "boolean" ||
    typeof value.webSearch !== "boolean"
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex capability response is invalid.",
    );
  }

  return {
    namespaceTools: value.namespaceTools,
    imageGeneration: value.imageGeneration,
    webSearch: value.webSearch,
  };
}

export function parseThreadId(value: unknown): string {
  if (
    !isRecord(value) ||
    !isRecord(value.thread) ||
    typeof value.thread.id !== "string" ||
    value.thread.id.length === 0
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex thread response does not contain an ID.",
    );
  }
  return value.thread.id;
}

export interface TurnStartResult {
  readonly turnId: string;
  readonly status: "completed" | "interrupted" | "failed" | "inProgress";
  readonly errorMessage: string | null;
}

const TURN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "inProgress",
]);

function parseTurn(value: unknown): TurnStartResult {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.status !== "string" ||
    !TURN_STATUSES.has(value.status)
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex turn response is invalid.",
    );
  }

  let errorMessage: string | null = null;
  if (value.error !== null && value.error !== undefined) {
    if (!isRecord(value.error) || typeof value.error.message !== "string") {
      throw new CodexBridgeError(
        "APP_SERVER_PROTOCOL_ERROR",
        "The Codex turn error is invalid.",
      );
    }
    errorMessage = value.error.message;
  }

  return {
    turnId: value.id,
    status: value.status as TurnStartResult["status"],
    errorMessage,
  };
}

export function parseTurnStartResult(value: unknown): TurnStartResult {
  if (!isRecord(value) || !isRecord(value.turn)) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The Codex turn start response is invalid.",
    );
  }
  return parseTurn(value.turn);
}

export interface TurnNotification {
  readonly kind: "item" | "textDelta" | "completed";
  readonly threadId: string;
  readonly turnId: string;
  readonly image?: CodexImageResult;
  readonly message?: {
    readonly id: string;
    readonly text: string;
    readonly phase: "commentary" | "final_answer" | null;
  };
  readonly itemId?: string;
  readonly delta?: string;
  readonly status?: TurnStartResult["status"];
  readonly errorMessage?: string | null;
}

export function parseTurnNotification(
  notification: JsonRpcNotification,
): TurnNotification | null {
  if (
    notification.method !== "item/completed" &&
    notification.method !== "item/agentMessage/delta" &&
    notification.method !== "turn/completed"
  ) {
    return null;
  }
  if (!isRecord(notification.params)) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      `The ${notification.method} notification is invalid.`,
    );
  }

  const params = notification.params;
  if (
    typeof params.threadId !== "string" ||
    params.threadId.length === 0
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      `The ${notification.method} notification has no thread ID.`,
    );
  }

  if (notification.method === "turn/completed") {
    const turn = parseTurn(params.turn);
    return {
      kind: "completed",
      threadId: params.threadId,
      turnId: turn.turnId,
      status: turn.status,
      errorMessage: turn.errorMessage,
    };
  }

  if (notification.method === "item/agentMessage/delta") {
    if (
      typeof params.turnId !== "string" ||
      params.turnId.length === 0 ||
      typeof params.itemId !== "string" ||
      params.itemId.length === 0 ||
      typeof params.delta !== "string"
    ) {
      throw new CodexBridgeError(
        "APP_SERVER_PROTOCOL_ERROR",
        "The item/agentMessage/delta notification is invalid.",
      );
    }
    return {
      kind: "textDelta",
      threadId: params.threadId,
      turnId: params.turnId,
      itemId: params.itemId,
      delta: params.delta,
    };
  }

  if (typeof params.turnId !== "string" || !isRecord(params.item)) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The item/completed notification is invalid.",
    );
  }
  if (params.item.type === "agentMessage") {
    const phase = params.item.phase;
    if (
      typeof params.item.id !== "string" ||
      params.item.id.length === 0 ||
      typeof params.item.text !== "string" ||
      !(
        phase === null ||
        phase === undefined ||
        phase === "commentary" ||
        phase === "final_answer"
      )
    ) {
      throw new CodexBridgeError(
        "APP_SERVER_PROTOCOL_ERROR",
        "The agent message result is invalid.",
      );
    }
    return {
      kind: "item",
      threadId: params.threadId,
      turnId: params.turnId,
      message: {
        id: params.item.id,
        text: params.item.text,
        phase:
          phase === "commentary" || phase === "final_answer" ? phase : null,
      },
    };
  }
  if (params.item.type !== "imageGeneration") {
    return null;
  }

  const item = params.item;
  if (
    typeof item.id !== "string" ||
    typeof item.status !== "string" ||
    !(item.revisedPrompt === null || typeof item.revisedPrompt === "string") ||
    typeof item.result !== "string" ||
    !(item.savedPath === undefined || typeof item.savedPath === "string")
  ) {
    throw new CodexBridgeError(
      "APP_SERVER_PROTOCOL_ERROR",
      "The image generation result is invalid.",
    );
  }

  return {
    kind: "item",
    threadId: params.threadId,
    turnId: params.turnId,
    image: {
      id: item.id,
      status: item.status,
      revisedPrompt: item.revisedPrompt,
      result: item.result,
      savedPath: typeof item.savedPath === "string" ? item.savedPath : null,
    },
  };
}
