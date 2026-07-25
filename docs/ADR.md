# Technology Decision Record (ADR)

Decisions for scaling Page Pulse to 10k audits/day with 500-concurrent bursts and a p95 ≤ 2s SLA on cache hits / warm sync paths.

Each entry: **Choice → Rejected alternative → Why**.

---

## ADR-1 — API hosting: container fleet (Fly.io or AWS ECS)

**Choice:** Run the Hono/Node API (and workers) as a **container fleet** with explicit concurrency and horizontal autoscaling.

**Rejected:** Pure **Vercel serverless** (or similar request-scoped isolates) as the primary audit execution plane.

**Why:** Burst control and warm capacity matter more than average RPS. Containers give predictable process pools, shared connection reuse to Redis, and clearer concurrency budgets (fleet-wide ~500). Serverless is excellent for the Task A demo and static UI, but instance fan-out + cold starts + opaque concurrency make a customer-facing p95 SLA under a 500-burst unreliable and expensive to reason about.

---

## ADR-2 — Shared store for cache and rate limits: Redis

**Choice:** **Redis** for audit cache, sliding-window rate limits, and short-lived job results.

**Rejected:** Process-local **in-memory `Map`** (Task A default).

**Why:** Multiple API/worker instances must agree on “already audited” and “this customer is limited.” In-memory state splits across replicas, so cache hit rate collapses and rate limits become leaky under a load balancer. Redis gives TTL-native cache semantics and fast atomic counters. A full RDBMS is unnecessary for this workload’s ephemeral state.

---

## ADR-3 — Burst absorption: queue (BullMQ on Redis, or SQS)

**Choice:** A **work queue** between admission and workers — **BullMQ** when Redis is already required; **SQS** if ops prefers a fully managed multi-AZ queue with zero Redis queue coupling.

**Rejected:** **Only in-request processing** (hold every HTTP connection until fetch completes, no queue).

**Why:** 500 concurrent audits are outbound HTTP-bound. Without a queue, saturation becomes cascading timeouts and thread/connection exhaustion on the API. A queue load-levels bursts, enables retries/DLQ, and lets the API return `202` instead of unbounded waits. We reject “no queue” because it fails the burst story even when daily volume is tiny.

---

## ADR-4 — Admission: sync + async hybrid

**Choice:** **Hybrid admission** — sync when a worker slot is free; enqueue + `202` when saturated.

**Rejected A:** **Always async** (every audit is a job).  
**Rejected B:** **Always sync** (never enqueue).

**Why:** Always-async hurts interactive UX and makes the p95 ≤ 2s SLA awkward for cacheable/warm work that could return immediately. Always-sync melts under burst (queueing on the request thread, tail latency blowups). Hybrid preserves fast paths for HIT/warm capacity and uses the queue as a safety valve.

---

## ADR-5 — Observability: OpenTelemetry + metrics backend

**Choice:** **OpenTelemetry** instrumentation exporting to **Prometheus/Grafana** or a managed APM (**Datadog** / equivalent).

**Rejected:** **Console-only structured JSON logs** (Task A baseline).

**Why:** At this scale you need RED metrics, cache hit ratio, queue depth, and SLA burn alerts — not only searchable logs. Logs remain necessary for incident forensics (`requestId` correlation), but alone they do not support timely alerting on p95 or queue lag. OTel keeps vendor flexibility; Prometheus/Grafana is cost-efficient; Datadog is the faster ops path if budget allows.
