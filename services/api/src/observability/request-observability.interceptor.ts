import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { finalize, type Observable } from 'rxjs';
import { MetricsService } from './metrics.service';
import { OtlpTraceExporterService } from './otlp-trace-exporter.service';

interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: string;
  parentSpanId?: string;
}

function createTraceContext(header: string | string[] | undefined): TraceContext {
  const value = typeof header === 'string' ? header : undefined;
  const match = value?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i);
  if (match && !/^0{32}$/i.test(match[1]) && !/^0{16}$/i.test(match[2])) {
    return {
      traceId: match[1].toLowerCase(),
      spanId: randomBytes(8).toString('hex'),
      traceFlags: match[3].toLowerCase(),
      parentSpanId: match[2].toLowerCase(),
    };
  }

  return {
    traceId: randomUUID().replace(/-/g, ''),
    spanId: randomBytes(8).toString('hex'),
    traceFlags: '00',
  };
}

@Injectable()
export class RequestObservabilityInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HttpRequest');

  constructor(
    private readonly metrics: MetricsService,
    private readonly traceExporter: OtlpTraceExporterService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const requestId = randomUUID();
    const trace = createTraceContext(request.headers.traceparent);
    const startedAt = Date.now();

    response.setHeader('x-request-id', requestId);
    response.setHeader('traceparent', `00-${trace.traceId}-${trace.spanId}-${trace.traceFlags}`);

    return next.handle().pipe(
      finalize(() => {
        const routePath = request.route?.path;
        const route = typeof routePath === 'string'
          ? `${request.baseUrl ?? ''}${routePath}`
          : 'unmatched';
        const durationMs = Math.max(0, Date.now() - startedAt);
        this.metrics.recordHttpRequest(request.method, route, response.statusCode, durationMs);
        void this.traceExporter.exportServerSpan({
          traceId: trace.traceId,
          spanId: trace.spanId,
          ...(trace.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
          traceFlags: trace.traceFlags,
          method: request.method,
          route,
          statusCode: response.statusCode,
          startTimeUnixNano: String(startedAt * 1_000_000),
          endTimeUnixNano: String(Date.now() * 1_000_000),
        });
        this.logger.log(JSON.stringify({
          event: 'http.request.completed',
          requestId,
          traceId: trace.traceId,
          spanId: trace.spanId,
          ...(trace.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
          method: request.method,
          route,
          statusCode: response.statusCode,
          durationMs,
        }));
      }),
    );
  }
}
