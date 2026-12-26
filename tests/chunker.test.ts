import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../src/lib/chunker";

describe("chunkMarkdown", () => {
  it("returns empty result for empty markdown", () => {
    const res = chunkMarkdown("   \n\n  ");
    expect(res).toEqual({
      chunks: [],
      totalChunks: 0,
      totalEstimatedTokens: 0,
    });
  });

  it("preserves headingPath breadcrumbs in heading split mode", () => {
    const md = [
      "# Guide",
      "Intro paragraph.",
      "## Setup",
      "Install dependencies.",
      "### Environment",
      "Set API keys.",
      "## Usage",
      "Send a POST request.",
    ].join("\n\n");

    const res = chunkMarkdown(md, {
      splitBy: "heading",
      maxTokensPerChunk: 512,
      overlapTokens: 32,
    });

    expect(res.totalChunks).toBe(4);
    expect(res.chunks[0]?.headingPath).toEqual(["Guide"]);
    expect(res.chunks[1]?.headingPath).toEqual(["Guide", "Setup"]);
    expect(res.chunks[2]?.headingPath).toEqual(["Guide", "Setup", "Environment"]);
    expect(res.chunks[3]?.headingPath).toEqual(["Guide", "Usage"]);
    expect(res.chunks.every((c, idx) => c.index === idx)).toBe(true);
    expect(res.totalEstimatedTokens).toBe(
      res.chunks.reduce((sum, c) => sum + c.estimatedTokens, 0),
    );
  });

  it("avoids splitting inside fenced code blocks", () => {
    const codeBlock = [
      "```typescript",
      ...Array.from({ length: 20 }, (_, i) => `const value${i} = ${i} * 2; // line ${i}`),
      "```",
    ].join("\n");

    const md = `# Code Example\n\nIntro text.\n\n${codeBlock}\n\nOutro text.`;
    const res = chunkMarkdown(md, {
      splitBy: "heading",
      maxTokensPerChunk: 80,
      overlapTokens: 16,
    });

    const codeChunk = res.chunks.find((c) => c.content.includes("```typescript"));
    expect(codeChunk).toBeDefined();
    expect(codeChunk!.content.startsWith("```typescript")).toBe(true);
    expect(codeChunk!.content.endsWith("```")).toBe(true);
    expect(codeChunk!.content).toContain("const value19 = 19 * 2;");
  });

  it("supports paragraph splitting with overlap across chunks", () => {
    const paras = Array.from(
      { length: 6 },
      (_, i) => `Paragraph ${i}: ${"token ".repeat(25).trim()}.`,
    ).join("\n\n");

    const res = chunkMarkdown(paras, {
      splitBy: "paragraph",
      maxTokensPerChunk: 80,
      overlapTokens: 20,
    });

    expect(res.totalChunks).toBeGreaterThan(2);
    // Subsequent chunks should include overlap text or stay cleanly bounded
    expect(res.chunks.every((c) => c.charCount === c.content.length)).toBe(true);
    expect(res.chunks.every((c) => c.estimatedTokens <= 80)).toBe(true);
  });

  it("falls back gracefully on a single oversized paragraph with real overlap", () => {
    const giant = Array.from(
      { length: 60 },
      (_, i) => `Sentence number ${i} carries important documentation details.`,
    ).join(" ");

    const res = chunkMarkdown(giant, {
      splitBy: "paragraph",
      maxTokensPerChunk: 100,
      overlapTokens: 15,
    });

    expect(res.totalChunks).toBeGreaterThan(3);
    expect(res.chunks.every((c) => c.estimatedTokens <= 100)).toBe(true);

    // Verify consecutive chunks actually share overlapping text
    for (let i = 1; i < res.chunks.length; i++) {
      const prev = res.chunks[i - 1]!.content;
      const curr = res.chunks[i]!.content;
      const parts = curr.split("\n\n");
      expect(parts.length).toBeGreaterThanOrEqual(2);
      const overlapPrefix = parts[0]!;
      expect(overlapPrefix.length).toBeGreaterThan(10);
      expect(prev.endsWith(overlapPrefix)).toBe(true);
    }
  });
});
