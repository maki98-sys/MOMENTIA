import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { CircleJoinRequestsService } from './circle-join-requests.service';

@Controller('spaces/:spaceId/join-requests')
@UseGuards(OidcBearerGuard)
export class CircleJoinRequestsController {
  constructor(private readonly requests: CircleJoinRequestsService) {}

  @Post()
  create(@Req() req: Request & AuthenticatedRequest, @Param('spaceId') spaceId: string) {
    return this.requests.create(req.userId!, spaceId);
  }

  @Get()
  list(@Req() req: Request & AuthenticatedRequest, @Param('spaceId') spaceId: string) {
    return this.requests.list(req.userId!, spaceId);
  }

  @Patch(':requestId')
  respond(
    @Req() req: Request & AuthenticatedRequest,
    @Param('spaceId') spaceId: string,
    @Param('requestId') requestId: string,
    @Body() body: unknown,
  ) {
    const decision = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).decision
      : undefined;
    return this.requests.respond(req.userId!, spaceId, requestId, decision);
  }

  @Delete(':requestId')
  cancel(
    @Req() req: Request & AuthenticatedRequest,
    @Param('spaceId') spaceId: string,
    @Param('requestId') requestId: string,
  ) {
    return this.requests.cancel(req.userId!, spaceId, requestId);
  }
}
