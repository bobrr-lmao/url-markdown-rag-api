import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";
import { jsonError } from "../lib/errors";

const encoder = new TextEncoder();

/**
 * Constant-time string comparison using XOR accumulation across UTF-8 bytes.
 * Avoids early-exit timing leaks.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i++) {
    const ba = i < bytesA.length ? bytesA[i]! : 0;
    const bb = i < bytesB.length ? bytesB[i]! : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

/**
 * Verifies RapidAPI's `X-RapidAPI-Proxy-Secret` header on all `/v1/*` routes.
 * Fails closed whenever `RAPIDAPI_PROXY_SECRET` is unset unless `ALLOW_UNAUTHENTICATED_DEV === "true"`.
 */
export function rapidApiAuthMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const expectedSecret = c.env?.RAPIDAPI_PROXY_SECRET;
    const allowUnauthDev = c.env?.ALLOW_UNAUTHENTICATED_DEV === "true";

    if (!expectedSecret || expectedSecret.trim() === "") {
      if (allowUnauthDev) {
        return next();
      }
      return jsonError(
        c,
        403,
        "AUTH_NOT_CONFIGURED",
        "Server authentication secret is not configured. Requests are rejected by default (fail-closed).",
      );
    }

    const providedSecret = c.req.header("x-rapidapi-proxy-secret");
    if (!providedSecret) {
      return jsonError(
        c,
        401,
        "UNAUTHORIZED",
        "Missing required X-RapidAPI-Proxy-Secret header.",
      );
    }

    if (!timingSafeEqualStrings(providedSecret, expectedSecret)) {
      return jsonError(
        c,
        403,
        "FORBIDDEN",
        "Invalid X-RapidAPI-Proxy-Secret header.",
      );
    }

    return next();
  };
}
