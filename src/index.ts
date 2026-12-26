import { Hono } from "hono";
import { DEFAULT_MAX_BODY_BYTES, type AppEnv, type AppOptions } from "./types";
import { ApiError, jsonError } from "./lib/errors";
import {
  bodySizeLimitMiddleware,
  requestContextMiddleware,
} from "./middleware/request-context";
import { rapidApiAuthMiddleware } from "./middleware/auth";
import { createHealthRoute } from "./routes/health";
import { createUrlToMarkdownRoute } from "./routes/url-to-markdown";
import { createHtmlToMarkdownRoute } from "./routes/html-to-markdown";
import { createMarkdownChunkerRoute } from "./routes/markdown-chunker";

export function createApp(options: AppOptions = {}) {
  const app = new Hono<AppEnv>();
  const maxRequestBodyBytes = options.maxRequestBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  // Global request tracking
  app.use("*", requestContextMiddleware());

  // Unauthenticated health probe
  app.route("/", createHealthRoute());

  // Protected /v1/* API routes (authenticate BEFORE buffering request body)
  const v1 = new Hono<AppEnv>();
  v1.use("*", rapidApiAuthMiddleware());
  v1.use("*", bodySizeLimitMiddleware(maxRequestBodyBytes));
  v1.route("/", createUrlToMarkdownRoute(options));
  v1.route("/", createHtmlToMarkdownRoute());
  v1.route("/", createMarkdownChunkerRoute(options));
  app.route("/v1", v1);

  // Uniform 404 handler
  app.notFound((c) => {
    return jsonError(
      c,
      404,
      "NOT_FOUND",
      `Route ${c.req.method} ${c.req.path} was not found.`,
    );
  });

  // Uniform error handler
  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return jsonError(c, err.status, err.code, err.message, err.details);
    }
    return jsonError(
      c,
      500,
      "INTERNAL_ERROR",
      "An unexpected internal error occurred.",
    );
  });

  return app;
}

const app = createApp();
export default app;
