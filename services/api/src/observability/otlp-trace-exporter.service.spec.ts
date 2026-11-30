import { ConfigService } from '@nestjs/config';
import { OtlpTraceExporterService, type ServerSpan } from './otlp-trace-exporter.service';

describe('OtlpTraceExporterService', () => {
  const span: ServerSpan = {
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: '00f067aa0ba902b7',
    parentSpanId: 'b7ad6b7169203331',
    traceFlags: '01',
    method: 'GET',
    route: '/api/v1/profiles/:profileId',
    statusCode: 200,
    startTimeUnixNano: '1764460000000000000',
    endTimeUnixNano: '1764460000010000000',
  };

  afterEach(() => jest.restoreAllMocks());

  it('does not make network calls when no collector endpoint is configured', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    const service = new OtlpTraceExporterService({ get: () => undefined } as unknown as ConfigService);
    await service.exportServerSpan(span);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('exports a privacy-safe OTLP JSON server span', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const service = new OtlpTraceExporterService({
      get: () => 'https://collector.example.test',
    } as unknown as ConfigService);

    await service.exportServerSpan(span);

    expect(fetchSpy).toHaveBeenCalledWith('https://collector.example.test/v1/traces', expect.objectContaining({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    }));
    const options = fetchSpy.mock.calls[0][1] as RequestInit;
    const payload = JSON.parse(String(options.body));
    const exported = payload.resourceSpans[0].scopeSpans[0].spans[0];
    expect(exported).toMatchObject({
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      name: 'GET /api/v1/profiles/:profileId',
      kind: 2,
    });
    expect(JSON.stringify(exported)).not.toContain('private-id');
    expect(JSON.stringify(exported)).not.toContain('private@example.com');
  });

  it('does not throw when the collector is unavailable', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network unavailable'));
    const service = new OtlpTraceExporterService({
      get: () => 'https://collector.example.test/v1/traces',
    } as unknown as ConfigService);
    await expect(service.exportServerSpan(span)).resolves.toBeUndefined();
  });
});
