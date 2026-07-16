import "server-only";

import { safeIdentifierSchema } from "@/lib/domain";
import { LocalRequestError } from "@/server/security";

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await request.json();
  } catch (error) {
    throw new LocalRequestError("올바른 JSON 요청을 보내 주세요.", 400, { cause: error });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new LocalRequestError("요청 본문은 JSON 객체여야 합니다.", 400);
  }
  return value as Record<string, unknown>;
}

export function requireSafeId(value: unknown, label: string): string {
  const result = safeIdentifierSchema.safeParse(value);
  if (!result.success) throw new LocalRequestError(`${label} 값이 올바르지 않습니다.`, 400);
  return result.data;
}

export function requireFormText(
  formData: FormData,
  fieldName: string,
  label: string,
  maximumLength: number,
): string {
  const value = formData.get(fieldName);
  if (typeof value !== "string") {
    throw new LocalRequestError(`${label}을(를) 입력해 주세요.`, 400);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maximumLength) {
    throw new LocalRequestError(
      `${label}은(는) 1자 이상 ${maximumLength.toLocaleString("ko-KR")}자 이하여야 합니다.`,
      400,
    );
  }
  return trimmed;
}
