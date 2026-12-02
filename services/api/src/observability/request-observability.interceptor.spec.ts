import { Logger, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { MetricsService } from './metrics.service';
import { OtlpTraceExporterService } from './otlp-trace-exporter.service';
import { RequestObservabilityInterceptor } from './request-observability.interceptor';

describe('RequestObservabilityInterceptor', () => {
  afterEach(() => jest.restoreAllMocks());

  function createContext(traceparent?: string) {
    const request = {
      method: 'GET',
      path: '/api/v1/profiles/private-id',
      baseUrl: '/api/v1',
      route: { path: '/profiles/:profileId' },
      query: { email: 'private@example.com', token: 'secret' },
      headers: {
        authorization: 'Bearer secret',
        ...(traceparent ? { traceparent } : {}),
      },
    };
    const setHeader = jest.fn();
    const response = { setHeader, statusCode: 200 };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    return { context, setHeader, response };
  }

  it('adds request and W3C trace context, records bounded route metrics and logs no sensitive values', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const recordHttpRequest = jest.fn();
    const metrics = { recordHttpRequest } as unknown as MetricsService;
    const { context, setHeader } = createContext(
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    );
    const next = { handle: () => of({ ok: true }) } as CallHandler;

    await expect(firstValueFrom(
      new RequestObservabilityInterceptor(metrics, { exportServerSpan: jest.fn().mockResolvedValue(undefined) } as unknown as OtlpTraceExporterService).intercept(context, next),
    )).resolves.toEqual({ ok: true });

    expect(setHeader).toHaveBeenCalledWith('x-request-id', expect.any(String));
    const traceHeader = setHeader.mock.calls.find(([name]) => name === 'traceparent')?.[1] as string;
    expect(traceHeader).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    expect(traceHeader).not.toContain('00f067aa0ba902b7');
    expect(recordHttpRequest).toHaveBeenCalledWith('GET', '/api/v1/profiles/:profileId', 200, expect.any(Number));
    expect(log).toHaveBeenCalledTimes(1);
    const record = JSON.parse(String(log.mock.calls[0][0])) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: 'http.request.completed',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentSpanId: '00f067aa0ba902b7',
      method: 'GET',
      route: '/api/v1/profiles/:profileId',
      statusCode: 200,
    });
    expect(record.requestId).toEqual(expect.any(String));
    expect(record.spanId).toEqual(expect.any(String));
    expect(record.durationMs).toEqual(expect.any(Number));
    expect(JSON.stringify(record)).not.toContain('private@example.com');
    expect(JSON.stringify(record)).not.toContain('secret');
    expect(JSON.stringify(record)).not.toContain('private-id');
  });

  it('starts a new trace when the incoming traceparent is malformed', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const metrics = { recordHttpRequest: jest.fn() } as unknown as MetricsService;
    const { context, setHeader } = createContext('invalid-trace-context');
    const next = { handle: () => of(null) } as CallHandler;

    await firstValueFrom(new RequestObservabilityInterceptor(metrics, { exportServerSpan: jest.fn().mockResolvedValue(undefined) } as unknown as OtlpTraceExporterService).intercept(context, next));

    const traceHeader = setHeader.mock.calls.find(([name]) => name === 'traceparent')?.[1] as string;
    expect(traceHeader).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
    const record = JSON.parse(String(log.mock.calls[0][0])) as Record<string, unknown>;
    expect(record).not.toHaveProperty('parentSpanId');
  });

  it('uses a bounded fallback label when a route template is unavailable', async () => {
    const recordHttpRequest = jest.fn();
    const metrics = { recordHttpRequest } as unknown as MetricsService;
    const request = {
      method: 'GET',
      path: '/profiles/secret-id',
      baseUrl: '',
      route: undefined,
      headers: {},
    };
    const response = { setHeader: jest.fn(), statusCode: 404 };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ExecutionContext;
    const next = { handle: () => of(null) } as CallHandler;

    await firstValueFrom(new RequestObservabilityInterceptor(metrics, { exportServerSpan: jest.fn().mockResolvedValue(undefined) } as unknown as OtlpTraceExporterService).intercept(context, next));
    expect(recordHttpRequest).toHaveBeenCalledWith('GET', 'unmatched', 404, expect.any(Number));
  });
});
