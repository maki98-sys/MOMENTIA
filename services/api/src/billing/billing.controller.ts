import { Controller, ForbiddenException, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { OidcBearerGuard } from '../auth/oidc-bearer.guard';
import { BillingService } from './billing.service';

@Controller()
@UseGuards(OidcBearerGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('billing/plans')
  listPlans() {
    return this.billing.listPlans();
  }

  @Get('me/entitlements')
  getEntitlements(@Req() request: Request & AuthenticatedRequest) {
    return this.billing.getEntitlements(request.userId!);
  }

  @Get('me/subscriptions')
  listMySubscriptions(@Req() request: Request & AuthenticatedRequest) {
    return this.billing.listMySubscriptions(request.userId!);
  }

  @Get('ops/billing/plans')
  listOperationsPlans(@Req() request: Request & AuthenticatedRequest) {
    if (!request.userId) throw new ForbiddenException('Authenticated moderator identity is required.');
    return this.billing.listOperationsPlans(request.userId);
  }

  @Get('ops/billing/subscription-breakdown')
  getSubscriptionBreakdown(@Req() request: Request & AuthenticatedRequest) {
    if (!request.userId) throw new ForbiddenException('Authenticated moderator identity is required.');
    return this.billing.getSubscriptionBreakdown(request.userId);
  }

  @Get('ops/billing/summary')
  getOperationsSummary(@Req() request: Request & AuthenticatedRequest) {
    if (!request.userId) throw new ForbiddenException('Authenticated moderator identity is required.');
    return this.billing.getOperationsSummary(request.userId);
  }
}
