import { decodeHtmlEntities } from "./entities";
import { countWords, estimateTokens } from "./metrics";

export interface ConvertHtmlOptions {
  baseUrl?: string;
  stripBoilerplate?: boolean;
  includeLinks?: boolean;
  includeImages?: boolean;
  preserveTables?: boolean;
  stripSelectors?: string[];
  maxChars?: number;
}

export interface HeadingEntry {
  level: number;
  text: string;
}

export interface LinkEntry {
  text: string;
  href: string;
}

export interface ConvertHtmlResult {
  title: string;
  canonicalUrl: string | null;
  language: string | null;
  markdown: string;
  headings: HeadingEntry[];
  links: LinkEntry[];
  wordCount: number;
  estimatedTokens: number;
  truncated: boolean;
}

interface ParsedSelector {
  tag?: string;
  id?: string;
  classes: string[];
  attr?: { name: string; value?: string };
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const ALWAYS_SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "title",
]);

const BOILERPLATE_TAGS = new Set([
  "svg",
  "iframe",
  "canvas",
  "nav",
  "footer",
  "aside",
  "object",
  "embed",
  "form",
]);

const BOILERPLATE_ROLES = new Set([
  "banner",
  "navigation",
  "contentinfo",
  "dialog",
  "complementary",
]);

const BOILERPLATE_TOKEN_RE = /(?:^|[-_\s])(cookie|consent|gdpr|newsletter|popup|paywall|banner|ad-banner|advert|sidebar|social-share|share-buttons|breadcrumb)(?:[-_\s]|$)/i;

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "xmp"]);

function parseSimpleSelector(raw: string): ParsedSelector | null {
  let s = raw.trim();
  if (!s) return null;

  const result: ParsedSelector = { classes: [] };

  // Extract attribute selector(s) like [data-test='x'] or [aria-hidden="true"] or [hidden]
  const attrRe = /\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  s = s.replace(attrRe, (_, name: string, dq?: string, sq?: string, uq?: string) => {
    const val = dq ?? sq ?? uq?.trim();
    result.attr = { name: name.toLowerCase(), value: val };
    return "";
  });

  // Extract #id
  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(s);
  if (idMatch && idMatch[1]) {
    result.id = idMatch[1].toLowerCase();
    s = s.replace(idMatch[0], "");
  }

  // Extract .class tokens
  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  let cm: RegExpExecArray | null;
  while ((cm = classRe.exec(s)) !== null) {
    if (cm[1]) result.classes.push(cm[1].toLowerCase());
  }
  s = s.replace(classRe, "").trim();

  // Remaining part is tag name
  if (s) {
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(s)) return null;
    result.tag = s.toLowerCase();
  }

  if (!result.tag && !result.id && result.classes.length === 0 && !result.attr) {
    return null;
  }
  return result;
}

