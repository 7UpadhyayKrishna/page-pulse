# Failure Mode Analysis

The three most likely failure modes at **10k/day · 500 concurrent burst · latency SLA**, and how Page Pulse mitigates each.

---

## 1. Outbound fetch storms / slow or hostile target sites

**Why likely:** Every audit performs outbound HTTP. Bursts amplify slow TTFs, redirect chains, large bodies, and a few “popular” URLs stampeded after a cache expire. Targets can also rate-limit or stall us.

**Symptoms:** Rising `TIMEOUT` / `FETCH_FAILED`, p95/p99 latency climb, worker slot exhaustion, growing queue depth, elevated `202` ratio.

**Mitigations:**

- Hard **per-request timeouts** and **max response bytes** (already in Task A DNA).
- **Fleet-wide concurrency cap** (~500) plus **per-host concurrency limits** and **circuit breakers** (open after error/latency thresholds; short-circuit to fail fast).
- **Cache TTL** so identical URLs do not refetch within the window; stampede protection (single-flight / lock per cache key).
- Admission **backpressure**: enqueue (`202`) or reject (`503`) rather than unbounded sync waits.
- Structured error codes so clients and alerts distinguish timeout vs validation vs upstream failure.

---

## 2. Redis unavailable or partitioned

**Why likely:** Redis becomes the coordination plane (cache, rate limit, job results, optionally BullMQ). Network blips, failover, or misconfig hit every request path.

**Symptoms:** Spike in Redis errors/latency; either traffic overload (if limits fail open wrongly) or mass `503` (if everything fail-closed); cache miss storm after empty cache.

**Mitigations:**

- **Policy split:**
  - **Rate limit → fail-closed** (prefer `503`/`429` over unprotected flood).
  - **Cache → fail-open** (serve uncached with degraded latency rather than hard-down for reads), with worker caps still enforced.
- **Timeouts on all Redis calls**; never block workers indefinitely on Redis.
- **HA Redis** (managed primary/replica or cluster) + connection pooling.
- **Feature flag** to degrade to async-only or cache-bypass modes during incidents.
- Alert on Redis error rate and p99 command latency before customer SLA burns.

---

## 3. Worker pool saturation / queue backup

**Why likely:** Average load is tiny, but marketing spikes, retries, and slow targets can fill 500 slots and grow the queue. Without ops visibility, lag becomes silent SLA breach for async customers and sync timeouts for the rest.

**Symptoms:** High in-flight count, queue depth and **oldest job age** rising, DLQ growth, sync path mostly returning `202`/`503`, customer complaints about “stuck” audits.

**Mitigations:**

- **Admission control** with explicit sync vs enqueue thresholds; hard max queue depth.
- **Retries with jitter** + **DLQ** for poison URLs; operator replay tooling.
- **Autoscaling workers** on concurrency utilization and queue depth (scale out before lag SLO breach).
- Alerts on **queue lag**, **DLQ count**, and **`202` ratio** (saturation signal), not only HTTP 5xx.
- Customer-visible job status (`queued`/`running`/`failed`) so async is a contract, not a black hole.
