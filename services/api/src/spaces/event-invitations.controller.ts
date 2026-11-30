import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { EventInvitationsService } from './event-invitations.service';

@Controller()
@UseGuards(OidcBearerGuard)
export class EventInvitationsController {
  constructor(private readonly invitations:EventInvitationsService) {}

  @Post('spaces/:spaceId/event/invitations')
  create(@Req() req:Request & AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown) {
    return this.invitations.create(req.userId!,spaceId,body);
  }

  @Get('event-invitations/inbox')
  inbox(@Req() req:Request & AuthenticatedRequest) {
    return this.invitations.listInbox(req.userId!);
  }

  @Post('event-invitations/:invitationId/respond')
  respond(@Req() req:Request & AuthenticatedRequest,@Param('invitationId') id:string,@Body() body:{decision?:unknown}) {
    return this.invitations.respond(req.userId!,id,body?.decision);
  }

  @Delete('spaces/:spaceId/event/invitations/:invitationId')
  cancel(@Req() req:Request & AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('invitationId') id:string) {
    return this.invitations.cancel(req.userId!,spaceId,id);
  }

  @Post('spaces/:spaceId/event/invite-links')
  createLink(@Req() req:Request & AuthenticatedRequest,@Param('spaceId') spaceId:string,@Body() body:unknown) {
    return this.invitations.createLink(req.userId!,spaceId,body);
  }

  @Get('spaces/:spaceId/event/invite-links')
  listLinks(@Req() req:Request & AuthenticatedRequest,@Param('spaceId') spaceId:string) {
    return this.invitations.listLinks(req.userId!,spaceId);
  }

  @Delete('spaces/:spaceId/event/invite-links/:invitationId')
  revokeLink(@Req() req:Request & AuthenticatedRequest,@Param('spaceId') spaceId:string,@Param('invitationId') id:string) {
    return this.invitations.revokeLink(req.userId!,spaceId,id);
  }

  @Post('event-invitations/links/redeem')
  redeemLink(@Req() req:Request & AuthenticatedRequest,@Body() body:unknown) {
    return this.invitations.redeemLink(req.userId!,body);
  }
}
