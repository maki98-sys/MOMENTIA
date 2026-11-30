import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { MediaProcessingService } from './media-processing.service';

@Controller('media/operations')
@UseGuards(OidcBearerGuard)
export class MediaOperationsController {
  constructor(private readonly processing:MediaProcessingService) {}

  @Get('dead-letter-deletions')
  deadLetterDeletions(@Req() req:Request&AuthenticatedRequest,@Query('limit') limit?:string) {
    return this.processing.listDeadLetterDeletions(req.userId!,Number(limit)||50);
  }
}
