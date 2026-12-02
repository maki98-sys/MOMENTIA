# Worker scheduling, deployment prerequisites and secret rotation

## Scope

This document is the provider-neutral deployment contract for Momentia's internal workers. It does not create or activate a scheduler. The concrete scheduler, container platform, secret manager, network policy and deployment environment will be selected together during the final manual configuration pass.

The machine-readable inventory is `ops/scheduler/jobs.yaml`. Its cron expressions are UTC and are a starting schedule, not a production SLO.

## Scheduled jobs

| Job | Endpoint | Cadence | Credential |
| --- | --- | --- | --- |
| Push outbox dispatch | `POST /api/v1/internal/notifications/push/dispatch` | 1 minute | `NOTIFICATION_WORKER_TOKEN` |
| Push stale lease recovery | `POST /api/v1/internal/notifications/push/recover-stale` | 3 minutes | `NOTIFICATION_WORKER_TOKEN` |
| Event reminder enqueue | `POST /api/v1/internal/events/queue-reminders` | 15 minutes | `NOTIFICATION_WORKER_TOKEN` |
| Event archive | `POST /api/v1/internal/events/archive-ended` | hourly | `EVENTS_WORKER_TOKEN` |
| Billing webhook processing | `POST /api/v1/internal/billing/webhooks/process` | 1 minute | `BILLING_WORKER_TOKEN` |
| Billing stale lease recovery | `POST /api/v1/internal/billing/webhooks/recover-stale` | 5 minutes | `BILLING_WORKER_TOKEN` |
| Expired auth-session cleanup | `POST /api/v1/internal/auth/sessions/cleanup` | hourly | `AUTH_SESSION_WORKER_TOKEN` |
| Stale Social Audio presence cleanup | `POST /api/v1/internal/audio/cleanup-stale-participants` | 1 minute, optional | `AUDIO_WORKER_TOKEN` |

Every scheduled request must use HTTPS, send the credential in `x-worker-token`, use bounded request timeouts, and record only job ID, start/end time, outcome and non-sensitive counts. Never put tokens in URLs, scheduler labels, command-line arguments, logs or committed configuration.

GitHub Actions scheduled workflows have a minimum practical cron interval of 5 minutes and are not suitable for the 1-minute push dispatch or webhook processing jobs. Select a scheduler that supports the required cadence; do not silently stretch those jobs to 5 minutes.

## Continuous workers

- Account deletion is a claim/execute/complete workflow. A dedicated worker should poll `POST /api/v1/internal/deletions/claim` with a stable worker ID, execute the claimed work, then call `POST /api/v1/internal/deletions/:requestId/complete`. Use `ACCOUNT_DELETION_WORKER_TOKEN`. Preserve idempotency and lease semantics; do not treat this as a single cron request.
- Media processing runs as the separate media-worker process/container. It needs its own runtime, storage access and FFmpeg dependencies. Follow the existing media-worker deployment hardening guides.

## Secret inventory for the final configuration pass

Create high-entropy secrets in the chosen secret manager. Production worker bearer tokens must be at least 32 characters. The following names are consumed by the current API/runtime:

| Variable | Purpose / notes |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URI; required |
| `MOMENTIA_SESSION_SECRET` | Momentia session signing secret; required, minimum 32 characters |
| `PUSH_TOKEN_ENCRYPTION_KEY` | Base64-encoded 32-byte encryption key for push credentials |
| `NOTIFICATION_WORKER_TOKEN` | Push dispatch/recovery and event reminder scheduling |
| `EVENTS_WORKER_TOKEN` | Event archival worker |
| `BILLING_WORKER_TOKEN` | Internal billing webhook processing/recovery |
| `AUTH_SESSION_WORKER_TOKEN` | Expired auth-session cleanup |
| `ACCOUNT_DELETION_WORKER_TOKEN` | Account deletion worker |
| `AUDIO_WORKER_TOKEN` | Optional scheduled Social Audio presence cleanup |
| `MEDIA_WORKER_TOKEN` | Media worker authentication |
| `METRICS_BEARER_TOKEN` | Protects Prometheus metrics endpoint; minimum 32 characters |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Optional OTLP/HTTP trace collector endpoint; HTTPS in production |
| `AUDIO_REDIS_URL` | Redis/Rediss URL; required for production multi-instance Social Audio |
| `FIREBASE_PROJECT_ID` | Firebase Auth project, or configure the complete generic OIDC tuple instead |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI` | Alternative generic OIDC configuration; configure all three together |
| `MEDIA_STORAGE_PROVIDER`, `MEDIA_S3_BUCKET`, `MEDIA_S3_REGION`, `MEDIA_S3_ENDPOINT`, `MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY` | S3-compatible storage configuration when selected |
| `MOMENTIA_MODERATOR_USER_IDS` | Explicit moderator UUID allowlist; restrict and audit changes |
| `DATABASE_SSL`, `DATABASE_POOL_MAX`, `DATABASE_STATEMENT_TIMEOUT_MS`, `DATABASE_QUERY_TIMEOUT_MS`, `DATABASE_IDLE_TRANSACTION_TIMEOUT_MS`, `CORS_ORIGINS` | Environment-specific runtime controls |

Do not create production values yet. The Firebase/OIDC choice, Redis host, storage provider, scheduler, collector and secret manager remain deployment decisions for the final pass.

## Rotation procedure

1. Identify every consumer of the secret and the deployment environment.
2. Generate a new value in the secret manager; do not paste it into source control or chat.
3. If the consumer supports overlap, deploy acceptance of the new value before revoking the old one. If overlap is not supported, schedule a controlled coordinated rotation.
4. Update the scheduler/worker and API secret references together; verify one authenticated request per worker route.
5. Confirm rejected old credentials, successful new credentials, and absence of secret values in logs.
6. Record owner, rotation date, affected services and next review date in the organization's restricted secret inventory.

Rotate immediately after suspected exposure, staff/access changes, or a provider/security incident. Set a recurring review cadence once the hosting and compliance requirements are selected.

## Deployment safety checklist

- Keep internal worker routes private to the scheduler/worker network where possible; HTTPS and bearer tokens are still required.
- Use separate tokens per worker role as listed above. Never reuse a human login token.
- Apply least-privilege network egress and database permissions.
- Configure scheduler retries with exponential backoff and jitter; avoid overlapping executions unless the worker's lease/idempotency behavior explicitly supports it.
- Alert on repeated non-2xx responses, missed schedules, growing outboxes/dead-letter queues and stale leases.
- Set request timeouts longer than normal batch duration but shorter than the scheduler's execution limit.
- Provision readiness checks, logs, metrics and traces before opening public traffic.
- Back up the database and verify restoration before treating production deployment as complete.

## Deferred items

The following are intentionally left for the consolidated final setup: choosing the hosting/scheduler/secret providers; creating production secrets; configuring private networking, TLS and DNS; deploying API and workers; provisioning Redis, PostgreSQL and object storage; setting scheduler jobs live; and executing end-to-end credential rotation and failure-recovery drills.
