import { Hono } from "hono";
import type { AppEnv, AppOptions } from "../types";
import { jsonSuccess } from "../lib/errors";
import { parseJsonBody } from "../lib/validate";
import { safeFetchText } from "../lib/fetcher";
import { stripWithHTMLRewriter } from "../lib/rewriter";
import { convertHtmlToMarkdown } from "../lib/html-to-markdown";
import { chunkMarkdown } from "../lib/chunker";
import { markdownChunkerSchema } from "../schemas/requests";

export function createMarkdownChunkerRoute(options: AppOptions = {}) {
  const router = new Hono<AppEnv>();

  router.post("/markdown-chunker", async (c) => {
    const input = await parseJsonBody(c, markdownChunkerSchema);

    let markdown = "";
    let sourceType: "url" | "html" | "markdown";

    if (input.url !== undefined) {
      sourceType = "url";
      const fetched = await safeFetchText(input.url, {
        maxBytes: options.maxResponseBodyBytes,
        fetcher: options.fetcher,
      });
      const preprocessed = await stripWithHTMLRewriter(fetched.body, {
        stripBoilerplate: input.stripBoilerplate,
        stripSelectors: [],
      });
      const converted = convertHtmlToMarkdown(preprocessed, {
        baseUrl: fetched.finalUrl,
        stripBoilerplate: input.stripBoilerplate,
        includeLinks: input.includeLinks,
        includeImages: input.includeImages,
        preserveTables: true,
      });
      markdown = converted.markdown;
    } else if (input.html !== undefined) {
      sourceType = "html";
      const preprocessed = await stripWithHTMLRewriter(input.html, {
        stripBoilerplate: input.stripBoilerplate,
        stripSelectors: [],
      });
      const converted = convertHtmlToMarkdown(preprocessed, {
        stripBoilerplate: input.stripBoilerplate,
        includeLinks: input.includeLinks,
        includeImages: input.includeImages,
        preserveTables: true,
      });
      markdown = converted.markdown;
    } else {
      sourceType = "markdown";
      markdown = input.markdown ?? "";
    }

    const result = chunkMarkdown(markdown, {
      maxTokensPerChunk: input.maxTokensPerChunk,
      overlapTokens: input.overlapTokens,
      splitBy: input.splitBy,
    });

    return jsonSuccess(c, {
      chunks: result.chunks,
      totalChunks: result.totalChunks,
      totalEstimatedTokens: result.totalEstimatedTokens,
      sourceType,
    });
  });

  return router;
}
