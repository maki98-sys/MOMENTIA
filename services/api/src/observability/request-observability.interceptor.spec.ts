import { Logger, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { RequestObservabilityInterceptor } from './request-observability.interceptor';

describe('RequestObservabilityInterceptor', () => {
  afterEach(() => jest.restoreAllMocks());

  it('adds a request id and logs only route metadata, never query strings', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const request = {
      method: 'GET',
      path: '/api/v1/profiles',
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
      new RequestObservabilityInterceptor().intercept(context, next),
    )).resolves.toEqual({ ok: true });

    expect(setHeader).toHaveBeenCalledWith('x-request-id', expect.any(String));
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
  });
});
