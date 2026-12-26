import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiErrorResponse, ApiSuccessResponse, AppEnv } from "../types";

export class ApiError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(
    status: ContentfulStatusCode,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function generateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function jsonSuccess<T>(
  c: Context<AppEnv>,
  data: T,
  status: ContentfulStatusCode = 200,
) {
  const requestId = c.get("requestId") || generateRequestId();
  const startTimeMs = c.get("startTimeMs") ?? Date.now();
  const body: ApiSuccessResponse<T> = {
    ok: true,
    data,
    meta: {
      requestId,
      durationMs: Math.max(0, Date.now() - startTimeMs),
    },
  };
  return c.json(body, status);
}

export function jsonError(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  details?: unknown,
) {
  const requestId = c.get("requestId") || generateRequestId();
  const body: ApiErrorResponse = {
    ok: false,
    error: details !== undefined ? { code, message, details } : { code, message },
    requestId,
  };
  return c.json(body, status);
}
