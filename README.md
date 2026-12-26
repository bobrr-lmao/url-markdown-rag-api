# url-markdown-rag-api

An edge-native Cloudflare Workers API that converts public URLs and raw HTML into clean GitHub-Flavored Markdown and splits content into RAG-ready chunks with strict SSRF protection.

Built with zero heavy DOM, headless-browser, or tokenizer dependencies — using a pure TypeScript streaming HTML-to-Markdown converter, Cloudflare's native `HTMLRewriter` when running in `workerd`, [Hono](https://hono.dev/) for routing, and [Zod](https://zod.dev/) for request validation.

## Features

- **URL & HTML to GitHub-Flavored Markdown**
  - Preserves headings (`H1`–`H6`), nested lists, blockquotes, GFM pipe tables, inline code, and fenced code blocks with language tags.
  - Resolves relative link and image URLs against `baseUrl` or the final redirected URL.
  - Extracts document metadata (`title`, `canonicalUrl`, `language`), headings outline, and discovered links.
- **Boilerplate & Selector Stripping**
  - Removes `script`, `style`, `noscript`, `svg`, `iframe`, `canvas`, `nav`, `footer`, `aside`, ARIA banner/navigation/contentinfo/hidden regions, and common cookie/newsletter banners by default.
  - Supports up to 25 custom CSS `stripSelectors` per request, using Cloudflare's native `HTMLRewriter` in production with an equivalent TypeScript fallback in Node/Vitest.
- **RAG-Ready Chunking**
  - Accepts `url`, `html`, or `markdown` (exactly one source per request).
  - Supports `heading` and `paragraph` splitting modes while preserving `headingPath` breadcrumbs and keeping fenced code blocks intact.
  - Configurable `maxTokensPerChunk` (50–8192) and `overlapTokens` with deterministic token estimation (`ceil(chars / 4)`).
- **SSRF & Resource Protection**
  - Rejects non-HTTP(S) schemes, embedded URL credentials, single-label internal hostnames, private/loopback/link-local/CGNAT/multicast/metadata IPs, non-canonical IP encodings (decimal, hex, octal, shorthand), and IPv6-mapped/transition ranges.
  - Manually follows up to 5 redirect hops, re-validating every redirect target against the SSRF policy before fetching.
  - Enforces a 2 MiB cap on incoming request bodies and upstream responses, text/HTML `Content-Type` validation, and configurable upstream timeouts (500–15,000 ms).
- **Fail-Closed Authentication**
  - Protects all `/v1/*` routes with constant-time shared-secret verification (`X-RapidAPI-Proxy-Secret` header) before request body buffering.

## API Endpoints

Full OpenAPI 3.0.3 schemas and error definitions are in [`openapi.yaml`](openapi.yaml).

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | None | Liveness check returning service name and version. |
| `POST` | `/v1/url-to-markdown` | Required | Fetches a public URL (with SSRF protection), strips boilerplate, and converts it to Markdown. |
| `POST` | `/v1/html-to-markdown` | Required | Converts raw HTML to Markdown with headings and link extraction (no outbound network calls). |
| `POST` | `/v1/markdown-chunker` | Required | Converts (if needed) and splits a `url`, `html`, or `markdown` source into RAG chunks. |

### `GET /health`

```bash
curl http://127.0.0.1:8787/health
```

```json
{
  "ok": true,
  "service": "url-markdown-rag-api",
  "version": "1.0.0"
}
```

### `POST /v1/url-to-markdown`

```bash
curl -X POST http://127.0.0.1:8787/v1/url-to-markdown \
  -H "Content-Type: application/json" \
  -H "X-RapidAPI-Proxy-Secret: your-secret" \
  -d '{
    "url": "https://example.com/docs/getting-started",
    "includeLinks": true,
    "includeImages": false,
    "stripBoilerplate": true,
    "stripSelectors": [".newsletter-box"],
    "preserveTables": true,
    "maxChars": 25000,
    "timeoutMs": 8000
  }'
```

Returns `{ ok: true, data: { url, finalUrl, title, canonicalUrl, language, markdown, wordCount, estimatedTokens, fetchStatus, contentType, truncated }, meta: { requestId, durationMs } }`.

### `POST /v1/html-to-markdown`

```bash
curl -X POST http://127.0.0.1:8787/v1/html-to-markdown \
  -H "Content-Type: application/json" \
  -H "X-RapidAPI-Proxy-Secret: your-secret" \
  -d '{
    "html": "<html lang=\"en\"><head><title>API Docs</title></head><body><nav>Menu</nav><main><h1>Intro</h1><p>Read the <a href=\"/guide\">guide</a>.</p></main></body></html>",
    "baseUrl": "https://docs.example.com",
    "stripBoilerplate": true,
    "includeLinks": true,
    "includeImages": false,
    "preserveTables": true
  }'
```

Returns `{ ok: true, data: { title, canonicalUrl, language, markdown, headings, links, wordCount, estimatedTokens, truncated }, meta: { requestId, durationMs } }`.

### `POST /v1/markdown-chunker`

Provide **exactly one** of `url`, `html`, or `markdown`:

