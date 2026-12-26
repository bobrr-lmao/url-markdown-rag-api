import { Hono } from "hono";
import type { AppEnv, AppOptions } from "../types";
import { jsonSuccess } from "../lib/errors";
import { parseJsonBody } from "../lib/validate";
import { safeFetchText } from "../lib/fetcher";
import { stripWithHTMLRewriter } from "../lib/rewriter";
import { convertHtmlToMarkdown } from "../lib/html-to-markdown";
import { urlToMarkdownSchema } from "../schemas/requests";

export function createUrlToMarkdownRoute(options: AppOptions = {}) {
  const router = new Hono<AppEnv>();

  router.post("/url-to-markdown", async (c) => {
    const input = await parseJsonBody(c, urlToMarkdownSchema);

    const fetched = await safeFetchText(input.url, {
      timeoutMs: input.timeoutMs,
      maxBytes: options.maxResponseBodyBytes,
      fetcher: options.fetcher,
    });

    const preprocessedHtml = await stripWithHTMLRewriter(fetched.body, {
      stripBoilerplate: input.stripBoilerplate,
      stripSelectors: input.stripSelectors,
    });

    const converted = convertHtmlToMarkdown(preprocessedHtml, {
      baseUrl: fetched.finalUrl,
      stripBoilerplate: input.stripBoilerplate,
      includeLinks: input.includeLinks,
      includeImages: input.includeImages,
      preserveTables: input.preserveTables,
      stripSelectors: input.stripSelectors,
      maxChars: input.maxChars,
    });

    return jsonSuccess(c, {
      url: input.url,
      finalUrl: fetched.finalUrl,
      title: converted.title,
      canonicalUrl: converted.canonicalUrl,
      language: converted.language,
      markdown: converted.markdown,
      wordCount: converted.wordCount,
      estimatedTokens: converted.estimatedTokens,
      fetchStatus: fetched.status,
      contentType: fetched.contentType,
      truncated: converted.truncated,
    });
  });

  return router;
}
