import { describe, expect, it } from "vitest";
import { convertHtmlToMarkdown } from "../src/lib/html-to-markdown";

describe("convertHtmlToMarkdown", () => {
  it("extracts title, canonical URL, language, headings, and links", () => {
    const html = `
      <!doctype html>
      <html lang="en-US">
        <head>
          <title>Sample &amp; Docs</title>
          <link rel="canonical" href="/docs/guide" />
        </head>
        <body>
          <h1>Getting Started</h1>
          <p>Read the <a href="/docs/api">API Reference</a> and <a href="https://example.org">External</a>.</p>
          <h2>Installation</h2>
          <p>Run <code>npm install</code> today.</p>
        </body>
      </html>
    `;

    const result = convertHtmlToMarkdown(html, {
      baseUrl: "https://docs.example.com/start",
    });

    expect(result.title).toBe("Sample & Docs");
    expect(result.canonicalUrl).toBe("https://docs.example.com/docs/guide");
    expect(result.language).toBe("en-US");
    expect(result.headings).toEqual([
      { level: 1, text: "Getting Started" },
      { level: 2, text: "Installation" },
    ]);
    expect(result.links).toEqual([
      { text: "API Reference", href: "https://docs.example.com/docs/api" },
      { text: "External", href: "https://example.org/" },
    ]);
    expect(result.markdown).toContain("# Getting Started");
    expect(result.markdown).toContain("[API Reference](https://docs.example.com/docs/api)");
    expect(result.markdown).toContain("`npm install`");
    expect(result.wordCount).toBeGreaterThan(5);
    expect(result.estimatedTokens).toBeGreaterThan(5);
    expect(result.truncated).toBe(false);
  });

  it("strips boilerplate elements and respects custom stripSelectors", () => {
    const html = `
      <html>
        <body>
          <nav><a href="/home">NavLink</a></nav>
          <script>window.secret = 1;</script>
          <style>.hidden { display: none; }</style>
          <noscript>Enable JS</noscript>
          <svg><path d="M0 0h10v10z" /></svg>
          <iframe src="https://ads.example.com"></iframe>
          <div class="cookie-banner">Accept cookies</div>
          <div id="promo-box" class="promo">Buy now!</div>
          <main>
            <h1>Real Article</h1>
            <p>Core content stays intact.</p>
          </main>
          <aside>Sidebar junk</aside>
          <footer>Copyright 2025</footer>
        </body>
      </html>
    `;

    const result = convertHtmlToMarkdown(html, {
      stripBoilerplate: true,
      stripSelectors: ["#promo-box"],
    });

    expect(result.markdown).toContain("# Real Article");
    expect(result.markdown).toContain("Core content stays intact.");
    expect(result.markdown).not.toContain("NavLink");
    expect(result.markdown).not.toContain("window.secret");
    expect(result.markdown).not.toContain(".hidden");
    expect(result.markdown).not.toContain("Enable JS");
    expect(result.markdown).not.toContain("Accept cookies");
    expect(result.markdown).not.toContain("Buy now!");
    expect(result.markdown).not.toContain("Sidebar junk");
    expect(result.markdown).not.toContain("Copyright 2025");
  });

  it("converts inline formatting, blockquotes, and nested lists", () => {
    const html = `
      <p>Hello <strong>bold</strong>, <em>italic</em>, and <del>old</del> text.<br/>Next line.</p>
      <blockquote><p>Quoted wisdom</p></blockquote>
      <ul>
        <li>Item A
          <ul>
            <li>Nested A1</li>
          </ul>
        </li>
        <li>Item B</li>
      </ul>
      <ol start="3">
        <li>Third</li>
        <li>Fourth</li>
      </ol>
    `;

    const result = convertHtmlToMarkdown(html);
    expect(result.markdown).toContain("**bold**");
    expect(result.markdown).toContain("*italic*");
    expect(result.markdown).toContain("~~old~~");
    expect(result.markdown).toContain("> Quoted wisdom");
    expect(result.markdown).toContain("- Item A");
    expect(result.markdown).toContain("  - Nested A1");
    expect(result.markdown).toContain("- Item B");
    expect(result.markdown).toContain("3. Third");
    expect(result.markdown).toContain("4. Fourth");
  });

  it("preserves fenced code blocks with language class and safely handles embedded backticks", () => {
    const html = `
      <pre><code class="language-ts">const x: number = 1;\nconsole.log(x);</code></pre>
      <pre><code class="language-md">\`\`\`js\nconst y = 2;\n\`\`\`</code></pre>
    `;

    const result = convertHtmlToMarkdown(html);
    expect(result.markdown).toContain("```ts\nconst x: number = 1;\nconsole.log(x);\n```");
    expect(result.markdown).toContain("````md\n```js\nconst y = 2;\n```\n````");
  });

  it("converts HTML tables to GFM pipe tables", () => {
    const html = `
      <table>
        <thead>
          <tr><th>Name</th><th>Role</th></tr>
        </thead>
        <tbody>
          <tr><td>Alice</td><td>Admin | Owner</td></tr>
          <tr><td>Bob</td><td>Editor</td></tr>
        </tbody>
      </table>
    `;

    const result = convertHtmlToMarkdown(html, { preserveTables: true });
    expect(result.markdown).toContain("| Name | Role |");
    expect(result.markdown).toContain("| --- | --- |");
    expect(result.markdown).toContain("| Alice | Admin \\| Owner |");
    expect(result.markdown).toContain("| Bob | Editor |");
  });

  it("resolves images only when includeImages is true and omits dangerous links", () => {
    const html = `
      <p><img src="/img/logo.png" alt="Logo" /></p>
      <p><a href="javascript:alert(1)">Bad link</a> and <a href="/safe">Safe</a></p>
    `;

    const withoutImgs = convertHtmlToMarkdown(html, {
      baseUrl: "https://example.com/blog/",
      includeImages: false,
      includeLinks: true,
    });
    expect(withoutImgs.markdown).not.toContain("![Logo]");
    expect(withoutImgs.markdown).not.toContain("javascript:");
    expect(withoutImgs.markdown).toContain("[Safe](https://example.com/safe)");

    const withImgs = convertHtmlToMarkdown(html, {
      baseUrl: "https://example.com/blog/",
      includeImages: true,
      includeLinks: false,
    });
    expect(withImgs.markdown).toContain("![Logo](https://example.com/img/logo.png)");
    expect(withImgs.markdown).toContain("Safe");
    expect(withImgs.markdown).not.toContain("[Safe](");
  });

  it("decodes named, decimal, and hex HTML entities", () => {
    const html = `<p>Tom &amp; Jerry &mdash; &ldquo;hi&rdquo; &#65; &#x42; &euro;</p>`;
    const result = convertHtmlToMarkdown(html);
    expect(result.markdown).toBe("Tom & Jerry \u2014 \u201Chi\u201D A B \u20AC");
  });

  it("truncates markdown when maxChars is exceeded", () => {
    const html = `<p>${"word ".repeat(200)}</p>`;
    const result = convertHtmlToMarkdown(html, { maxChars: 120 });
    expect(result.truncated).toBe(true);
    expect(result.markdown.length).toBeLessThanOrEqual(120);
  });

  it("captures links inside table cells and drops empty table links", () => {
    const html = `
      <table>
        <thead>
          <tr><th>Doc</th><th>Empty</th></tr>
        </thead>
        <tbody>
          <tr><td><a href="/ref">Reference</a></td><td><a href="/skip"></a></td></tr>
        </tbody>
      </table>
    `;
    const result = convertHtmlToMarkdown(html, {
      baseUrl: "https://example.com",
      preserveTables: true,
      includeLinks: true,
    });
    expect(result.links).toEqual([{ text: "Reference", href: "https://example.com/ref" }]);
    expect(result.markdown).toContain("[Reference](https://example.com/ref)");
    expect(result.markdown).not.toContain("[](https://example.com/skip)");
  });

  it("preserves linked images when includeImages and includeLinks are true", () => {
    const html = `<p><a href="https://example.com/home"><img src="/logo.png" alt="Logo" /></a></p>`;
    const result = convertHtmlToMarkdown(html, {
      baseUrl: "https://example.com",
      includeImages: true,
      includeLinks: true,
    });
    expect(result.markdown).toBe("[![Logo](https://example.com/logo.png)](https://example.com/home)");
  });

  it("separates cells and rows when preserveTables is false", () => {
    const html = `
      <table>
        <tr><td>A</td><td>B</td></tr>
        <tr><td>C</td><td>D</td></tr>
      </table>
    `;
    const result = convertHtmlToMarkdown(html, { preserveTables: false });
    expect(result.markdown).toBe("A B\nC D");
  });
});
