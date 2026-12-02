import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();
  private readonly requests: Counter<string>;
  private readonly duration: Histogram<string>;
  private readonly databaseOperations: Counter<string>;
  private readonly databaseDuration: Histogram<string>;
  private readonly redisOperations: Counter<string>;
  private readonly redisDuration: Histogram<string>;
  private readonly moderationOperations: Counter<string>;

  constructor() {
    this.registry.setDefaultLabels({ service: 'momentia-api' });
    collectDefaultMetrics({ register: this.registry, prefix: 'momentia_' });
    this.requests = new Counter({
      name: 'momentia_http_requests_total',
      help: 'Total completed HTTP requests.',
      labelNames: ['method', 'route', 'status_code'],
      registers: [this.registry],
    });
    this.duration = new Histogram({
      name: 'momentia_http_request_duration_seconds',
      help: 'HTTP request duration in seconds.',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    this.databaseOperations = new Counter({
      name: 'momentia_database_operations_total',
      help: 'Completed PostgreSQL operations.',
      labelNames: ['operation', 'outcome'],
      registers: [this.registry],
    });
    this.databaseDuration = new Histogram({
      name: 'momentia_database_operation_duration_seconds',
      help: 'PostgreSQL operation duration in seconds.',
      labelNames: ['operation', 'outcome'],
      buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    this.redisOperations = new Counter({
      name: 'momentia_redis_lifecycle_operations_total',
      help: 'Redis connection, adapter setup, and shutdown operations.',
      labelNames: ['operation', 'outcome'],
      registers: [this.registry],
    });
    this.moderationOperations = new Counter({
      name: 'momentia_moderation_operations_total',
      help: 'Committed moderation reports and review decisions.',
      labelNames: ['operation', 'outcome'],
      registers: [this.registry],
    });
    this.redisDuration = new Histogram({
      name: 'momentia_redis_lifecycle_operation_duration_seconds',
      help: 'Redis lifecycle operation duration in seconds.',
      labelNames: ['operation', 'outcome'],
      buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
  }

  recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number): void {
    const labels = { method, route, status_code: String(statusCode) };
    this.requests.inc(labels);
    this.duration.observe(labels, Math.max(0, durationMs) / 1000);
  }

  recordDatabaseOperation(operation: 'query' | 'transaction' | 'ping', outcome: 'success' | 'error', durationMs: number): void {
    const labels = { operation, outcome };
    this.databaseOperations.inc(labels);
    this.databaseDuration.observe(labels, Math.max(0, durationMs) / 1000);
  }

  recordRedisOperation(
    operation: 'publisher_connect' | 'subscriber_connect' | 'adapter_setup' | 'publisher_disconnect' | 'subscriber_disconnect',
    outcome: 'success' | 'error',
    durationMs: number,
  ): void {
    const labels = { operation, outcome };
    this.redisOperations.inc(labels);
    this.redisDuration.observe(labels, Math.max(0, durationMs) / 1000);
  }

  recordModerationOperation(operation: 'report_submitted' | 'review_decision', outcome: 'open' | 'reviewing' | 'resolved' | 'dismissed'): void {
    this.moderationOperations.inc({ operation, outcome });
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  contentType(): string {
    return this.registry.contentType;
  }
}