function matchesSelector(
  sel: ParsedSelector,
  tag: string,
  attrs: Record<string, string>,
): boolean {
  if (sel.tag && sel.tag !== tag) return false;
  if (sel.id) {
    const idVal = (attrs["id"] ?? "").toLowerCase();
    if (idVal !== sel.id) return false;
  }
  if (sel.classes.length > 0) {
    const classSet = new Set(
      (attrs["class"] ?? "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    );
    for (const cls of sel.classes) {
      if (!classSet.has(cls)) return false;
    }
  }
  if (sel.attr) {
    const present = Object.prototype.hasOwnProperty.call(attrs, sel.attr.name);
    if (!present) return false;
    if (sel.attr.value !== undefined) {
      if ((attrs[sel.attr.name] ?? "").toLowerCase() !== sel.attr.value.toLowerCase()) {
        return false;
      }
    }
  }
  return true;
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

function resolveUrl(rawHref: string, baseUrl?: string): string {
  const trimmed = rawHref.trim();
  if (!trimmed) return "";
  // Drop dangerous javascript:/vbscript: links
  if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
    return "";
  }
  if (trimmed.startsWith("#") || /^mailto:/i.test(trimmed) || /^tel:/i.test(trimmed)) {
    return trimmed;
  }
  if (!baseUrl) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function extractLanguageFromClass(classAttr: string | undefined): string {
  if (!classAttr) return "";
  const match = /(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+#.-]+)/i.exec(classAttr);
  return match && match[1] ? match[1].toLowerCase() : "";
}

function escapeTableCell(cell: string): string {
  return cell
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function isBoilerplateElement(tag: string, attrs: Record<string, string>): boolean {
  if (BOILERPLATE_TAGS.has(tag)) return true;

  const role = (attrs["role"] ?? "").toLowerCase().trim();
  if (role && BOILERPLATE_ROLES.has(role)) return true;

  if ((attrs["aria-hidden"] ?? "").toLowerCase() === "true") return true;
  if (Object.prototype.hasOwnProperty.call(attrs, "hidden")) return true;

  const idAndClass = `${attrs["id"] ?? ""} ${attrs["class"] ?? ""}`;
  if (idAndClass.trim() && BOILERPLATE_TOKEN_RE.test(idAndClass)) {
    return true;
  }
  return false;
}

interface ListFrame {
  type: "ul" | "ol";
  index: number;
  start: number;
}

interface LinkFrame {
  href: string;
  startPos: number;
  inTableCell: boolean;
  hasInnerContent: boolean;
  textBuf: string;
}

interface HeadingFrame {
  level: number;
  textBuf: string;
}

interface TableCell {
  isHeader: boolean;
  text: string;
}

interface TableFrame {
  rows: TableCell[][];
  currentRow: TableCell[] | null;
  currentCell: TableCell | null;
  inHead: boolean;
}

interface SkipFrame {
  tag: string;
  depth: number;
}

/**
 * Pure TypeScript streaming HTML tokenizer & Markdown converter.
 * Zero DOM dependencies; safe and fast on Cloudflare Workers Free Tier (<10ms CPU).
 */
export function convertHtmlToMarkdown(
  html: string,
  options: ConvertHtmlOptions = {},
): ConvertHtmlResult {
  const stripBoilerplate = options.stripBoilerplate ?? true;
  const includeLinks = options.includeLinks ?? true;
  const includeImages = options.includeImages ?? false;
  const preserveTables = options.preserveTables ?? true;
  const baseUrl = options.baseUrl?.trim() || undefined;
  const maxChars = options.maxChars;

  const customSelectors: ParsedSelector[] = [];
  if (options.stripSelectors) {
    for (const raw of options.stripSelectors) {
      const parsed = parseSimpleSelector(raw);
      if (parsed) customSelectors.push(parsed);
    }
  }

  let title = "";
  let canonicalUrl: string | null = null;
  let language: string | null = null;
  const headings: HeadingEntry[] = [];
  const links: LinkEntry[] = [];

  let out = "";
  let blockquoteDepth = 0;
  let preDepth = 0;
  let preLang = "";
  let preBuf = "";
  let inTitle = false;
  let titleBuf = "";
  let inInlineCode = false;
  let inlineCodeBuf = "";
  let skipStack: SkipFrame[] = [];
  let listStack: ListFrame[] = [];
  let linkStack: LinkFrame[] = [];
  let headingFrame: HeadingFrame | null = null;
  let tableStack: TableFrame[] = [];
  let lineStart = true;

  const getBqPrefix = () => (blockquoteDepth > 0 ? "> ".repeat(blockquoteDepth) : "");

  const ensureNewline = (count: number) => {
    if (!out) {
      lineStart = true;
      return;
    }
    // Count trailing newlines
    let trailing = 0;
    for (let i = out.length - 1; i >= 0; i--) {
      const ch = out[i];
      if (ch === "\n") {
        trailing++;
      } else if (ch === " " || ch === "\t") {
        continue;
      } else {
        break;
      }
    }
    const needed = count - trailing;
    if (needed > 0) {
      if (blockquoteDepth > 0) {
        const prefix = "> ".repeat(blockquoteDepth).trimEnd();
        for (let i = 0; i < needed; i++) {
          out += `\n${i < needed - 1 ? prefix : ""}`;
        }
      } else {
        out += "\n".repeat(needed);
      }
    }
    lineStart = true;
  };

  const appendText = (rawText: string) => {
    if (!rawText) return;

    // Active table cell captures text directly
    const activeTable = tableStack[tableStack.length - 1];
    if (activeTable?.currentCell && preserveTables) {
      activeTable.currentCell.text += rawText;
      const cellLink = linkStack[linkStack.length - 1];
      if (cellLink) {
        cellLink.textBuf += rawText;
        if (rawText.trim()) cellLink.hasInnerContent = true;
      }
      return;
    }

    if (preDepth > 0) {
      preBuf += rawText;
      return;
    }

    if (inInlineCode) {
      inlineCodeBuf += rawText;
      return;
    }

    // Collapse whitespace outside <pre>/<code>
    const collapsed = rawText.replace(/\s+/g, " ");
    if (!collapsed) return;

    // Track heading plain text
    if (headingFrame) {
      headingFrame.textBuf += collapsed;
    }

    // Track link plain text
    const activeLink = linkStack[linkStack.length - 1];
    if (activeLink) {
      activeLink.textBuf += collapsed;
      if (collapsed.trim()) activeLink.hasInnerContent = true;
    }

    // Avoid leading whitespace at start of a line or right after newline
    let textToWrite = collapsed;
    if (lineStart) {
      textToWrite = textToWrite.replace(/^ +/, "");
      if (!textToWrite) return;
      if (blockquoteDepth > 0 && !out.endsWith("> ")) {
        out += getBqPrefix();
      }
      lineStart = false;
    } else if (out.endsWith(" ") && textToWrite.startsWith(" ")) {
      textToWrite = textToWrite.slice(1);
      if (!textToWrite) return;
    }

    out += textToWrite;
  };

  const appendInlineMarker = (marker: string) => {
    const activeTable = tableStack[tableStack.length - 1];
    if (activeTable?.currentCell && preserveTables) {
      activeTable.currentCell.text += marker;
      return;
    }
    if (preDepth > 0) {
      preBuf += marker;
      return;
    }
    if (lineStart && blockquoteDepth > 0 && !out.endsWith("> ")) {
      out += getBqPrefix();
    }
    out += marker;
    lineStart = false;
  };

  const renderTable = (table: TableFrame): string => {
    const nonEmptyRows = table.rows.filter((r) => r.length > 0);
    if (nonEmptyRows.length === 0) return "";

    const colCount = Math.max(...nonEmptyRows.map((r) => r.length));
    if (colCount === 0) return "";

    const formatRow = (row: TableCell[]): string => {
      const cells: string[] = [];
      for (let i = 0; i < colCount; i++) {
        cells.push(escapeTableCell(row[i]?.text ?? ""));
      }
      return `| ${cells.join(" | ")} |`;
    };

    const headerRow = nonEmptyRows[0]!;
    const separator = `| ${new Array<string>(colCount).fill("---").join(" | ")} |`;
    const bodyRows = nonEmptyRows.slice(1);

    const lines = [formatRow(headerRow), separator, ...bodyRows.map(formatRow)];
    return lines.join("\n");
  };

  const handleStartTag = (tag: string, attrs: Record<string, string>, selfClosing: boolean) => {
    // Capture document-level metadata even if inside skipped <head>
    if (tag === "html" && attrs["lang"] && !language) {
      language = attrs["lang"].trim();
    }
    if (tag === "link") {
      const rel = (attrs["rel"] ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("canonical") && attrs["href"] && !canonicalUrl) {
        canonicalUrl = resolveUrl(attrs["href"], baseUrl) || attrs["href"].trim();
      }
    }
    if (tag === "title" && !title) {
      inTitle = true;
      titleBuf = "";
    }

    // If we are inside a skipped subtree, track nesting for matching tag names
    if (skipStack.length > 0) {
      const top = skipStack[skipStack.length - 1]!;
      if (!selfClosing && !VOID_TAGS.has(tag) && tag === top.tag) {
        top.depth++;
      }
      return;
    }

    // Decide whether this tag opens a skipped subtree
    if (ALWAYS_SKIP_TAGS.has(tag)) {
      if (!selfClosing && !VOID_TAGS.has(tag)) {
        skipStack.push({ tag, depth: 1 });
      }
      return;
    }

    if (customSelectors.some((sel) => matchesSelector(sel, tag, attrs))) {
      if (!selfClosing && !VOID_TAGS.has(tag)) {
        skipStack.push({ tag, depth: 1 });
      }
      return;
    }

    if (stripBoilerplate && isBoilerplateElement(tag, attrs)) {
      if (!selfClosing && !VOID_TAGS.has(tag)) {
        skipStack.push({ tag, depth: 1 });
      }
      return;
    }

    // Inside a <pre> block, only look for <code> language class
    if (preDepth > 0) {
      if (tag === "code" && !preLang) {
        preLang = extractLanguageFromClass(attrs["class"]);
      } else if (tag === "br") {
        preBuf += "\n";
      }
      return;
    }

    // Tables (GFM)
    if (preserveTables) {
      if (tag === "table") {
        tableStack.push({ rows: [], currentRow: null, currentCell: null, inHead: false });
        return;
      }
      const activeTable = tableStack[tableStack.length - 1];
      if (activeTable) {
        if (tag === "thead") {
          activeTable.inHead = true;
          return;
        }
        if (tag === "tbody" || tag === "tfoot") {
          activeTable.inHead = false;
          return;
        }
        if (tag === "tr") {
          activeTable.currentRow = [];
          return;
        }
        if (tag === "th" || tag === "td") {
          if (!activeTable.currentRow) activeTable.currentRow = [];
          activeTable.currentCell = {
            isHeader: tag === "th" || activeTable.inHead,
            text: "",
          };
          return;
        }
        if (tag === "br" && activeTable.currentCell) {
          activeTable.currentCell.text += " ";
          return;
        }
      }
    }

    // Headings H1-H6
    if (/^h[1-6]$/.test(tag)) {
      const level = Number.parseInt(tag[1]!, 10);
      ensureNewline(out ? 2 : 0);
      if (blockquoteDepth > 0) out += getBqPrefix();
      out += `${"#".repeat(level)} `;
      lineStart = false;
      headingFrame = { level, textBuf: "" };
      return;
    }

    switch (tag) {
      case "p":
      case "section":
      case "article":
      case "main":
      case "figure":
      case "figcaption":
      case "address":
        ensureNewline(out ? 2 : 0);
        break;
      case "div":
      case "header":
      case "dl":
      case "dt":
      case "dd":
        if (listStack.length === 0) {
          ensureNewline(out ? 1 : 0);
        }
        break;
      case "br": {
        const activeTable = tableStack[tableStack.length - 1];
        if (activeTable?.currentCell && preserveTables) {
          activeTable.currentCell.text += " ";
        } else {
          ensureNewline(1);
        }
        break;
      }
      case "hr":
        ensureNewline(out ? 2 : 0);
        if (blockquoteDepth > 0) out += getBqPrefix();
        out += "---";
        ensureNewline(2);
        break;
      case "blockquote":
        ensureNewline(out ? 2 : 0);
        blockquoteDepth++;
        lineStart = true;
        break;
      case "pre":
        ensureNewline(out ? 2 : 0);
        preDepth = 1;
        preLang = extractLanguageFromClass(attrs["class"]);
        preBuf = "";
        break;
      case "code":
      case "kbd":
      case "samp":
        if (!inInlineCode) {
          inInlineCode = true;
          inlineCodeBuf = "";
        }
        break;
      case "strong":
      case "b":
        appendInlineMarker("**");
        break;
      case "em":
      case "i":
        appendInlineMarker("*");
        break;
      case "s":
      case "del":
      case "strike":
        appendInlineMarker("~~");
        break;
      case "ul":
        if (listStack.length === 0) {
          ensureNewline(out ? 2 : 0);
        } else {
          ensureNewline(1);
        }
        listStack.push({ type: "ul", index: 0, start: 1 });
        break;
      case "ol": {
        if (listStack.length === 0) {
          ensureNewline(out ? 2 : 0);
        } else {
          ensureNewline(1);
        }
        const parsedStart = Number.parseInt(attrs["start"] ?? "1", 10);
        const start = Number.isFinite(parsedStart) && parsedStart >= 0 ? parsedStart : 1;
        listStack.push({ type: "ol", index: start, start });
        break;
      }
      case "li": {
        ensureNewline(out ? 1 : 0);
        const depth = Math.max(0, listStack.length - 1);
        const indent = "  ".repeat(depth);
        const currentList = listStack[listStack.length - 1];
        const marker = currentList?.type === "ol" ? `${currentList.index++}. ` : "- ";
        if (blockquoteDepth > 0) out += getBqPrefix();
        out += `${indent}${marker}`;
        lineStart = false;
        break;
      }
      case "a": {
        const resolved = resolveUrl(attrs["href"] ?? "", baseUrl);
        if (resolved) {
          const activeTable = tableStack[tableStack.length - 1];
          const inTableCell = Boolean(activeTable?.currentCell && preserveTables);
          const startPos = inTableCell ? activeTable!.currentCell!.text.length : out.length;
          linkStack.push({
            href: resolved,
            startPos,
            inTableCell,
            hasInnerContent: false,
            textBuf: "",
          });
          if (includeLinks) {
            appendInlineMarker("[");
          }
        }
        break;
      }
      case "img": {
        if (includeImages) {
          const src = resolveUrl(attrs["src"] ?? attrs["data-src"] ?? "", baseUrl);
          if (src) {
            const alt = (attrs["alt"] ?? "").replace(/[\[\]\r\n]/g, " ").trim();
            appendInlineMarker(`![${alt}](${src})`);
            const activeLink = linkStack[linkStack.length - 1];
            if (activeLink) {
              activeLink.hasInnerContent = true;
            }
          }
        }
        break;
      }
      case "tr": {
        if (!preserveTables) {
          ensureNewline(out ? 1 : 0);
        }
        break;
      }
      case "td":
      case "th": {
        if (!preserveTables && !lineStart && out && !out.endsWith(" ") && !out.endsWith("\n")) {
          out += " ";
        }
        break;
      }
      default:
        break;
    }
  };

  const handleEndTag = (tag: string) => {
    if (tag === "title" && inTitle) {
      inTitle = false;
      const cleaned = decodeHtmlEntities(titleBuf).replace(/\s+/g, " ").trim();
      if (cleaned && !title) title = cleaned;
      titleBuf = "";
    }

    // Pop skipped subtree if closing its root tag
    if (skipStack.length > 0) {
      const top = skipStack[skipStack.length - 1]!;
      if (top.tag === tag) {
        top.depth--;
        if (top.depth <= 0) {
          skipStack.pop();
        }
      }
      return;
    }

    // Handle </pre>
    if (preDepth > 0) {
      if (tag === "pre") {
        preDepth = 0;
        const normalizedCode = preBuf.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
        // Choose fence length so embedded triple backticks do not break the fence
        let fence = "```";
        while (normalizedCode.includes(fence)) {
          fence += "`";
        }
        ensureNewline(out ? 2 : 0);
        const lang = preLang ? preLang : "";
        const prefix = blockquoteDepth > 0 ? getBqPrefix() : "";
        const bodyLines = normalizedCode
          ? normalizedCode.split("\n").map((l) => `${prefix}${l}`).join("\n")
          : "";
        out += `${prefix}${fence}${lang}\n${bodyLines}${bodyLines ? "\n" : ""}${prefix}${fence}`;
        preLang = "";
        preBuf = "";
        ensureNewline(2);
      }
      return;
    }

    // Tables
    if (preserveTables) {
      const activeTable = tableStack[tableStack.length - 1];
      if (activeTable) {
        if ((tag === "th" || tag === "td") && activeTable.currentCell && activeTable.currentRow) {
          activeTable.currentRow.push(activeTable.currentCell);
          activeTable.currentCell = null;
          return;
        }
        if (tag === "tr" && activeTable.currentRow) {
          if (activeTable.currentCell) {
            activeTable.currentRow.push(activeTable.currentCell);
            activeTable.currentCell = null;
          }
          if (activeTable.currentRow.length > 0) {
            activeTable.rows.push(activeTable.currentRow);
          }
          activeTable.currentRow = null;
          return;
        }
        if (tag === "thead") {
          activeTable.inHead = false;
          return;
        }
        if (tag === "table") {
          tableStack.pop();
          if (activeTable.currentCell && activeTable.currentRow) {
            activeTable.currentRow.push(activeTable.currentCell);
          }
          if (activeTable.currentRow && activeTable.currentRow.length > 0) {
            activeTable.rows.push(activeTable.currentRow);
          }
          const tableMd = renderTable(activeTable);
          if (tableMd) {
            ensureNewline(out ? 2 : 0);
            if (blockquoteDepth > 0) {
              const prefix = getBqPrefix();
              out += tableMd
                .split("\n")
                .map((l) => `${prefix}${l}`)
                .join("\n");
            } else {
              out += tableMd;
            }
            ensureNewline(2);
          }
          return;
        }
      }
    }

    if (/^h[1-6]$/.test(tag)) {
      if (headingFrame) {
        const headingText = headingFrame.textBuf.replace(/\s+/g, " ").trim();
        if (headingText) {
          headings.push({ level: headingFrame.level, text: headingText });
          if (!title && headingFrame.level === 1) {
            title = headingText;
          }
        }
        headingFrame = null;
      }
      ensureNewline(2);
      return;
    }

    switch (tag) {
      case "p":
      case "section":
      case "article":
      case "main":
      case "figure":
      case "figcaption":
      case "address":
        ensureNewline(2);
        break;
      case "div":
      case "header":
      case "dl":
      case "dt":
      case "dd":
        if (listStack.length === 0) {
          ensureNewline(1);
        }
        break;
      case "blockquote":
        blockquoteDepth = Math.max(0, blockquoteDepth - 1);
        ensureNewline(2);
        break;
      case "code":
      case "kbd":
      case "samp":
        if (inInlineCode) {
          inInlineCode = false;
          const codeText = inlineCodeBuf.replace(/\r?\n/g, " ");
          inlineCodeBuf = "";
          if (codeText) {
            const ticks = codeText.includes("`") ? "``" : "`";
            const padded = codeText.startsWith("`") || codeText.endsWith("`")
              ? ` ${codeText} `
              : codeText;
            const formatted = `${ticks}${padded}${ticks}`;
            const activeTable = tableStack[tableStack.length - 1];
            if (activeTable?.currentCell && preserveTables) {
              activeTable.currentCell.text += formatted;
              const cellLink = linkStack[linkStack.length - 1];
              if (cellLink) {
                cellLink.textBuf += codeText;
                cellLink.hasInnerContent = true;
              }
            } else {
              if (headingFrame) headingFrame.textBuf += codeText;
              const activeLink = linkStack[linkStack.length - 1];
              if (activeLink) {
                activeLink.textBuf += codeText;
                activeLink.hasInnerContent = true;
              }
              if (lineStart && blockquoteDepth > 0 && !out.endsWith("> ")) {
                out += getBqPrefix();
              }
              out += formatted;
              lineStart = false;
            }
          }
        }
        break;
      case "strong":
      case "b":
        appendInlineMarker("**");
        break;
      case "em":
      case "i":
        appendInlineMarker("*");
        break;
      case "s":
      case "del":
      case "strike":
        appendInlineMarker("~~");
        break;
      case "ul":
      case "ol":
        if (listStack.length > 0) listStack.pop();
        ensureNewline(listStack.length === 0 ? 2 : 1);
        break;
      case "li":
        ensureNewline(1);
        break;
      case "a": {
        const frame = linkStack.pop();
        if (frame) {
          const linkText = frame.textBuf.replace(/\s+/g, " ").trim();
          if (frame.href && linkText) {
            links.push({ text: linkText, href: frame.href });
          }
          if (includeLinks) {
            const safeHref = frame.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
            const activeTable = tableStack[tableStack.length - 1];
            if (frame.inTableCell && activeTable?.currentCell && preserveTables) {
              if (frame.hasInnerContent) {
                activeTable.currentCell.text += `](${safeHref})`;
              } else {
                activeTable.currentCell.text = activeTable.currentCell.text.slice(0, frame.startPos);
              }
            } else if (frame.hasInnerContent) {
              out += `](${safeHref})`;
            } else {
              // Drop empty "[](url)" markdown link
              out = out.slice(0, frame.startPos);
            }
          }
        }
        break;
      }
      case "tr": {
        if (!preserveTables) {
          ensureNewline(1);
        }
        break;
      }
      case "td":
      case "th": {
        if (!preserveTables && !lineStart && out && !out.endsWith(" ") && !out.endsWith("\n")) {
          out += " ";
        }
        break;
      }
      default:
        if (BLOCK_TAGS.has(tag)) {
          ensureNewline(1);
        }
        break;
    }
  };

  // Single-pass state-machine HTML tokenizer
  const len = html.length;
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      const trailingText = html.slice(pos);
      if (inTitle) titleBuf += trailingText;
      if (skipStack.length === 0) {
        appendText(decodeHtmlEntities(trailingText));
      }
      break;
    }

    if (lt > pos) {
      const textChunk = html.slice(pos, lt);
      if (inTitle) titleBuf += textChunk;
      if (skipStack.length === 0) {
        appendText(decodeHtmlEntities(textChunk));
      }
    }

    // Comment <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (html.startsWith("<![CDATA[", lt)) {
      const endCdata = html.indexOf("]]>", lt + 9);
      const data = endCdata === -1 ? html.slice(lt + 9) : html.slice(lt + 9, endCdata);
      if (skipStack.length === 0) appendText(data);
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    // DOCTYPE / processing instruction
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const gt = html.indexOf(">", lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    // Find end of tag, respecting quoted attribute values
    let cursor = lt + 1;
    let quote: string | null = null;
    while (cursor < len) {
      const ch = html[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      cursor++;
    }

    if (cursor >= len) {
      // Unterminated "<" treated as literal text
      if (skipStack.length === 0) appendText(decodeHtmlEntities(html.slice(lt)));
      break;
    }

    const rawTagContent = html.slice(lt + 1, cursor).trim();
    pos = cursor + 1;

    if (!rawTagContent) continue;

    // Closing tag </tag>
    if (rawTagContent[0] === "/") {
      const tagName = rawTagContent.slice(1).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (tagName && /^[a-z][a-z0-9-]*$/.test(tagName)) {
        handleEndTag(tagName);
      }
      continue;
    }

    // Opening or self-closing tag <tag attr="val" />
    const selfClosing = rawTagContent.endsWith("/");
    const cleanTagContent = selfClosing ? rawTagContent.slice(0, -1).trim() : rawTagContent;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(cleanTagContent);
    if (!tagMatch || !tagMatch[1]) {
      // Not a valid HTML tag (e.g., "a < b")
      if (skipStack.length === 0) appendText(`<${rawTagContent}>`);
      continue;
    }

    const tagName = tagMatch[1].toLowerCase();
    const rawAttrs = cleanTagContent.slice(tagMatch[0].length);
    const attrs = rawAttrs.trim() ? parseAttributes(rawAttrs) : {};

    handleStartTag(tagName, attrs, selfClosing);

    // Fast-forward raw text tags (script, style, etc.) to matching closing tag
    if (!selfClosing && RAW_TEXT_TAGS.has(tagName)) {
      const closeRe = new RegExp(`</\\s*${tagName}\\s*>`, "ig");
      closeRe.lastIndex = pos;
      const closeMatch = closeRe.exec(html);
      if (closeMatch) {
        pos = closeMatch.index + closeMatch[0].length;
        handleEndTag(tagName);
      } else {
        pos = len;
      }
    }
  }

  // Flush any unclosed <pre> block
  if (preDepth > 0 && preBuf) {
    handleEndTag("pre");
  }

  // Clean up whitespace, trailing spaces on lines, and excessive blank lines
  let markdown = out
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Remove empty blockquote lines left behind at document end
  markdown = markdown.replace(/(?:\n>\s*)+$/g, "").trim();

  let truncated = false;
  if (maxChars !== undefined && maxChars > 0 && markdown.length > maxChars) {
    markdown = markdown.slice(0, maxChars).trimEnd();
    truncated = true;
  }

  return {
    title,
    canonicalUrl,
    language,
    markdown,
    headings,
    links,
    wordCount: countWords(markdown),
    estimatedTokens: estimateTokens(markdown),
    truncated,
  };
}
