# Observability and Rollback Plan

Operational playbook for the scaled Page Pulse architecture.

## What we monitor

### Golden request signals

| Metric | Why |
| --- | --- |
| Request rate (by route) | Traffic / burst detection |
| Error rate by code (`TIMEOUT`, `RATE_LIMITED`, `FETCH_FAILED`, `VALIDATION_ERROR`, 5xx) | Distinguishes client vs dependency vs capacity |
| Latency p50 / **p95** / p99 (sync path) | **SLA**: p95 ≤ 2s for HIT + warm sync |
| Cache hit ratio | Primary lever for SLA and outbound load |
| `202` ratio (async admission) | Saturation indicator |

### System / dependency signals

| Metric | Why |
| --- | --- |
| In-flight audits (fleet) | Concurrency budget (~500) |
| Queue depth, oldest job age | Burst absorption health |
| DLQ count | Poison / persistent failures |
| Redis command latency + errors | Coordination plane health |
| Outbound success rate / per-host error rate | Target-site and circuit-breaker health |
| Worker CPU / event-loop lag | Undersized pool or parse hotspots |

### Logs and traces

- **Structured JSON logs** with `requestId`, `clientKey`, `cached`, `jobId`, status, duration.
- **OpenTelemetry traces** spanning API → Redis → queue → worker → outbound fetch.
- Correlate customer reports via `X-Request-Id`.

## What we alert on

| Alert | Condition (example) | Severity |
| --- | --- | --- |
| SLA burn | Sync p95 > 2s for 5 minutes | Page |
| Error spike | 5xx or `FETCH_FAILED`/`TIMEOUT` rate > threshold for 5m | Page / high |
| Redis down | Redis error rate or timeouts elevated | Page |
| Queue lag | Oldest job age > SLO (e.g. 60s) or depth > hard limit | High |
| DLQ growth | DLQ count increasing | High |
| Saturation | `202` ratio > threshold while queue lag rising | High |
| Rate-limit storm | Unusual `429` spike (may be abuse or misconfig) | Medium |

Alerts should page on **customer-visible** symptoms (SLA, 5xx, Redis hard-down) and ticket on early capacity signals (queue lag, saturation).

## Rollback a bad deploy

### Principles

- **Immutable artifacts** — every deploy is a tagged container image / release.
- **Traffic shift**, not in-place mutate — blue/green or instant reverse to previous release on Fly/ECS.
- **Fast verify** — smoke before and after rollback.

### Steps

1. **Detect** — SLA/error alerts or canary failure (elevated 5xx, latency, Redis errors).
2. **Halt rollout** — stop progressive traffic to the new version.
3. **Rollback traffic** — point the service to the **previous known-good image/tag** (one command / console action). Prefer reverse of the last traffic shift over “hotfix forward” during a sev.
4. **Optional degrade flags** (if rollback alone is not enough):
   - Force **async-only** admission (protect sync SLA).
   - **Cache-prefer** / extend TTL temporarily.
   - Disable a bad feature path behind a flag.
5. **Verify**
   - `GET /api/health`
   - Synthetic audit of a known URL (expect cache HIT on second call)
   - Check p95, error rate, queue depth return to baseline
6. **Postmortem** — keep the bad artifact for forensics; fix forward in a new release.

### Deploy safety nets

- CI must pass (typecheck + tests) before promote.
- Canary a small % of traffic when changing worker concurrency, Redis schema/key formats, or admission logic.
- Keep Redis key changes **backward compatible** across one release (dual-read if needed) so rollback does not corrupt cache/rate-limit state.
