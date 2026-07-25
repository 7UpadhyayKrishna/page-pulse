# Page Pulse — Scale Architecture

Design for **10,000 audits/day**, bursts of **500 concurrent** in-flight audits, and a customer-facing latency SLA.

This document describes the target production architecture that evolves the Task A sync API (in-memory cache/rate-limit on serverless) into a system that can absorb bursts without melting the request path.

## Scale targets

| Signal | Target | Note |
| --- | --- | --- |
| Daily volume | 10,000 audits | ~0.12 RPS average — capacity is **burst-driven** |
| Concurrent burst | 500 in-flight audits | Design driver for workers, queue, and admission |
| Latency SLA | p95 ≤ **2s** | Applies to **cache hits** and **warm sync** audits |
| Hard fetch bound | ~8s | Aligns with `FETCH_TIMEOUT_MS`; timeout is an error, not the SLA |

When the worker pool is saturated, the API returns **`202 Accepted`** with a `jobId` (async path) instead of holding the HTTP request open indefinitely.

## Components

1. **Edge / CDN / WAF** — TLS termination, DDoS basics, static UI caching, optional edge rate hints.
2. **API fleet (Hono/Node on containers)** — Stateless request handlers: validation, SSRF checks, rate limit, cache lookup, admission (sync vs enqueue), job status reads.
3. **Redis** — Shared rate-limit counters, audit result cache (TTL), job result store (TTL).
4. **Queue (BullMQ on Redis, or SQS)** — Absorbs bursts when sync capacity is exhausted; retries + DLQ.
5. **Audit worker pool** — Bounded concurrency (~500 fleet-wide). Timed outbound fetch + HTML parse; writes cache + job results.
6. **Observability sink** — Structured logs, metrics, distributed traces (OpenTelemetry).

## Diagram

```mermaid
flowchart TB
  Client --> Edge[Edge_CDN_WAF]
  Edge --> API[API_Fleet_Hono]
  API --> RL[Redis_RateLimit]
  API --> Cache[Redis_AuditCache]
  Cache -->|HIT| API
  Cache -->|MISS| Router{Sync_or_Enqueue}
  Router -->|capacity_available| Workers[Audit_Worker_Pool]
  Router -->|saturated| Queue[Redis_BullMQ_or_SQS]
  Queue --> Workers
  Workers --> Outbound[Outbound_HTTP_fetch]
  Workers --> Cache
  Workers --> Jobs[(Job_Results_Redis_TTL)]
  API --> Jobs
  API --> Metrics[Metrics_Logs_Traces]
```

## Data flow

1. **Ingress** — Client hits Edge → API. Attach/propagate `X-Request-Id`.
2. **Validate** — Same Task A rules: http(s) only, SSRF blocks for private/reserved hosts.
3. **Rate limit** — Sliding window per customer key in Redis. Exceed → `429 RATE_LIMITED` + `Retry-After`.
4. **Cache lookup** — Key = normalized URL. HIT → return `200` with `X-Cache: HIT` (SLA-friendly path).
5. **Admission (MISS)**
   - If a worker slot is available → **sync audit** (timed fetch + parse) → write Redis cache → `200` + `X-Cache: MISS`.
   - If saturated → **enqueue** job → `202 Accepted` + `jobId` + poll URL (and optional webhook).
6. **Workers** — Consume queue / run sync work; enforce per-host concurrency; write job results to Redis with TTL; populate audit cache on success.
7. **Job poll** — `GET /api/jobs/:id` reads Redis job status (`queued` | `running` | `succeeded` | `failed`).

## Queueing strategy

| Mode | When | Client sees |
| --- | --- | --- |
| Sync | Cache miss + free worker capacity | `200` audit payload |
| Async enqueue | Cache miss + pool saturated | `202` + `jobId` |
| Reject / backpressure | Queue depth or lag above hard limit | `503` with retry guidance |

- **Retries:** transient fetch failures with exponential backoff + jitter; max attempts then **DLQ**.
- **Idempotency:** job key derived from `(customerKey, normalizedUrl, optional Idempotency-Key)` to avoid duplicate work during retries.
- **Priority (optional later):** paid tiers ahead of free; not required for the baseline design.

## Where state lives

| State | Store | Lifetime |
| --- | --- | --- |
| Rate-limit counters | Redis | Window duration |
| Audit cache | Redis | `CACHE_TTL_SECONDS` (configurable) |
| Job queue / retries | Redis BullMQ **or** SQS | Until completed / DLQ |
| Job results | Redis | Short TTL (e.g. 15–60 min) |
| Config / feature flags | Env (+ optional flag service) | Deploy / flag change |
| Durable relational DB | **Not required** for MVP scale path | — |

APIs and workers remain **stateless**. All coordination and shared memory go through Redis (and the queue backend).

## Why Task A alone is not enough

Task A’s in-memory cache and rate limiter work on a warm single isolate. At 500 concurrent requests across many instances:

- Cache hits are inconsistent (no shared store).
- Rate limits are per-instance (easy to bypass under load balancing).
- Serverless concurrency and cold starts make p95 SLA hard to guarantee under burst.

The architecture above keeps Task A’s **API contract and validation discipline**, and moves **state + burst absorption** to shared infrastructure.
