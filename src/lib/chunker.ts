import { estimateTokens } from "./metrics";

export interface ChunkOptions {
  maxTokensPerChunk?: number;
  overlapTokens?: number;
  splitBy?: "heading" | "paragraph";
}

export interface MarkdownChunk {
  index: number;
  headingPath: string[];
  content: string;
  charCount: number;
  estimatedTokens: number;
}

export interface ChunkResult {
  chunks: MarkdownChunk[];
  totalChunks: number;
  totalEstimatedTokens: number;
}

interface MarkdownBlock {
  type: "heading" | "paragraph" | "code";
  headingLevel?: number;
  headingText?: string;
  headingPath: string[];
  text: string;
  tokens: number;
}

const HEADING_LINE_RE = /^(#{1,6})\s+(.*?)\s*#*$/;
const FENCE_LINE_RE = /^(`{3,}|~{3,})/;

/**
 * Splits Markdown into atomic logical blocks while keeping fenced code blocks intact
 * and tracking the active heading breadcrumb path.
 */
function parseBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];

  let i = 0;
  const currentPath = (): string[] => headingStack.map((h) => h.text);

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Skip blank lines between blocks
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block: keep completely intact as a single block
    const fenceMatch = FENCE_LINE_RE.exec(line.trimStart());
    if (fenceMatch && fenceMatch[1]) {
      const markerChar = fenceMatch[1][0]!;
      const markerLen = fenceMatch[1].length;
      const codeLines: string[] = [line];
      i++;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        codeLines.push(nextLine);
        const trimmed = nextLine.trimStart();
        if (
          trimmed.startsWith(markerChar.repeat(markerLen)) &&
          trimmed.slice(markerLen).replace(new RegExp(`^${markerChar}*`), "").trim() === ""
        ) {
          i++;
          break;
        }
        i++;
      }
      const text = codeLines.join("\n").trim();
      blocks.push({
        type: "code",
        headingPath: currentPath(),
        text,
        tokens: estimateTokens(text),
      });
      continue;
    }

    // ATX heading line (# .. ######)
    const headingMatch = HEADING_LINE_RE.exec(line.trim());
    if (headingMatch && headingMatch[1] && headingMatch[2] !== undefined) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      if (text) {
        headingStack.push({ level, text });
      }
      blocks.push({
        type: "heading",
        headingLevel: level,
        headingText: text,
        headingPath: currentPath(),
        text: line.trim(),
        tokens: estimateTokens(line.trim()),
      });
      i++;
      continue;
    }

    // Regular paragraph / list / blockquote / table block (collect until blank line, heading, or fence)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const nextLine = lines[i] ?? "";
      if (!nextLine.trim()) {
        i++;
        break;
      }
      if (FENCE_LINE_RE.test(nextLine.trimStart()) || HEADING_LINE_RE.test(nextLine.trim())) {
        break;
      }
      paraLines.push(nextLine);
      i++;
    }
    const text = paraLines.join("\n").trim();
    if (text) {
      blocks.push({
        type: "paragraph",
        headingPath: currentPath(),
        text,
        tokens: estimateTokens(text),
      });
    }
  }

  return blocks;
}

/**
 * Splits an oversized plain text block into pieces bounded by `maxChars`
 * preferring sentence/newline/word boundaries.
 */
function splitOversizedText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];

  const pieces: string[] = [];
  let start = 0;

  while (start < text.length) {
    if (start + maxChars >= text.length) {
      const tail = text.slice(start).trim();
      if (tail) pieces.push(tail);
      break;
    }

    const windowEnd = start + maxChars;
    const window = text.slice(start, windowEnd);

    // Prefer splitting at newline, sentence boundary, or whitespace
    let splitIdx = -1;
    const nlIdx = window.lastIndexOf("\n");
    if (nlIdx > maxChars * 0.4) {
      splitIdx = start + nlIdx + 1;
    } else {
      const sentenceMatch = Math.max(
        window.lastIndexOf(". "),
        window.lastIndexOf("! "),
        window.lastIndexOf("? "),
      );
      if (sentenceMatch > maxChars * 0.4) {
        splitIdx = start + sentenceMatch + 2;
      } else {
        const spaceIdx = window.lastIndexOf(" ");
        if (spaceIdx > maxChars * 0.3) {
          splitIdx = start + spaceIdx + 1;
        }
      }
    }

    if (splitIdx <= start) {
      splitIdx = windowEnd;
    }

    const piece = text.slice(start, splitIdx).trim();
    if (piece) pieces.push(piece);
    start = splitIdx;
  }

  return pieces;
}

function takeTailForOverlap(text: string, overlapTokens: number): string {
  if (overlapTokens <= 0 || !text) return "";
  const maxOverlapChars = overlapTokens * 4;
  if (text.length <= maxOverlapChars) return text.trim();

  let slice = text.slice(text.length - maxOverlapChars);
  // Snap forward to a word or newline boundary so we don't slice mid-word
  const firstBreak = slice.search(/[\s\n]/);
  if (firstBreak > 0 && firstBreak < slice.length * 0.5) {
    slice = slice.slice(firstBreak + 1);
  }
  return slice.trim();
}

/**
 * Splits Markdown content into RAG-ready chunks with heading breadcrumbs,
 * code-fence preservation, and configurable token overlap.
 */
export function chunkMarkdown(
  markdown: string,
  options: ChunkOptions = {},
): ChunkResult {
  const maxTokens = options.maxTokensPerChunk ?? 512;
  const overlapTokens = Math.min(options.overlapTokens ?? 64, maxTokens - 1);
  const splitBy = options.splitBy ?? "heading";
  const maxChars = maxTokens * 4;

  const trimmed = markdown.trim();
  if (!trimmed) {
    return {
      chunks: [],
      totalChunks: 0,
      totalEstimatedTokens: 0,
    };
  }

  const blocks = parseBlocks(trimmed);
  const rawChunks: Array<{ headingPath: string[]; content: string }> = [];

  if (splitBy === "heading") {
    // Group blocks into sections delimited by headings
    interface Section {
      headingPath: string[];
      blocks: MarkdownBlock[];
    }
    const sections: Section[] = [];
    let currentSection: Section | null = null;

    for (const block of blocks) {
      if (block.type === "heading") {
        if (currentSection && currentSection.blocks.length > 0) {
          sections.push(currentSection);
        }
        currentSection = {
          headingPath: block.headingPath,
          blocks: [block],
        };
      } else {
        if (!currentSection) {
          currentSection = {
            headingPath: block.headingPath,
            blocks: [],
          };
        }
        currentSection.blocks.push(block);
      }
    }
    if (currentSection && currentSection.blocks.length > 0) {
      sections.push(currentSection);
    }

    // Pack adjacent small sections or split large sections while preserving headingPath & code fences
    for (const section of sections) {
      const sectionText = section.blocks.map((b) => b.text).join("\n\n").trim();
      if (!sectionText) continue;

      if (estimateTokens(sectionText) <= maxTokens) {
        // Merge with previous chunk only if same parent heading path? No — keeping heading boundaries
        // clean gives much better retrieval precision for heading-mode RAG chunking.
        rawChunks.push({ headingPath: section.headingPath, content: sectionText });
      } else {
        packBlocksIntoChunks(section.blocks, section.headingPath, maxTokens, maxChars, overlapTokens, rawChunks);
      }
    }
  } else {
    // Paragraph mode: greedily pack blocks across sections up to maxTokens, preserving code fences
    packBlocksIntoChunks(blocks, [], maxTokens, maxChars, overlapTokens, rawChunks);
  }

  const chunks: MarkdownChunk[] = rawChunks
    .map((c) => c.content.trim())
    .map((content, idx) => ({
      index: idx,
      headingPath: rawChunks[idx]?.headingPath ?? [],
      content,
      charCount: content.length,
      estimatedTokens: estimateTokens(content),
    }))
    .filter((c) => c.content.length > 0)
    .map((c, idx) => ({ ...c, index: idx }));

  const totalEstimatedTokens = chunks.reduce((sum, c) => sum + c.estimatedTokens, 0);

  return {
    chunks,
    totalChunks: chunks.length,
    totalEstimatedTokens,
  };
}

function packBlocksIntoChunks(
  blocks: MarkdownBlock[],
  fallbackPath: string[],
  maxTokens: number,
  maxChars: number,
  overlapTokens: number,
  output: Array<{ headingPath: string[]; content: string }>,
): void {
  let bufferParts: string[] = [];
  let bufferHeadingPath: string[] = fallbackPath;
  let bufferTokens = 0;

  const flush = (withOverlap: boolean): string => {
    const content = bufferParts.join("\n\n").trim();
    if (content) {
      output.push({ headingPath: bufferHeadingPath, content });
    }
    const overlap = withOverlap ? takeTailForOverlap(content, overlapTokens) : "";
    bufferParts = [];
    bufferTokens = 0;
    return overlap;
  };

  for (const block of blocks) {
    const blockHeadingPath = block.headingPath.length > 0 ? block.headingPath : fallbackPath;

    // Handle single block larger than maxTokens
    if (block.tokens > maxTokens) {
      // Flush current buffer first so code blocks / oversized paragraphs start cleanly
      const pendingOverlap = bufferParts.length > 0 ? flush(false) : "";
      void pendingOverlap;

      if (block.type === "code") {
        // Never break a fenced code block unless it's absurdly large? Prompt says "avoiding splitting inside fenced code blocks when possible"
        // Keep intact as its own chunk so syntax & fence stay valid.
        output.push({ headingPath: blockHeadingPath, content: block.text });
        continue;
      }

      // Oversized prose paragraph: reserve budget for overlap so consecutive chunks share context
      const overlapBudgetChars = overlapTokens > 0
        ? Math.min(overlapTokens * 4, Math.floor(maxChars * 0.4))
        : 0;
      const effectiveOverlapTokens = Math.floor(overlapBudgetChars / 4);
      const pieceMaxChars = overlapBudgetChars > 0
        ? Math.max(40, maxChars - overlapBudgetChars - 2)
        : maxChars;

      const pieces = splitOversizedText(block.text, pieceMaxChars);
      let prevTail = "";
      for (const piece of pieces) {
        const pieceWithOverlap = prevTail
          ? `${prevTail}\n\n${piece}`
          : piece;
        const finalText =
          estimateTokens(pieceWithOverlap) <= maxTokens ? pieceWithOverlap : piece;
        output.push({ headingPath: blockHeadingPath, content: finalText.trim() });
        prevTail = takeTailForOverlap(piece, effectiveOverlapTokens);
      }
      bufferHeadingPath = blockHeadingPath;
      continue;
    }

    const separatorTokens = bufferParts.length > 0 ? 1 : 0;
    if (bufferParts.length > 0 && bufferTokens + separatorTokens + block.tokens > maxTokens) {
      const overlap = flush(true);
      bufferHeadingPath = blockHeadingPath;
      if (overlap && estimateTokens(overlap) + block.tokens + 1 <= maxTokens) {
        bufferParts.push(overlap);
        bufferTokens = estimateTokens(overlap);
      }
    }

    if (bufferParts.length === 0) {
      bufferHeadingPath = blockHeadingPath;
    }
    bufferParts.push(block.text);
    bufferTokens += block.tokens + separatorTokens;
  }

  if (bufferParts.length > 0) {
    flush(false);
  }
}
