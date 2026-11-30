import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface ServerSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceFlags: string;
  method: string;
  route: string;
  statusCode: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
}

@Injectable()
export class OtlpTraceExporterService {
  private readonly logger = new Logger(OtlpTraceExporterService.name);

  constructor(private readonly config: ConfigService) {}

  async exportServerSpan(span: ServerSpan): Promise<void> {
    const endpoint = this.config.get<string>('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT');
    if (!endpoint) return;

    const url = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/$/, '')}/v1/traces`;
    const payload = {
      resourceSpans: [{
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'momentia-api' } }],
        },
        scopeSpans: [{
          scope: { name: 'momentia.api.http' },
          spans: [{
            traceId: span.traceId,
            spanId: span.spanId,
            ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
            traceState: '',
            flags: Number.parseInt(span.traceFlags, 16),
            name: `${span.method} ${span.route}`,
            kind: 2,
            startTimeUnixNano: span.startTimeUnixNano,
            endTimeUnixNano: span.endTimeUnixNano,
            attributes: [
              { key: 'http.request.method', value: { stringValue: span.method } },
              { key: 'http.route', value: { stringValue: span.route } },
              { key: 'http.response.status_code', value: { intValue: span.statusCode } },
            ],
            status: { code: span.statusCode >= 500 ? 2 : 1 },
          }],
        }],
      }],
    };

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) this.logger.warn(`OTLP trace export returned HTTP ${response.status}.`);
    } catch {
      this.logger.warn('OTLP trace export failed; request handling was not affected.');
    }
  }
}
