import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from './metrics.service';
import { MetricsController } from './metrics.controller';

describe('MetricsController', () => {
  const metrics = { metrics: jest.fn().mockResolvedValue('momentia_up 1') } as unknown as MetricsService;
  const config = { get: jest.fn() } as unknown as ConfigService;
  const controller = new MetricsController(metrics, config);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('hides the scrape endpoint until a token is configured', async () => {
    (config.get as jest.Mock).mockReturnValue(undefined);
    await expect(controller.scrape({ headers: {} } as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(metrics.metrics).not.toHaveBeenCalled();
  });

  it('rejects missing or invalid bearer tokens', async () => {
    (config.get as jest.Mock).mockReturnValue('a'.repeat(40));
    await expect(controller.scrape({ headers: {} } as never)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.scrape({ headers: { authorization: 'Bearer wrong' } } as never)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(metrics.metrics).not.toHaveBeenCalled();
  });

  it('serves metrics only with the configured bearer token', async () => {
    const token = 'secure-metrics-token-value-1234567890';
    (config.get as jest.Mock).mockReturnValue(token);
    await expect(controller.scrape({ headers: { authorization: `Bearer ${token}` } } as never)).resolves.toBe('momentia_up 1');
    expect(metrics.metrics).toHaveBeenCalledTimes(1);
  });
});
