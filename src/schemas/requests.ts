import { z } from "zod";
import { DEFAULT_FETCH_TIMEOUT_MS, MAX_FETCH_TIMEOUT_MS } from "../types";

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, "URL is required")
  .max(2048, "URL exceeds maximum length of 2048 characters")
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "URL must be a valid http:// or https:// URL" },
  );

const stripSelectorsSchema = z
  .array(z.string().trim().min(1).max(128))
  .max(25, "Maximum 25 custom stripSelectors allowed")
  .optional()
  .default([]);

export const urlToMarkdownSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "url is required")
    .max(2048, "url exceeds maximum length of 2048 characters"),
  includeLinks: z.boolean().optional().default(true),
  includeImages: z.boolean().optional().default(false),
  stripBoilerplate: z.boolean().optional().default(true),
  stripSelectors: stripSelectorsSchema,
  preserveTables: z.boolean().optional().default(true),
  maxChars: z.number().int().min(100).max(500_000).optional(),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(MAX_FETCH_TIMEOUT_MS)
    .optional()
    .default(DEFAULT_FETCH_TIMEOUT_MS),
});

export const htmlToMarkdownSchema = z.object({
  html: z.string().min(1, "html must be a non-empty string"),
  baseUrl: httpUrlSchema.optional(),
  stripBoilerplate: z.boolean().optional().default(true),
  includeLinks: z.boolean().optional().default(true),
  includeImages: z.boolean().optional().default(false),
  preserveTables: z.boolean().optional().default(true),
  stripSelectors: stripSelectorsSchema,
  maxChars: z.number().int().min(100).max(500_000).optional(),
});

export const markdownChunkerSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    html: z.string().min(1).optional(),
    markdown: z.string().min(1).optional(),
    maxTokensPerChunk: z.number().int().min(50).max(8192).optional().default(512),
    overlapTokens: z.number().int().min(0).max(8191).optional().default(64),
    splitBy: z.enum(["heading", "paragraph"]).optional().default("heading"),
    includeLinks: z.boolean().optional().default(true),
    includeImages: z.boolean().optional().default(false),
    stripBoilerplate: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    const provided = [data.url, data.html, data.markdown].filter(
      (v) => v !== undefined,
    ).length;

    if (provided !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Exactly one of 'url', 'html', or 'markdown' must be provided.",
        path: ["source"],
      });
    }

    if (data.overlapTokens >= data.maxTokensPerChunk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "overlapTokens must be strictly less than maxTokensPerChunk.",
        path: ["overlapTokens"],
      });
    }
  });

export type UrlToMarkdownInput = z.infer<typeof urlToMarkdownSchema>;
export type HtmlToMarkdownInput = z.infer<typeof htmlToMarkdownSchema>;
export type MarkdownChunkerInput = z.infer<typeof markdownChunkerSchema>;