```bash
curl -X POST http://127.0.0.1:8787/v1/markdown-chunker \
  -H "Content-Type: application/json" \
  -H "X-RapidAPI-Proxy-Secret: your-secret" \
  -d '{
    "markdown": "# Guide\n\nIntro paragraph.\n\n## Install\n\n```bash\nnpm install my-sdk\n```",
    "maxTokensPerChunk": 512,
    "overlapTokens": 64,
    "splitBy": "heading"
  }'
```

Returns `{ ok: true, data: { chunks: [{ index, headingPath, content, charCount, estimatedTokens }], totalChunks, totalEstimatedTokens, sourceType }, meta: { requestId, durationMs } }`.

### Error Envelope

All error responses share a uniform structure with request correlation via `X-Request-Id`:

```json
{
  "ok": false,
  "error": {
    "code": "SSRF_BLOCKED",
    "message": "Target IPv4 address is blocked by SSRF policy."
  },
  "requestId": "550e8400-e29b-41d4-a716-446655440010"
}
```

## Environment Variables & Auth Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `RAPIDAPI_PROXY_SECRET` | *(unset)* | Shared secret expected in the `X-RapidAPI-Proxy-Secret` request header on all `/v1/*` routes. Compatible with RapidAPI Studio Firewall or any API gateway / direct client. Set via `wrangler secret put RAPIDAPI_PROXY_SECRET`. |
| `ALLOW_UNAUTHENTICATED_DEV` | `"false"` | Local development escape hatch (configured in `wrangler.toml`). When `RAPIDAPI_PROXY_SECRET` is unset and this is `"false"`, all `/v1/*` requests fail closed with `403 AUTH_NOT_CONFIGURED`. **Never set to `"true"` in production.** |

## Local Development

### Prerequisites

- Node.js 20+ and npm
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (included in `devDependencies`)

### Install & Run Locally

```bash
npm ci
```

Create a local `.dev.vars` file (ignored by git) with either a local test secret or the unauthenticated dev toggle:

```dotenv
# Option A: Test with authentication enabled
RAPIDAPI_PROXY_SECRET=local-dev-secret

# Option B: Disable auth locally only (never use in production)
# ALLOW_UNAUTHENTICATED_DEV=true
```

Start the local Workers dev server:

```bash
npm run dev
```

## Deployment (Cloudflare Workers)

1. Authenticate Wrangler with your Cloudflare account:
   ```bash
   npx wrangler login
   ```
2. Configure the production secret (never commit real secrets to `wrangler.toml`):
   ```bash
   npx wrangler secret put RAPIDAPI_PROXY_SECRET
   ```
3. Deploy the Worker:
   ```bash
   npm run deploy
   ```

## Testing & Typechecking

```bash
# TypeScript static typecheck
npm run typecheck

# Run full Vitest test suite (API routes, SSRF policy, HTML-to-Markdown, chunker)
npm test
```

## Project Structure

```text
.
├── openapi.yaml                   # OpenAPI 3.0.3 specification
├── package.json                   # Package scripts and dependencies
├── package-lock.json              # Locked dependency tree
├── tsconfig.json                  # TypeScript strict configuration
├── vitest.config.ts               # Vitest test configuration
├── wrangler.toml                  # Cloudflare Workers configuration
├── src/
│   ├── index.ts                   # Hono app factory and Worker entry point
│   ├── types.ts                   # Env bindings, options, and API types
│   ├── middleware/
│   │   ├── auth.ts                # Constant-time shared-secret auth middleware
│   │   └── request-context.ts     # X-Request-Id tracking & 2 MiB body limiter
│   ├── routes/
│   │   ├── health.ts              # GET /health
│   │   ├── url-to-markdown.ts     # POST /v1/url-to-markdown
│   │   ├── html-to-markdown.ts    # POST /v1/html-to-markdown
│   │   └── markdown-chunker.ts    # POST /v1/markdown-chunker
│   ├── schemas/
│   │   └── requests.ts            # Zod request validation schemas
│   └── lib/
│       ├── chunker.ts             # Heading/paragraph RAG chunker with overlap
│       ├── entities.ts            # HTML entity decoder
│       ├── errors.ts              # ApiError & uniform JSON envelopes
│       ├── fetcher.ts             # Safe HTTP fetcher (redirects, size/timeout caps)
│       ├── html-to-markdown.ts    # Pure TS streaming HTML-to-Markdown converter
│       ├── metrics.ts             # Word count & deterministic token estimation
│       ├── rewriter.ts            # Native HTMLRewriter boilerplate/selector stripper
│       ├── ssrf.ts                # Strict SSRF URL & IP validator
│       └── validate.ts            # JSON parsing & Zod validation helper
└── tests/
    ├── api.test.ts                # End-to-end Hono route, auth & middleware tests
    ├── chunker.test.ts            # Markdown chunker unit tests
    ├── html-to-markdown.test.ts   # HTML-to-Markdown converter unit tests
    └── ssrf.test.ts               # SSRF policy & bypass vector tests
```

## License

MIT — see [`LICENSE`](LICENSE).
