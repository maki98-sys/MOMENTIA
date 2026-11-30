# Momentia API observability and alert rules

## Included instrumentation

The API exposes Prometheus metrics at `GET /api/v1/ops/metrics`. The endpoint returns 404 until `METRICS_BEARER_TOKEN` is configured and requires that token as a Bearer credential. In production the environment validator requires a token of at least 32 characters.

The application currently records:

- `momentia_http_requests_total`, labelled by method, route template and status code.
- `momentia_http_request_duration_seconds`, a request-duration histogram using the same bounded labels.
- Default Node.js/process metrics with the `momentia_` prefix.
- Structured completion logs with request ID, method, route template, status and duration. Request bodies, query strings, authorization headers and user IDs are deliberately excluded.

Unmatched routes share the `unmatched` label. Do not replace route templates with raw request paths; that can introduce identifiers, personal data and unbounded metric cardinality.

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

These are conservative starting thresholds, not measured Momentia SLOs. Revisit them after collecting representative staging/production traffic. The rules do not configure notification delivery; an Alertmanager or equivalent receiver, routing policy, ownership and escalation contacts must be configured separately.

## Operator response

1. Confirm the alert is not caused by a Prometheus/network scrape failure alone.
2. Check API readiness and deployment health, then inspect recent deploys and dependency health (PostgreSQL, Redis and object storage where applicable).
3. Use the `x-request-id` from a failing client report to correlate the structured API completion log. Do not request or log raw authorization headers, tokens, photo URLs containing credentials, request bodies or personal data.
4. For 5xx spikes, group failures by route template and status code; roll back only when a recent release is strongly implicated and the rollback procedure is known.
5. For latency, inspect database saturation/slow queries, Redis connectivity, storage calls and worker backlog before increasing capacity.
6. Record start/end time, impact, mitigation and follow-up actions in the incident record.

## Current limitations

- Rules are repository artifacts only; no Prometheus server, Alertmanager, hosted dashboard or notification channel has been provisioned.
- Logs are structured application output but are not yet shipped to a durable centralized log service.
- Request IDs support log correlation but distributed trace propagation/export is not implemented yet.
- No production token has been created. Provision `METRICS_BEARER_TOKEN` only in the deployment secret manager when the deployment environment is selected.
