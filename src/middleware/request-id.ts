import { createMiddleware } from "hono/factory";
import { randomUUID } from "node:crypto";

export type RequestIdVariables = {
  requestId: string;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const requestIdMiddleware = createMiddleware<{
  Variables: RequestIdVariables;
}>(async (c, next) => {
  const incoming = c.req.header("x-request-id")?.trim();
  const requestId = incoming && UUID_RE.test(incoming) ? incoming : randomUUID();
  c.set("requestId", requestId);
  c.header("X-Request-Id", requestId);
  await next();
});
