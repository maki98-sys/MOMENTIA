import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { CoupleInvitationsService } from './couple-invitations.service';

@Controller('spaces/couple-invitations')
@UseGuards(OidcBearerGuard)
export class CoupleInvitationsController {
  constructor(private readonly invitations: CoupleInvitationsService) {}

  @Post()
  create(@Req() req:Request & AuthenticatedRequest,@Body() body:unknown) {
    return this.invitations.create(req.userId!,body);
  }

  @Get('inbox')
  inbox(@Req() req:Request & AuthenticatedRequest) {
    return this.invitations.listInbox(req.userId!);
  }

  @Post(':invitationId/respond')
  respond(@Req() req:Request & AuthenticatedRequest,@Param('invitationId') id:string,@Body() body:{decision?:unknown}) {
    return this.invitations.respond(req.userId!,id,body?.decision);
  }

  @Delete(':invitationId')
  cancel(@Req() req:Request & AuthenticatedRequest,@Param('invitationId') id:string) {
    return this.invitations.cancel(req.userId!,id);
  }
}
