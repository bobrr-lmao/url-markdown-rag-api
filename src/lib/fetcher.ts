import {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_BODY_BYTES,
  MAX_FETCH_TIMEOUT_MS,
  MAX_REDIRECT_HOPS,
  type FetcherFn,
} from "../types";
import { ApiError } from "./errors";
import { validatePublicUrl } from "./ssrf";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const ALLOWED_CONTENT_TYPE_PREFIXES = [
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/markdown",
  "application/xml",
  "text/xml",
];

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  fetcher?: FetcherFn;
}

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
}

function isAllowedContentType(rawContentType: string): boolean {
  if (!rawContentType) return true; // Missing content-type is treated cautiously as text/html
  const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mediaType) return true;
  return ALLOWED_CONTENT_TYPE_PREFIXES.some((prefix) => mediaType === prefix || mediaType.startsWith(prefix));
}

async function readBodyWithByteLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new ApiError(
        413,
        "RESPONSE_TOO_LARGE",
        `Upstream response Content-Length (${declaredLength} bytes) exceeds maximum allowed ${maxBytes} bytes.`,
      );
    }
  }

  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new ApiError(
        413,
        "RESPONSE_TOO_LARGE",
        `Upstream response exceeds maximum allowed ${maxBytes} bytes.`,
      );
    }
    return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(buf);
  }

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
          // Ignore cancel errors on already-aborted streams.
        }
        throw new ApiError(
          413,
          "RESPONSE_TOO_LARGE",
          `Upstream response exceeded maximum allowed size of ${maxBytes} bytes.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released.
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(merged);
}

export async function safeFetchText(
  initialUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const fetcher: FetcherFn = options.fetcher ?? ((url, init) => fetch(url, init));
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECT_HOPS;
  const timeoutMs = Math.min(
    Math.max(100, options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS),
    MAX_FETCH_TIMEOUT_MS,
  );

  let currentUrl = validatePublicUrl(initialUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error("Request timeout"));
  }, timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      let response: Response;
      try {
        response = await fetcher(currentUrl.toString(), {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            Accept: "text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.1",
            "User-Agent": "URLMarkdownRAGBot/1.0 (+https://github.com/bobrr-lmao/url-markdown-rag-api)",
          },
        });
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          throw new ApiError(
            504,
            "UPSTREAM_TIMEOUT",
            `Upstream request timed out after ${timeoutMs}ms.`,
          );
        }
        throw new ApiError(
          502,
          "UPSTREAM_FETCH_FAILED",
          `Failed to fetch upstream URL: ${err instanceof Error ? err.message : "unknown error"}`,
        );
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        if (hop >= maxRedirects) {
          throw new ApiError(
            502,
            "TOO_MANY_REDIRECTS",
            `Upstream exceeded maximum redirect limit (${maxRedirects}).`,
          );
        }
        const location = response.headers.get("location");
        if (!location) {
          throw new ApiError(
            502,
            "INVALID_REDIRECT",
            `Upstream returned HTTP ${response.status} without a Location header.`,
          );
        }
        let resolvedNext: string;
        try {
          resolvedNext = new URL(location, currentUrl).toString();
        } catch {
          throw new ApiError(502, "INVALID_REDIRECT", "Upstream returned an invalid redirect Location URL.");
        }
        // Re-validate every redirect target against SSRF policy before issuing the next request.
        currentUrl = validatePublicUrl(resolvedNext);
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        throw new ApiError(
          502,
          "UPSTREAM_HTTP_ERROR",
          `Upstream server returned HTTP ${response.status}.`,
          { upstreamStatus: response.status, finalUrl: currentUrl.toString() },
        );
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!isAllowedContentType(contentType)) {
        await response.body?.cancel().catch(() => {});
        throw new ApiError(
          422,
          "UNSUPPORTED_CONTENT_TYPE",
          `Unsupported content type "${contentType}". Expected HTML or text content.`,
          { contentType },
        );
      }

      let body: string;
      try {
        body = await readBodyWithByteLimit(response, maxBytes);
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          throw new ApiError(
            504,
            "UPSTREAM_TIMEOUT",
            `Upstream response timed out after ${timeoutMs}ms.`,
          );
        }
        throw new ApiError(502, "UPSTREAM_READ_FAILED", "Failed to read upstream response body.");
      }

      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        contentType: contentType || "text/html",
        body,
      };
    }

    throw new ApiError(502, "TOO_MANY_REDIRECTS", `Upstream exceeded maximum redirect limit (${maxRedirects}).`);
  } finally {
    clearTimeout(timer);
  }
}
