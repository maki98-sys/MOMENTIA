import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { finalize, type Observable } from 'rxjs';

@Injectable()
export class RequestObservabilityInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HttpRequest');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const requestId = randomUUID();
    const startedAt = Date.now();

    response.setHeader('x-request-id', requestId);

    return next.handle().pipe(
      finalize(() => {
        const routePath = request.route?.path;
        const route = typeof routePath === 'string'
          ? `${request.baseUrl ?? ''}${routePath}`
          : request.path;
        this.logger.log(JSON.stringify({
          event: 'http.request.completed',
          requestId,
          method: request.method,
          route,
          statusCode: response.statusCode,
          durationMs: Math.max(0, Date.now() - startedAt),
        }));
      }),
    );
  }
}
