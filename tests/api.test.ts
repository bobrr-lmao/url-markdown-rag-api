import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index";
import type { Env } from "../src/types";

const TEST_SECRET = "super-secret-proxy-token-123";
const BASE_ENV: Env = {
  RAPIDAPI_PROXY_SECRET: TEST_SECRET,
  ALLOW_UNAUTHENTICATED_DEV: "false",
};

function authHeaders(secret = TEST_SECRET): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-rapidapi-proxy-secret": secret,
  };
}

describe("API routes & middleware", () => {
  it("GET /health is unauthenticated and returns service status", async () => {
    const app = createApp();
    const res = await app.request("/health", { method: "GET" }, {});
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      service: "url-markdown-rag-api",
      version: "1.0.0",
    });
  });

  it("fails closed (403) when RAPIDAPI_PROXY_SECRET is not configured", async () => {
    const app = createApp();
    const res = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html: "<h1>Hi</h1>" }),
      },
      { ALLOW_UNAUTHENTICATED_DEV: "false" },
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as { ok: boolean; error: { code: string }; requestId: string };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("AUTH_NOT_CONFIGURED");
    expect(json.requestId).toBeTruthy();
  });

  it("allows unauthenticated dev mode only when ALLOW_UNAUTHENTICATED_DEV=true", async () => {
    const app = createApp();
    const res = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html: "<h1>Dev</h1>" }),
      },
      { ALLOW_UNAUTHENTICATED_DEV: "true" },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; data: { markdown: string } };
    expect(json.ok).toBe(true);
    expect(json.data.markdown).toBe("# Dev");
  });

  it("returns 401 when X-RapidAPI-Proxy-Secret is missing and 403 when wrong", async () => {
    const app = createApp();

    const missing = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html: "<p>Hi</p>" }),
      },
      BASE_ENV,
    );
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("UNAUTHORIZED");

    const invalid = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: authHeaders("wrong-secret"),
        body: JSON.stringify({ html: "<p>Hi</p>" }),
      },
      BASE_ENV,
    );
    expect(invalid.status).toBe(403);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
  });

  it("returns 404 with uniform JSON error envelope for unknown routes", async () => {
    const app = createApp();
    const res = await app.request(
      "/v1/does-not-exist",
      { method: "GET", headers: authHeaders() },
      BASE_ENV,
    );
    expect(res.status).toBe(404);
    const json = (await res.json()) as { ok: boolean; error: { code: string }; requestId: string };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("NOT_FOUND");
    expect(json.requestId).toBeTruthy();
  });

  it("authenticates before buffering oversized request bodies", async () => {
    const app = createApp({ maxRequestBodyBytes: 50 });
    const res = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html: `<p>${"a".repeat(200)}</p>` }),
      },
      BASE_ENV,
    );
    expect(res.status).toBe(401);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 413 when raw POST body exceeds maxRequestBodyBytes", async () => {
    const app = createApp({ maxRequestBodyBytes: 100 });
    const res = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ html: `<p>${"a".repeat(200)}</p>` }),
      },
      BASE_ENV,
    );
    expect(res.status).toBe(413);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("returns 400 on invalid JSON and Zod validation errors", async () => {
    const app = createApp();
    const badJson = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: "{not-json",
      },
      BASE_ENV,
    );
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe("INVALID_JSON");

    const badSchema = await app.request(
      "/v1/html-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ html: "" }),
      },
      BASE_ENV,
    );
    expect(badSchema.status).toBe(400);
    expect(((await badSchema.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });

  it("POST /v1/url-to-markdown follows valid redirects and returns clean markdown", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://docs.example.com/final" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          `<html lang="en"><head><title>Final Page</title></head><body><h1>Hello World</h1><p>Visit <a href="/about">About</a>.</p></body></html>`,
          {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        ),
      );

    const app = createApp({ fetcher });
    const res = await app.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/start" }),
      },
      BASE_ENV,
    );

    expect(res.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const json = (await res.json()) as {
      ok: boolean;
      data: {
        url: string;
        finalUrl: string;
        title: string;
        language: string;
        markdown: string;
        fetchStatus: number;
      };
      meta: { requestId: string; durationMs: number };
    };
    expect(json.ok).toBe(true);
    expect(json.data.url).toBe("https://example.com/start");
    expect(json.data.finalUrl).toBe("https://docs.example.com/final");
    expect(json.data.title).toBe("Final Page");
    expect(json.data.language).toBe("en");
    expect(json.data.markdown).toContain("[About](https://docs.example.com/about)");
    expect(json.data.fetchStatus).toBe(200);
    expect(json.meta.requestId).toBeTruthy();
    expect(json.meta.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("POST /v1/url-to-markdown blocks redirect to private SSRF target", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );

    const app = createApp({ fetcher });
    const res = await app.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/redir" }),
      },
      BASE_ENV,
    );

    expect(res.status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("SSRF_BLOCKED");
  });

  it("POST /v1/url-to-markdown returns 502 on too many redirects and upstream errors", async () => {
    const loopFetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://example.com/loop" },
      }),
    );

    const appLoop = createApp({ fetcher: loopFetcher });
    const resLoop = await appLoop.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/loop" }),
      },
      BASE_ENV,
    );
    expect(resLoop.status).toBe(502);
    expect(((await resLoop.json()) as { error: { code: string } }).error.code).toBe("TOO_MANY_REDIRECTS");

    const errFetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Not Found", { status: 404 }),
    );
    const appErr = createApp({ fetcher: errFetcher });
    const resErr = await appErr.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/missing" }),
      },
      BASE_ENV,
    );
    expect(resErr.status).toBe(502);
    expect(((await resErr.json()) as { error: { code: string } }).error.code).toBe("UPSTREAM_HTTP_ERROR");
  });

  it("POST /v1/url-to-markdown returns 422 on unsupported content type", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("%PDF-1.4", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const app = createApp({ fetcher });
    const res = await app.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/doc.pdf" }),
      },
      BASE_ENV,
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("UNSUPPORTED_CONTENT_TYPE");
  });

  it("POST /v1/url-to-markdown returns 413 when upstream stream exceeds byte limit", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("x".repeat(600)));
            controller.enqueue(new TextEncoder().encode("y".repeat(600)));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "content-type": "text/html" },
        },
      ),
    );
    const app = createApp({ fetcher, maxResponseBodyBytes: 1000 });
    const res = await app.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/big" }),
      },
      BASE_ENV,
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("RESPONSE_TOO_LARGE");
  });

  it("POST /v1/url-to-markdown returns 504 on upstream timeout", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_, reject) => {
          const signal = init?.signal;
          if (signal) {
            signal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        }),
    );

    const app = createApp({ fetcher });
    const res = await app.request(
      "/v1/url-to-markdown",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/slow", timeoutMs: 500 }),
      },
      BASE_ENV,
    );
    expect(res.status).toBe(504);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("UPSTREAM_TIMEOUT");
  });

  it("POST /v1/markdown-chunker supports markdown, html, and url sources and validates exclusivity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("<h1>Fetched</h1><p>Content from URL.</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const app = createApp({ fetcher });

    // Exactly one source validation
    const zeroSources = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ maxTokensPerChunk: 200 }),
      },
      BASE_ENV,
    );
    expect(zeroSources.status).toBe(400);

    const twoSources = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ markdown: "# A", html: "<h1>A</h1>" }),
      },
      BASE_ENV,
    );
    expect(twoSources.status).toBe(400);

    const badOverlap = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ markdown: "# A", maxTokensPerChunk: 100, overlapTokens: 100 }),
      },
      BASE_ENV,
    );
    expect(badOverlap.status).toBe(400);

    // Markdown source
    const mdRes = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          markdown: "# Intro\n\nHello.\n\n## Next\n\nWorld.",
          maxTokensPerChunk: 512,
          overlapTokens: 32,
          splitBy: "heading",
        }),
      },
      BASE_ENV,
    );
    expect(mdRes.status).toBe(200);
    const mdJson = (await mdRes.json()) as {
      data: { totalChunks: number; sourceType: string; chunks: Array<{ headingPath: string[] }> };
    };
    expect(mdJson.data.sourceType).toBe("markdown");
    expect(mdJson.data.totalChunks).toBe(2);
    expect(mdJson.data.chunks[1]?.headingPath).toEqual(["Intro", "Next"]);

    // HTML source
    const htmlRes = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ html: "<h1>Title</h1><p>Body text.</p>" }),
      },
      BASE_ENV,
    );
    expect(htmlRes.status).toBe(200);
    expect(((await htmlRes.json()) as { data: { sourceType: string } }).data.sourceType).toBe("html");

    // URL source
    const urlRes = await app.request(
      "/v1/markdown-chunker",
      {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ url: "https://example.com/article" }),
      },
      BASE_ENV,
    );
    expect(urlRes.status).toBe(200);
    expect(((await urlRes.json()) as { data: { sourceType: string } }).data.sourceType).toBe("url");
  });
});
