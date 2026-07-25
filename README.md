# Page Pulse

Production-grade URL audit service. Validates input, fetches with timeouts and concurrency limits, caches repeat audits, rate-limits per client, and returns structured JSON with request IDs.

**Live:** https://page-pulse-beta-ivory.vercel.app  
**Scale architecture (Task B):** https://page-pulse-beta-ivory.vercel.app/architecture.html

Markdown sources: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/ADR.md`](docs/ADR.md), [`docs/FAILURE_MODES.md`](docs/FAILURE_MODES.md), [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

## Quick start

```bash
npm install
npm run dev          # http://localhost:3000
npm test
npm run typecheck
```

## API contract

Base path: `/api`

All responses include `meta.requestId`. Successful audits also include `meta.cached` and `meta.tookMs`.

### `GET /api/health`

```json
{
  "success": true,
  "data": { "status": "ok", "service": "page-pulse" },
  "meta": { "requestId": "…" }
}
```

### `POST /api/audit`

Request:

```json
{ "url": "https://example.com" }
```

Also supported: `GET /api/audit?url=https%3A%2F%2Fexample.com`

Success `200`:

```json
{
  "success": true,
  "data": {
    "url": "https://example.com/",
    "finalUrl": "https://example.com/",
    "statusCode": 200,
    "timings": { "ttfbMs": 42, "totalMs": 88 },
    "headers": { "contentType": "text/html; charset=utf-8", "server": "…" },
    "seo": {
      "title": "Example",
      "description": "…",
      "canonical": "https://example.com/",
      "h1Count": 1
    },
    "openGraph": {
      "title": "…",
      "description": "…",
      "image": "…",
      "type": "website"
    },
    "links": { "internal": 3, "external": 2, "total": 5 }
  },
  "meta": { "requestId": "…", "cached": false, "tookMs": 95 }
}
```

Headers of note:

| Header | Meaning |
| --- | --- |
| `X-Request-Id` | Correlation ID (echoes a valid inbound UUID) |
| `X-Cache` | `HIT` or `MISS` |
| `X-RateLimit-Limit` | Configured max requests per window |
| `X-RateLimit-Remaining` | Remaining in current window |
| `Retry-After` | Seconds to wait when rate limited |

### Error envelope

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "…",
    "details": {}
  },
  "meta": { "requestId": "…" }
}
```

| Code | HTTP | When |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Missing/invalid body or URL |
| `UNSUPPORTED_URL` | 400 | Non-http(s), localhost, private IP |
| `TIMEOUT` | 408 | Upstream fetch exceeded timeout |
| `PAYLOAD_TOO_LARGE` | 413 | Response body over byte cap |
| `RATE_LIMITED` | 429 | Client exceeded rate window |
| `CONCURRENCY_LIMIT` | 503 | Too many in-flight audits |
| `FETCH_FAILED` | 502 | Upstream network/redirect failure |
| `INTERNAL_ERROR` | 500 | Unexpected failure |

## Configuration

| Env | Default | Description |
| --- | --- | --- |
| `CACHE_TTL_SECONDS` | `60` | How long successful audits are cached |
| `RATE_LIMIT_MAX` | `30` | Max requests per client per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window |
| `FETCH_TIMEOUT_MS` | `8000` | Per-hop fetch timeout |
| `MAX_CONCURRENT_AUDITS` | `5` | In-flight audit cap (rejects at capacity) |
| `MAX_RESPONSE_BYTES` | `1500000` | Max response body size |
| `PORT` | `3000` | Local server port |

Cache and rate-limit stores are in-memory (per isolate). Fine for a single warm instance; swap the interfaces for Redis in multi-instance production.

## Production behaviors

- **Validation:** Zod + SSRF guards (blocks private/reserved hosts)
- **Timeouts:** `AbortSignal` on every fetch hop
- **Concurrency:** hard gate; returns `503 CONCURRENCY_LIMIT` when full
- **Caching:** TTL map keyed by normalized URL; configurable via `CACHE_TTL_SECONDS`
- **Rate limiting:** sliding window per client IP (`X-Forwarded-For` / `X-Real-IP` / `CF-Connecting-IP`)
- **Logging:** JSON lines with `requestId`, method, path, status, duration, cache flag

## UI

Open `/` for the audit form. Footer credit:

[Built for Digital Heroes Training Task](https://digitalheroesco.com)

## CI

GitHub Actions runs `npm ci`, `npm run typecheck`, and `npm test` on every push and pull request.

## Deploy (Vercel)

```bash
npx vercel --prod
```

Static assets live in `public/`; API is the Hono app at `api/index.ts`.
