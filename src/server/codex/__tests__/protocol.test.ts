import { describe, expect, it } from "vitest";

import { CodexBridgeError } from "../errors";
import {
  parseServerMessage,
  parseTurnNotification,
} from "../protocol";

describe("Codex App Server protocol parsing", () => {
  it("distinguishes responses, notifications, and server requests", () => {
    expect(parseServerMessage('{"id":1,"result":{}}')).toMatchObject({
      kind: "response",
      id: 1,
    });
    expect(
      parseServerMessage('{"method":"turn/started","params":{}}'),
    ).toEqual({ kind: "notification", method: "turn/started", params: {} });
    expect(
      parseServerMessage(
        '{"id":"server-1","method":"attestation/generate","params":{}}',
      ),
    ).toMatchObject({
      kind: "serverRequest",
      id: "server-1",
      method: "attestation/generate",
    });
  });

  it("rejects malformed JSON-RPC responses instead of silently continuing", () => {
    expect(() => parseServerMessage('{"id":1}')).toThrowError(
      CodexBridgeError,
    );
    expect(() =>
      parseServerMessage('{"id":1,"result":{},"error":{"code":1,"message":"x"}}'),
    ).toThrowError(CodexBridgeError);
  });

  it("parses imageGeneration completion fields", () => {
    const parsed = parseTurnNotification({
      kind: "notification",
      method: "item/completed",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          type: "imageGeneration",
          id: "image-1",
          status: "completed",
          revisedPrompt: null,
          result: "base64",
        },
      },
    });

    expect(parsed).toEqual({
      kind: "item",
      threadId: "thread-1",
      turnId: "turn-1",
      image: {
        id: "image-1",
        status: "completed",
        revisedPrompt: null,
        result: "base64",
        savedPath: null,
      },
    });
  });

  it("parses agent message deltas and the authoritative completed text", () => {
    expect(
      parseTurnNotification({
        kind: "notification",
        method: "item/agentMessage/delta",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "message-1",
          delta: "차분한 라임 톤",
        },
      }),
    ).toEqual({
      kind: "textDelta",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "message-1",
      delta: "차분한 라임 톤",
    });

    expect(
      parseTurnNotification({
        kind: "notification",
        method: "item/completed",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          item: {
            type: "agentMessage",
            id: "message-1",
            text: "완성된 분석문",
            phase: "final_answer",
          },
        },
      }),
    ).toEqual({
      kind: "item",
      threadId: "thread-1",
      turnId: "turn-1",
      message: {
        id: "message-1",
        text: "완성된 분석문",
        phase: "final_answer",
      },
    });
  });
});
