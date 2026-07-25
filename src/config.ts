function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid env ${name}: expected non-negative number, got "${raw}"`);
  }
  return n;
}

export const config = {
  port: intEnv("PORT", 3000),
  cacheTtlSeconds: intEnv("CACHE_TTL_SECONDS", 60),
  rateLimitMax: intEnv("RATE_LIMIT_MAX", 30),
  rateLimitWindowMs: intEnv("RATE_LIMIT_WINDOW_MS", 60_000),
  fetchTimeoutMs: intEnv("FETCH_TIMEOUT_MS", 8_000),
  maxConcurrentAudits: intEnv("MAX_CONCURRENT_AUDITS", 5),
  maxResponseBytes: intEnv("MAX_RESPONSE_BYTES", 1_500_000),
  maxRedirects: intEnv("MAX_REDIRECTS", 5),
  userAgent:
    process.env.USER_AGENT?.trim() ||
    "PagePulse/1.0 (+https://github.com/page-pulse; url-audit)",
} as const;

export type AppConfig = typeof config;
