import { Hono } from "hono";
import type { AppEnv } from "../types";
import { jsonSuccess } from "../lib/errors";
import { parseJsonBody } from "../lib/validate";
import { stripWithHTMLRewriter } from "../lib/rewriter";
import { convertHtmlToMarkdown } from "../lib/html-to-markdown";
import { htmlToMarkdownSchema } from "../schemas/requests";

export function createHtmlToMarkdownRoute() {
  const router = new Hono<AppEnv>();

  router.post("/html-to-markdown", async (c) => {
    const input = await parseJsonBody(c, htmlToMarkdownSchema);

    const preprocessedHtml = await stripWithHTMLRewriter(input.html, {
      stripBoilerplate: input.stripBoilerplate,
      stripSelectors: input.stripSelectors,
    });

    const converted = convertHtmlToMarkdown(preprocessedHtml, {
      baseUrl: input.baseUrl,
      stripBoilerplate: input.stripBoilerplate,
      includeLinks: input.includeLinks,
      includeImages: input.includeImages,
      preserveTables: input.preserveTables,
      stripSelectors: input.stripSelectors,
      maxChars: input.maxChars,
    });

    return jsonSuccess(c, {
      title: converted.title,
      canonicalUrl: converted.canonicalUrl,
      language: converted.language,
      markdown: converted.markdown,
      headings: converted.headings,
      links: converted.links,
      wordCount: converted.wordCount,
      estimatedTokens: converted.estimatedTokens,
      truncated: converted.truncated,
    });
  });

  return router;
}
