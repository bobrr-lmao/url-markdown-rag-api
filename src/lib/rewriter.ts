// Cloudflare Workers native HTMLRewriter integration.
// Uses the Rust-backed HTMLRewriter when running in workerd for fast boilerplate & selector stripping,
// and gracefully falls back to a no-op in environments without HTMLRewriter (e.g., Node/Vitest),
// where the pure TS HTML-to-Markdown converter applies equivalent stripping.

export const DEFAULT_BOILERPLATE_SELECTORS: readonly string[] = [
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "canvas",
  "nav",
  "footer",
  "aside",
  "[role='banner']",
  "[role='navigation']",
  "[role='contentinfo']",
  "[aria-hidden='true']",
  ".cookie-banner",
  ".cookie-consent",
  "#cookie-banner",
  "#cookie-consent",
  ".newsletter-popup",
];

type HTMLRewriterCtor = new () => {
  on(
    selector: string,
    handlers: { element?: (el: { remove: () => void }) => void },
  ): unknown;
  transform(response: Response): Response;
};

function getNativeHTMLRewriter(): HTMLRewriterCtor | null {
  const ctor = (globalThis as unknown as { HTMLRewriter?: HTMLRewriterCtor }).HTMLRewriter;
  return typeof ctor === "function" ? ctor : null;
}

export async function stripWithHTMLRewriter(
  html: string,
  options: { stripBoilerplate: boolean; stripSelectors: string[] },
): Promise<string> {
  const Ctor = getNativeHTMLRewriter();
  if (!Ctor) return html;

  const selectors: string[] = [];
  if (options.stripBoilerplate) {
    selectors.push(...DEFAULT_BOILERPLATE_SELECTORS);
  }
  for (const sel of options.stripSelectors) {
    const trimmed = sel.trim();
    if (trimmed) selectors.push(trimmed);
  }

  if (selectors.length === 0) return html;

  try {
    const rewriter = new Ctor();
    const removeHandler = {
      element(el: { remove: () => void }) {
        el.remove();
      },
    };
    for (const selector of selectors) {
      try {
        rewriter.on(selector, removeHandler);
      } catch {
        // Skip invalid user-supplied CSS selector instead of crashing the request.
      }
    }
    const transformed = rewriter.transform(
      new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
    );
    return await transformed.text();
  } catch {
    return html;
  }
}
