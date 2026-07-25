import { describe, expect, it, vi, beforeEach } from "vitest";
import { createApp } from "../src/app.js";
import { TtlCache } from "../src/lib/cache.js";
import { ConcurrencyGate, Semaphore } from "../src/lib/concurrency.js";
import { SlidingWindowRateLimiter } from "../src/lib/rate-limit.js";
import { assertSafeUrl } from "../src/lib/validate.js";
import { AppError } from "../src/lib/errors.js";
const SAMPLE_HTML = `<!doctype html>
<html>
  <head>
    <title>Pulse Demo</title>
    <meta name="description" content="A demo page" />
    <link rel="canonical" href="https://example.com/" />
    <meta property="og:title" content="OG Pulse" />
    <meta property="og:description" content="OG desc" />
    <meta property="og:image" content="https://example.com/og.png" />
    <meta property="og:type" content="website" />
  </head>
  <body>
    <h1>Hello</h1>
    <a href="/about">About</a>
    <a href="https://other.test/x">External</a>
  </body>
</html>`;

function htmlResponse(html = SAMPLE_HTML, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      server: "test-server",
    },
  });
}

async function jsonOf(res: Response) {
  return { status: res.status, body: await res.json(), headers: res.headers };
}

describe("assertSafeUrl", () => {
  it("rejects non-http schemes", () => {
    expect(() => assertSafeUrl("ftp://example.com")).toThrow(AppError);
  });

  it("rejects localhost and private IPs", () => {
    expect(() => assertSafeUrl("http://localhost/x")).toThrow(/not allowed/i);
    expect(() => assertSafeUrl("http://127.0.0.1/")).toThrow(/Private/);
    expect(() => assertSafeUrl("http://192.168.1.10/")).toThrow(/Private/);
    expect(() => assertSafeUrl("http://10.0.0.5/")).toThrow(/Private/);
  });

  it("accepts public https URLs", () => {
    const url = assertSafeUrl("https://Example.com/path");
    expect(url.hostname).toBe("example.com");
  });
});

describe("Semaphore / ConcurrencyGate", () => {
  it("limits concurrent semaphore work", async () => {
    const sem = new Semaphore(2);
    let running = 0;
    let peak = 0;

    const job = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 30));
      running -= 1;
    };

    await Promise.all([sem.run(job), sem.run(job), sem.run(job), sem.run(job)]);
    expect(peak).toBe(2);
  });

  it("rejects when concurrency gate is full", async () => {
    const gate = new ConcurrencyGate(1);
    let release!: () => void;
    const blocker = new Promise<void>((r) => {
      release = r;
    });

    const first = gate.run(() => blocker);
    await expect(gate.run(async () => "nope")).rejects.toMatchObject({
      code: "CONCURRENCY_LIMIT",
      status: 503,
    });
    release();
    await first;
  });
});

describe("TtlCache", () => {
  it("expires entries after ttl", async () => {
    const cache = new TtlCache<string>(20);
    cache.set("a", "1");
    expect(cache.get("a")).toBe("1");
    await new Promise((r) => setTimeout(r, 25));
    expect(cache.get("a")).toBeUndefined();
  });
});

describe("SlidingWindowRateLimiter", () => {
  it("allows up to max then blocks", () => {
    const limiter = new SlidingWindowRateLimiter(2, 1000);
    expect(limiter.take("ip").allowed).toBe(true);
    expect(limiter.take("ip").allowed).toBe(true);
    const blocked = limiter.take("ip");
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
  });
});

