import { Hono } from "hono";
import { cors } from "hono/cors";
import { config } from "./config.js";
import { TtlCache } from "./lib/cache.js";
import { ConcurrencyGate } from "./lib/concurrency.js";
import { AppError, toErrorBody } from "./lib/errors.js";
import { SlidingWindowRateLimiter } from "./lib/rate-limit.js";
import { auditUrlSchema } from "./lib/validate.js";
import { loggingMiddleware } from "./middleware/logging.js";
import { createRateLimitMiddleware } from "./middleware/rate-limit.js";
import {
  requestIdMiddleware,
  type RequestIdVariables,
} from "./middleware/request-id.js";
import { auditUrl, type AuditResult, type FetchLike } from "./services/auditor.js";

export type AppVariables = RequestIdVariables & {
  cached?: boolean;
  clientKey?: string;
};

export type CreateAppOptions = {
  cache?: TtlCache<AuditResult>;
  gate?: ConcurrencyGate;
  rateLimiter?: SlidingWindowRateLimiter;
  fetchImpl?: FetchLike;
  cacheTtlMs?: number;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
};

async function readAuditInput(c: {
  req: {
    method: string;
    query: (key: string) => string | undefined;
    text: () => Promise<string>;
  };
}): Promise<unknown> {
  if (c.req.method === "GET") {
    return { url: c.req.query("url") ?? "" };
  }
  const text = await c.req.text();
  if (!text.trim()) {
    throw new AppError("VALIDATION_ERROR", "Request body must be JSON", 400);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be JSON", 400);
  }
}

export function createApp(options: CreateAppOptions = {}) {
  const cache =
    options.cache ??
    new TtlCache<AuditResult>(options.cacheTtlMs ?? config.cacheTtlSeconds * 1000);
  const gate = options.gate ?? new ConcurrencyGate(config.maxConcurrentAudits);
  const rateLimiter =
    options.rateLimiter ??
    new SlidingWindowRateLimiter(
      options.rateLimitMax ?? config.rateLimitMax,
      options.rateLimitWindowMs ?? config.rateLimitWindowMs,
    );

  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", cors());
  app.use("*", requestIdMiddleware);
  app.use("*", loggingMiddleware);
  app.use("/api/audit", createRateLimitMiddleware(rateLimiter, options.rateLimitMax ?? config.rateLimitMax));

  app.get("/api/health", (c) =>
    c.json({
      success: true,
      data: { status: "ok", service: "page-pulse" },
      meta: { requestId: c.get("requestId") },
    }),
  );

  const handleAudit = async (c: {
    req: {
      method: string;
      query: (key: string) => string | undefined;
      text: () => Promise<string>;
    };
    get: (key: "requestId") => string;
    set: (key: "cached", value: boolean) => void;
    header: (name: string, value: string) => void;
    json: (body: unknown, status?: number) => Response;
  }) => {
    const started = performance.now();
    const requestId = c.get("requestId");
    const raw = await readAuditInput(c);
    const parsed = auditUrlSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError("VALIDATION_ERROR", "Invalid audit request", 400, {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      });
    }

    const { url, cacheKey } = parsed.data;
    const cached = cache.get(cacheKey);
    if (cached) {
      c.set("cached", true);
      c.header("X-Cache", "HIT");
      return c.json({
        success: true,
        data: cached,
        meta: {
          requestId,
          cached: true,
          tookMs: Math.round(performance.now() - started),
        },
      });
    }

    const result = await gate.run(() =>
      auditUrl(url, { fetchImpl: options.fetchImpl }),
    );
    cache.set(cacheKey, result);
    c.set("cached", false);
    c.header("X-Cache", "MISS");

    return c.json({
      success: true,
      data: result,
      meta: {
        requestId,
        cached: false,
        tookMs: Math.round(performance.now() - started),
      },
    });
  };

  app.get("/api/audit", async (c) => handleAudit(c));
  app.post("/api/audit", async (c) => handleAudit(c));

  app.notFound((c) =>
    c.json(
      {
        success: false,
        error: { code: "VALIDATION_ERROR", message: "Not found" },
        meta: { requestId: c.get("requestId") },
      },
      404,
    ),
  );

  app.onError((err, c) => {
    const requestId = c.get("requestId") ?? "unknown";
    const { status, body } = toErrorBody(err, requestId);
    if (status === 429) {
      const details = (body.error as { details?: { retryAfterSec?: number } })?.details;
      if (details?.retryAfterSec) {
        c.header("Retry-After", String(details.retryAfterSec));
      }
    }
    return c.json(body, status as 400);
  });

  return app;
}

export const app = createApp();
export default app;
