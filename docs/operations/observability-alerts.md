# Momentia API observability and alert rules

## Instrumentation currently implemented

The API exposes Prometheus metrics at `GET /api/v1/ops/metrics`. The endpoint returns 404 until `METRICS_BEARER_TOKEN` is configured and requires that token as a Bearer credential. In production the environment validator requires a token of at least 32 characters.

The application currently records:

- `momentia_http_requests_total` and `momentia_http_request_duration_seconds`, labelled by method, route template and status code.
- Default Node.js/process metrics with the `momentia_` prefix.
- `momentia_database_operations_total` and `momentia_database_operation_duration_seconds` for PostgreSQL query, transaction and ping operations, with bounded operation/outcome labels.
- `momentia_redis_lifecycle_operations_total` and `momentia_redis_lifecycle_operation_duration_seconds` for Redis publisher/subscriber connection, Socket.IO adapter setup and graceful disconnect lifecycle, with bounded operation/outcome labels.
- Structured HTTP completion logs with request ID, W3C trace ID/span ID, method, route template, status and duration. Request bodies, query strings, authorization headers and user IDs are deliberately excluded.
- W3C `traceparent` propagation at the HTTP boundary and optional OTLP/HTTP server-span export when `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is configured.

Unmatched routes share the `unmatched` label. Do not replace route templates with raw request paths; that can introduce identifiers, personal data and unbounded metric cardinality.

Redis metrics cover adapter lifecycle only. Redis commands and Socket.IO pub/sub messages are not individually instrumented. Trace export currently covers inbound HTTP server spans; PostgreSQL/Redis dependency spans are not implemented.

## Prometheus scrape prerequisites

Configure the Prometheus deployment to scrape the API using the job name `momentia-api`, and supply the bearer token through the deployment's secret mechanism. Do not commit the token or place it in a public scrape configuration.

Example scrape stanza (inject the secret at deployment time):

```yaml
scrape_configs:
  - job_name: momentia-api
    metrics_path: /api/v1/ops/metrics
    scheme: https
    static_configs:
      - targets: ["<api-host>:<port>"]
    authorization:
      type: Bearer
      credentials_file: /run/secrets/momentia_metrics_bearer_token
```

Replace the target placeholder with the real API host and port. The API must be reachable from Prometheus over the configured network. Keep TLS verification enabled.

## Alert rules

The starter rules live in `ops/prometheus/alerts.yml`:

| Alert | Initial threshold | Meaning |
| --- | --- | --- |
| `MomentiaApiTargetDown` | scrape unavailable for 2 minutes | Prometheus cannot reach the API metrics endpoint |
| `MomentiaApiHigh5xxRate` | 5xx ratio above 5% for 5 minutes | Elevated server-side failures |
| `MomentiaApiHighP95Latency` | aggregate p95 above 1.5 s for 10 minutes | Sustained API latency |
| `MomentiaDatabaseOperationErrors` | PostgreSQL operation error ratio above 2% for 5 minutes | Database query, transaction or ping failures |
| `MomentiaRedisLifecycleErrors` | any failed lifecycle operation over the last 10 minutes | Redis adapter connection, setup or shutdown failure |

These are conservative starting thresholds, not measured Momentia SLOs. Revisit them after collecting representative staging/production traffic. The rules do not configure notification delivery; an Alertmanager or equivalent receiver, routing policy, ownership and escalation contacts must be configured separately.

## Trace collector prerequisites

When a collector is selected, configure `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` as its OTLP/HTTP traces endpoint (or base endpoint; the API appends `/v1/traces` when needed). Production requires HTTPS. Provision the endpoint through deployment configuration, never in source control. Export is best-effort with a short timeout and does not block request handling.

## Operator response

1. Confirm the alert is not caused by a Prometheus/network scrape failure alone.
2. Check API readiness and deployment health, then inspect recent deploys and dependency health (PostgreSQL, Redis and object storage where applicable).
3. Use the `x-request-id` or W3C trace ID from a failing client report to correlate structured logs and exported server spans. Do not request or log raw authorization headers, tokens, photo URLs containing credentials, request bodies or personal data.
4. For 5xx spikes, group failures by route template and status code; roll back only when a recent release is strongly implicated and the rollback procedure is known.
5. For latency, inspect database operation latency/errors, Redis lifecycle failures, storage calls and worker backlog before increasing capacity.
6. Record start/end time, impact, mitigation and follow-up actions in the incident record.

## Deferred external setup and current limitations

The following are intentionally deferred to the consolidated final configuration pass:

- Provisioning Prometheus, Alertmanager, dashboards, durable log aggregation and notification destinations.
- Creating and securely injecting `METRICS_BEARER_TOKEN` and the OTLP collector endpoint.
- Selecting a hosted/self-managed telemetry backend, retention period, access controls and data residency.
- Verifying scrape, alert delivery, trace ingestion and operational runbooks in the deployed environment.

The repository contains instrumentation, starter alert rules and deployment guidance; it does not claim that a production monitoring stack has been provisioned. Redis command/pub-sub traffic and database/Redis dependency tracing remain outside current instrumentation.
