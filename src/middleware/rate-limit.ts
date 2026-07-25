import { createMiddleware } from "hono/factory";
import { config } from "../config.js";
import { AppError } from "../lib/errors.js";
import { SlidingWindowRateLimiter } from "../lib/rate-limit.js";
import type { RequestIdVariables } from "./request-id.js";

export type RateLimitVariables = {
  clientKey: string;
};

export function clientKeyFromHeaders(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  return "anonymous";
}

export function createRateLimitMiddleware(
  limiter: SlidingWindowRateLimiter = new SlidingWindowRateLimiter(
    config.rateLimitMax,
    config.rateLimitWindowMs,
  ),
  limit = config.rateLimitMax,
) {
  return createMiddleware<{
    Variables: RequestIdVariables & RateLimitVariables;
  }>(async (c, next) => {
    const clientKey = clientKeyFromHeaders(c.req.raw.headers);
    c.set("clientKey", clientKey);

    const result = limiter.take(clientKey);
    c.header("X-RateLimit-Limit", String(limit));
    c.header("X-RateLimit-Remaining", String(result.remaining));

    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSec));
      throw new AppError(
        "RATE_LIMITED",
        "Rate limit exceeded",
        429,
        { limit, windowMs: config.rateLimitWindowMs, retryAfterSec: result.retryAfterSec },
      );
    }

    await next();
  });
}
