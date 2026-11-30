import { Logger, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { MetricsService } from './metrics.service';
import { RequestObservabilityInterceptor } from './request-observability.interceptor';

describe('RequestObservabilityInterceptor', () => {
  afterEach(() => jest.restoreAllMocks());

  it('adds a request id, records bounded route metrics and logs no sensitive values', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const recordHttpRequest = jest.fn();
    const metrics = { recordHttpRequest } as unknown as MetricsService;
    const request = {
      method: 'GET',
      path: '/api/v1/profiles/private-id',
      baseUrl: '/api/v1',
      route: { path: '/profiles/:profileId' },
      query: { email: 'private@example.com', token: 'secret' },
      headers: { authorization: 'Bearer secret' },
    };
    const setHeader = jest.fn();
    const response = { setHeader, statusCode: 200 };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    const next = { handle: () => of({ ok: true }) } as CallHandler;

    await expect(firstValueFrom(
      new RequestObservabilityInterceptor(metrics).intercept(context, next),
    )).resolves.toEqual({ ok: true });

    expect(setHeader).toHaveBeenCalledWith('x-request-id', expect.any(String));
    expect(recordHttpRequest).toHaveBeenCalledWith('GET', '/api/v1/profiles/:profileId', 200, expect.any(Number));
    expect(log).toHaveBeenCalledTimes(1);
    const record = JSON.parse(String(log.mock.calls[0][0])) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: 'http.request.completed',
      method: 'GET',
      route: '/api/v1/profiles/:profileId',
      statusCode: 200,
    });
    expect(record.requestId).toEqual(expect.any(String));
    expect(record.durationMs).toEqual(expect.any(Number));
    expect(JSON.stringify(record)).not.toContain('private@example.com');
    expect(JSON.stringify(record)).not.toContain('secret');
    expect(JSON.stringify(record)).not.toContain('private-id');
  });

  it('uses a bounded fallback label when a route template is unavailable', async () => {
    const recordHttpRequest = jest.fn();
    const metrics = { recordHttpRequest } as unknown as MetricsService;
    const request = { method: 'GET', path: '/profiles/secret-id', baseUrl: '', route: undefined };
    const response = { setHeader: jest.fn(), statusCode: 404 };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ExecutionContext;
    const next = { handle: () => of(null) } as CallHandler;

    await firstValueFrom(new RequestObservabilityInterceptor(metrics).intercept(context, next));
    expect(recordHttpRequest).toHaveBeenCalledWith('GET', 'unmatched', 404, expect.any(Number));
  });
});
