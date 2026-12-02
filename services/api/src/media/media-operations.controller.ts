import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { MediaProcessingService } from './media-processing.service';
import { MediaInventoryService } from './media-inventory.service';

@Controller('media/operations')
@UseGuards(OidcBearerGuard)
export class MediaOperationsController {
  constructor(
    private readonly processing:MediaProcessingService,
    private readonly inventory:MediaInventoryService,
  ) {}

  @Get('dead-letter-deletions')
  deadLetterDeletions(@Req() req:Request&AuthenticatedRequest,@Query('limit') limit?:string) {
    return this.processing.listDeadLetterDeletions(req.userId!,Number(limit)||50);
  }

  @Get('missing-storage-objects')
  missingStorageObjects(@Req() req:Request&AuthenticatedRequest,@Query('cursor') cursor?:string,@Query('limit') limit?:string) {
    return this.inventory.listMissingObjects(req.userId!,cursor,Number(limit)||100);
  }

  @Get('storage-orphans')
  storageOrphans(
    @Req() req:Request&AuthenticatedRequest,
    @Query('prefix') prefix?:string,
    @Query('cursor') cursor?:string,
    @Query('limit') limit?:string,
  ) {
    return this.inventory.listOrphanObjects(req.userId!,prefix??'',cursor,Number(limit)||100);
  }
}
