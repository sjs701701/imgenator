import "server-only";

import { randomBytes, timingSafeEqual } from "node:crypto";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const SESSION_COOKIE = "tone_studio_session";

type RuntimeSecurityState = {
  token: string;
};

const globalSecurity = globalThis as typeof globalThis & {
  __toneStudioSecurity?: RuntimeSecurityState;
};

function getSecurityState(): RuntimeSecurityState {
  if (!globalSecurity.__toneStudioSecurity) {
    globalSecurity.__toneStudioSecurity = {
      token: randomBytes(32).toString("base64url"),
    };
  }

  return globalSecurity.__toneStudioSecurity;
}

function constantTimeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readCookie(request: Request, name: string): string | undefined {
  const cookie = request.headers.get("cookie");
  if (!cookie) return undefined;

  for (const entry of cookie.split(";")) {
    const [key, ...value] = entry.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }

  return undefined;
}

export class LocalRequestError extends Error {
  constructor(
    message: string,
    public readonly status = 403,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "LocalRequestError";
  }
}

export function assertLoopbackRequest(request: Request): void {
  const requestUrl = new URL(request.url);
  if (!LOOPBACK_HOSTS.has(requestUrl.hostname)) {
    throw new LocalRequestError("Tone Studio는 이 PC에서만 사용할 수 있습니다.");
  }

  const hostHeader = request.headers.get("host");
  if (hostHeader) {
    const headerHost = hostHeader.startsWith("[")
      ? hostHeader.slice(0, hostHeader.indexOf("]") + 1)
      : hostHeader.split(":")[0];
    if (!LOOPBACK_HOSTS.has(headerHost)) {
      throw new LocalRequestError("허용되지 않은 호스트입니다.");
    }
  }
}

export function assertMutationRequest(request: Request): void {
  assertLoopbackRequest(request);

  const requestUrl = new URL(request.url);
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    throw new LocalRequestError("다른 사이트에서 보낸 요청은 허용되지 않습니다.");
  }
  const origin = request.headers.get("origin");
  if (origin) {
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      throw new LocalRequestError("다른 사이트에서 보낸 요청은 허용되지 않습니다.");
    }
    const expectedHost = request.headers.get("host") ?? requestUrl.host;
    if (
      originUrl.protocol !== "http:" ||
      !LOOPBACK_HOSTS.has(originUrl.hostname) ||
      originUrl.host.toLowerCase() !== expectedHost.toLowerCase()
    ) {
      throw new LocalRequestError("다른 사이트에서 보낸 요청은 허용되지 않습니다.");
    }
  }

  const token = getSecurityState().token;
  const cookieToken = readCookie(request, SESSION_COOKIE);
  const headerToken = request.headers.get("x-tone-csrf") ?? undefined;
  if (!constantTimeEqual(cookieToken, token) || !constantTimeEqual(headerToken, token)) {
    throw new LocalRequestError("세션이 만료되었습니다. 화면을 새로고침해 주세요.", 401);
  }
}

export function getSessionToken(): string {
  return getSecurityState().token;
}

export function getSessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`;
}

export function errorResponse(error: unknown): Response {
  if (error instanceof LocalRequestError) {
    return Response.json({ error: error.message }, { status: error.status });
  }

  const message = error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";
  return Response.json({ error: message }, { status: 500 });
}
