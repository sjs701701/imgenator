export type CodexBridgeErrorCode =
  | "ABORTED"
  | "ACCOUNT_NOT_CHATGPT"
  | "APP_SERVER_EXITED"
  | "APP_SERVER_PROTOCOL_ERROR"
  | "APP_SERVER_REQUEST_FAILED"
  | "APP_SERVER_UNAVAILABLE"
  | "IMAGE_GENERATION_UNAVAILABLE"
  | "INVALID_INPUT"
  | "NO_IMAGE_GENERATED"
  | "NO_TEXT_RESPONSE"
  | "REQUEST_TIMEOUT"
  | "TURN_FAILED"
  | "TURN_INTERRUPTED";

export class CodexBridgeError extends Error {
  readonly code: CodexBridgeErrorCode;

  constructor(
    code: CodexBridgeErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CodexBridgeError";
    this.code = code;
  }
}

export function isCodexBridgeError(
  error: unknown,
): error is CodexBridgeError {
  return error instanceof CodexBridgeError;
}
