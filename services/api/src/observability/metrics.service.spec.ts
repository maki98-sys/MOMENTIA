import { MetricsService } from './metrics.service';

describe('MetricsService', () => {
  it('records HTTP counters and latency using bounded labels', async () => {
    const service = new MetricsService();
    service.recordHttpRequest('GET', '/api/v1/profiles/:id', 200, 125);

    const output = await service.metrics();
    expect(output).toContain('momentia_http_requests_total');
    expect(output).toContain('route="/api/v1/profiles/:id"');
    expect(output).toContain('status_code="200"');
    expect(output).toContain('momentia_http_request_duration_seconds');
    expect(output).toContain('0.125');
    expect(service.contentType()).toContain('text/plain');
  });

  it('records PostgreSQL operation counters and latency with bounded labels', async () => {
    const service = new MetricsService();
    service.recordDatabaseOperation('query', 'success', 20);
    service.recordDatabaseOperation('transaction', 'error', 250);

    const output = await service.metrics();
    expect(output).toContain('momentia_database_operations_total');
    expect(output).toContain('operation="query"');
    expect(output).toContain('outcome="success"');
    expect(output).toContain('momentia_database_operation_duration_seconds');
    expect(output).toContain('operation="transaction"');
    expect(output).toContain('outcome="error"');
  });
  it('records Redis lifecycle counters and latency with bounded labels', async () => {
    const service = new MetricsService();
    service.recordRedisOperation('publisher_connect', 'success', 15);
    service.recordRedisOperation('adapter_setup', 'error', 30);

    const output = await service.metrics();
    expect(output).toContain('momentia_redis_lifecycle_operations_total');
    expect(output).toContain('operation="publisher_connect"');
    expect(output).toContain('outcome="success"');
    expect(output).toContain('momentia_redis_lifecycle_operation_duration_seconds');
    expect(output).toContain('operation="adapter_setup"');
    expect(output).toContain('outcome="error"');
  });
});
