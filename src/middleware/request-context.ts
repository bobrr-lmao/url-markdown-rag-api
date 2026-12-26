import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";
import { generateRequestId, jsonError } from "../lib/errors";

export function requestContextMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incomingId = c.req.header("x-request-id")?.trim();
    const requestId = incomingId && incomingId.length <= 128 ? incomingId : generateRequestId();
    c.set("requestId", requestId);
    c.set("startTimeMs", Date.now());
    c.header("X-Request-Id", requestId);
    return next();
  };
}

/**
 * Enforces a hard byte cap on incoming request bodies before JSON parsing to prevent memory spikes.
 * Returns 413 PAYLOAD_TOO_LARGE if exceeded.
 */
export function bodySizeLimitMiddleware(maxBytes: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return next();
    }

    const contentLength = c.req.header("content-length");
    if (contentLength) {
      const declared = Number.parseInt(contentLength, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return jsonError(
          c,
          413,
          "PAYLOAD_TOO_LARGE",
          `Request body (${declared} bytes) exceeds maximum allowed size of ${maxBytes} bytes.`,
        );
      }
    }

    // Read body stream directly up to maxBytes to avoid clone/tee deadlocks and double-buffering.
    const body = c.req.raw.body;
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancel errors.
            }
            return jsonError(
              c,
              413,
              "PAYLOAD_TOO_LARGE",
              `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
            );
          }
          chunks.push(value);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore lock release errors.
        }
      }

      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      c.set("rawBodyText", new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(merged));
    }

    return next();
  };
}