describe("POST /api/audit", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns a successful audit envelope", async () => {
    const fetchImpl = vi.fn(async () => htmlResponse());
    const app = createApp({ fetchImpl, cache: new TtlCache(60_000) });

    const res = await app.request("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
      body: JSON.stringify({ url: "https://example.com/" }),
    });
    const { status, body, headers } = await jsonOf(res);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.seo.title).toBe("Pulse Demo");
    expect(body.data.seo.description).toBe("A demo page");
    expect(body.data.links.internal).toBe(1);
    expect(body.data.links.external).toBe(1);
    expect(body.data.openGraph.title).toBe("OG Pulse");
    expect(body.meta.cached).toBe(false);
    expect(headers.get("x-cache")).toBe("MISS");
    expect(headers.get("x-request-id")).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("serves cache hits without refetching", async () => {
    const fetchImpl = vi.fn(async () => htmlResponse());
    const app = createApp({ fetchImpl, cache: new TtlCache(60_000) });
    const headers = {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.11",
    };

    await app.request("/api/audit", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com/page" }),
    });
    const second = await app.request("/api/audit", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com/page" }),
    });
    const { body, headers: resHeaders } = await jsonOf(second);

    expect(body.meta.cached).toBe(true);
    expect(resHeaders.get("x-cache")).toBe("HIT");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid URLs with structured error", async () => {
    const app = createApp({ fetchImpl: vi.fn() });
    const res = await app.request("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.12" },
      body: JSON.stringify({ url: "not-a-url" }),
    });
    const { status, body, headers } = await jsonOf(res);
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.meta.requestId).toBe(headers.get("x-request-id"));
  });

  it("rejects private hosts", async () => {
    const app = createApp({ fetchImpl: vi.fn() });
    const res = await app.request("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.13" },
      body: JSON.stringify({ url: "http://127.0.0.1/" }),
    });
    const { status, body } = await jsonOf(res);
    expect(status).toBe(400);
    expect(body.error.code).toBe("UNSUPPORTED_URL");
  });

  it("returns TIMEOUT when fetch aborts", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      // Ensure signal exists like real fetch
      void init?.signal;
      throw err;
    });
    const app = createApp({ fetchImpl });
    const res = await app.request("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.15" },
      body: JSON.stringify({ url: "https://example.com/slow" }),
    });
    const { status, body } = await jsonOf(res);
    expect(status).toBe(408);
    expect(body.error.code).toBe("TIMEOUT");
  });

  it("honors incoming X-Request-Id when valid UUID", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const app = createApp({ fetchImpl: vi.fn(async () => htmlResponse()) });
    const res = await app.request("/api/audit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.16",
        "x-request-id": id,
      },
      body: JSON.stringify({ url: "https://example.com/" }),
    });
    expect(res.headers.get("x-request-id")).toBe(id);
    const body = await res.json();
    expect(body.meta.requestId).toBe(id);
  });

  it("rate limits per client", async () => {
    const fetchImpl = vi.fn(async () => htmlResponse());
    const app = createApp({
      fetchImpl,
      rateLimiter: new SlidingWindowRateLimiter(2, 60_000),
      rateLimitMax: 2,
      cache: new TtlCache(1), // effectively no useful cache reuse across different... same URL would cache — use unique urls
    });

    const headers = {
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.20",
    };

    // Unique URLs so cache doesn't short-circuit rate-limit path before middleware...
    // Rate limit middleware runs before handler, so cache doesn't matter.
    const r1 = await app.request("/api/audit", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com/a" }),
    });
    const r2 = await app.request("/api/audit", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com/b" }),
    });
    const r3 = await app.request("/api/audit", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com/c" }),
    });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    const body = await r3.json();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(r3.headers.get("retry-after")).toBeTruthy();
  });

  it("supports GET /api/audit?url=", async () => {
    const app = createApp({ fetchImpl: vi.fn(async () => htmlResponse()) });
    const res = await app.request("/api/audit?url=https%3A%2F%2Fexample.com%2F", {
      headers: { "x-forwarded-for": "203.0.113.17" },
    });
    const { status, body } = await jsonOf(res);
    expect(status).toBe(200);
    expect(body.data.statusCode).toBe(200);
  });
});

describe("health", () => {
  it("returns ok", async () => {
    const app = createApp();
    const res = await app.request("/api/health");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.status).toBe("ok");
  });
});
