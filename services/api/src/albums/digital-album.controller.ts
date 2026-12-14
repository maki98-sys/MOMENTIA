import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { AlbumsService } from './albums.service';

@Controller('me')
@UseGuards(OidcBearerGuard)
export class DigitalAlbumController {
  constructor(private readonly albums: AlbumsService) {}

  @Get('digital-album')
  list(@Req() req: Request & AuthenticatedRequest, @Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('cursorId') cursorId?: string) {
    return this.albums.listDigitalAlbum(req.userId!, Number(limit) || 60, cursor, cursorId);
  }
}
