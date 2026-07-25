import { parseHTML } from "linkedom";
import { config } from "../config.js";
import { AppError } from "../lib/errors.js";
import { assertSafeUrl, normalizeAuditUrl } from "../lib/validate.js";

export type AuditResult = {
  url: string;
  finalUrl: string;
  statusCode: number;
  timings: {
    ttfbMs: number;
    totalMs: number;
  };
  headers: {
    contentType: string | null;
    server: string | null;
  };
  seo: {
    title: string | null;
    description: string | null;
    canonical: string | null;
    h1Count: number;
  };
  openGraph: {
    title: string | null;
    description: string | null;
    image: string | null;
    type: string | null;
  };
  links: {
    internal: number;
    external: number;
    total: number;
  };
};

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

function metaContent(doc: Document, selectors: string[]): string | null {
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    const content = el?.getAttribute("content")?.trim();
    if (content) return content;
  }
  return null;
}

function classifyLinks(doc: Document, pageUrl: URL): {
  internal: number;
  external: number;
  total: number;
} {
  const anchors = Array.from(doc.querySelectorAll("a[href]"));
  let internal = 0;
  let external = 0;

  for (const a of anchors) {
    const href = a.getAttribute("href")?.trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) {
      continue;
    }
    try {
      const absolute = new URL(href, pageUrl);
      if (absolute.protocol !== "http:" && absolute.protocol !== "https:") continue;
      if (absolute.hostname === pageUrl.hostname) internal += 1;
      else external += 1;
    } catch {
      // ignore malformed hrefs
    }
  }

  return { internal, external, total: internal + external };
}

function parseAuditHtml(html: string, finalUrl: string): Omit<
  AuditResult,
  "url" | "finalUrl" | "statusCode" | "timings" | "headers"
> {
  const { document } = parseHTML(html);
  const pageUrl = new URL(finalUrl);

  const title = document.querySelector("title")?.textContent?.trim() || null;
  const description = metaContent(document, [
    'meta[name="description"]',
    'meta[name="Description"]',
  ]);
  const canonical =
    document.querySelector('link[rel="canonical"]')?.getAttribute("href")?.trim() ||
    null;

  return {
    seo: {
      title,
      description,
      canonical,
      h1Count: document.querySelectorAll("h1").length,
    },
    openGraph: {
      title: metaContent(document, ['meta[property="og:title"]']),
      description: metaContent(document, ['meta[property="og:description"]']),
      image: metaContent(document, ['meta[property="og:image"]']),
      type: metaContent(document, ['meta[property="og:type"]']),
    },
    links: classifyLinks(document, pageUrl),
  };
}

async function readBodyLimited(
  res: Response,
  maxBytes: number,
): Promise<string> {
  if (!res.body) return "";

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      throw new AppError(
        "PAYLOAD_TOO_LARGE",
        `Response exceeded ${maxBytes} bytes`,
        413,
        { maxBytes },
      );
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function auditUrl(
  inputUrl: URL,
  options?: {
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    userAgent?: string;
  },
): Promise<AuditResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? config.fetchTimeoutMs;
  const maxBytes = options?.maxBytes ?? config.maxResponseBytes;
  const maxRedirects = options?.maxRedirects ?? config.maxRedirects;
  const userAgent = options?.userAgent ?? config.userAgent;

  const started = performance.now();
  let current = new URL(inputUrl.toString());
  let redirects = 0;
  let ttfbMs = 0;
  let statusCode = 0;
  let contentType: string | null = null;
  let server: string | null = null;
  let finalUrl = current.toString();
  let html = "";

  while (true) {
    assertSafeUrl(current.toString());

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const hopStart = performance.now();
      const res = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": userAgent,
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        },
      });

      if (ttfbMs === 0) ttfbMs = Math.round(performance.now() - hopStart);

      statusCode = res.status;
      contentType = res.headers.get("content-type");
      server = res.headers.get("server");
      finalUrl = current.toString();

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get("location");
        if (!location) {
          throw new AppError(
            "FETCH_FAILED",
            "Redirect response missing Location header",
            502,
            { statusCode: res.status },
          );
        }
        redirects += 1;
        if (redirects > maxRedirects) {
          throw new AppError(
            "FETCH_FAILED",
            `Too many redirects (max ${maxRedirects})`,
            502,
            { maxRedirects },
          );
        }
        current = new URL(location, current);
        continue;
      }

      html = await readBodyLimited(res, maxBytes);
      break;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new AppError(
          "TIMEOUT",
          `Request timed out after ${timeoutMs}ms`,
          408,
          { timeoutMs },
        );
      }
      throw new AppError(
        "FETCH_FAILED",
        err instanceof Error ? err.message : "Failed to fetch URL",
        502,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  const totalMs = Math.round(performance.now() - started);
  const parsed = contentType?.includes("html") || html.includes("<")
    ? parseAuditHtml(html, finalUrl)
    : {
        seo: { title: null, description: null, canonical: null, h1Count: 0 },
        openGraph: { title: null, description: null, image: null, type: null },
        links: { internal: 0, external: 0, total: 0 },
      };

  return {
    url: normalizeAuditUrl(inputUrl),
    finalUrl,
    statusCode,
    timings: { ttfbMs, totalMs },
    headers: { contentType, server },
    ...parsed,
  };
}
