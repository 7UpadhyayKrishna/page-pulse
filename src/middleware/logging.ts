import { createMiddleware } from "hono/factory";
import type { RequestIdVariables } from "./request-id.js";

export type LogFields = {
  level: "info" | "warn" | "error";
  msg: string;
  requestId?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  cached?: boolean;
  clientKey?: string;
  [key: string]: unknown;
};

export function logStructured(fields: LogFields): void {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...fields }));
}

export const loggingMiddleware = createMiddleware<{
  Variables: RequestIdVariables & { cached?: boolean; clientKey?: string };
}>(async (c, next) => {
  const started = performance.now();
  await next();
  const durationMs = Math.round(performance.now() - started);
  logStructured({
    level: c.res.status >= 500 ? "error" : c.res.status >= 400 ? "warn" : "info",
    msg: "request",
    requestId: c.get("requestId"),
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs,
    cached: c.get("cached"),
    clientKey: c.get("clientKey"),
  });
});
