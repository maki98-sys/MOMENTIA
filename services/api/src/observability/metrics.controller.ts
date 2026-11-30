import { Controller, Get, Header, NotFoundException, Req, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { MetricsService } from './metrics.service';

@Controller('ops/metrics')
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async scrape(@Req() request: Request): Promise<string> {
    const expected = this.config.get<string>('METRICS_BEARER_TOKEN');
    if (!expected) throw new NotFoundException();
    const authorization = request.headers.authorization;
    const supplied = typeof authorization === 'string'
      ? /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization)?.[1]
      : undefined;
    if (!supplied) throw new UnauthorizedException();
    const expectedBuffer = Buffer.from(expected);
    const suppliedBuffer = Buffer.from(supplied);
    if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
      throw new UnauthorizedException();
    }
    return this.metrics.metrics();
  }
}
