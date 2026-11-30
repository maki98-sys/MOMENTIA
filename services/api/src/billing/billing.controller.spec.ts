import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import type { BillingService } from './billing.service';
jest.mock('../auth/oidc-bearer.guard',()=>({OidcBearerGuard:class OidcBearerGuard{}}));
import { BillingController } from './billing.controller';

describe('BillingController',()=>{
 const listPlans=jest.fn(),getEntitlements=jest.fn(),listMySubscriptions=jest.fn(),listOperationsPlans=jest.fn(),getSubscriptionBreakdown=jest.fn();
 const service={listPlans,getEntitlements,listMySubscriptions,listOperationsPlans,getSubscriptionBreakdown} as unknown as BillingService;
 const controller=new BillingController(service);
 const req={userId:'subscriber-1'} as Request&AuthenticatedRequest;
 beforeEach(()=>{for(const fn of [listPlans,getEntitlements,listMySubscriptions,listOperationsPlans,getSubscriptionBreakdown])fn.mockReset();});
 it('returns public plans from the billing service',()=>{
  listPlans.mockReturnValueOnce([{code:'free'}]);
  expect(controller.listPlans()).toEqual([{code:'free'}]);
  expect(listPlans).toHaveBeenCalledWith();
 });
 it('loads entitlements only for the authenticated user',()=>{
  getEntitlements.mockReturnValueOnce({plan_code:'free'});
  expect(controller.getEntitlements(req)).toEqual({plan_code:'free'});
  expect(getEntitlements).toHaveBeenCalledWith('subscriber-1');
 });
 it('lists subscriptions only for the authenticated user',()=>{
  listMySubscriptions.mockReturnValueOnce([]);
  expect(controller.listMySubscriptions(req)).toEqual([]);
  expect(listMySubscriptions).toHaveBeenCalledWith('subscriber-1');
 });

 it('exposes aggregate operations summary only through authenticated moderator identity',()=>{
  getEntitlements.mockReturnValueOnce({summary:true});
  const billingWithOps={...service,getOperationsSummary:jest.fn().mockReturnValueOnce({active_subscriptions:'2'})} as unknown as BillingService;
  const opsController=new BillingController(billingWithOps);
  expect(opsController.getOperationsSummary(req)).toEqual({active_subscriptions:'2'});
  expect((billingWithOps as any).getOperationsSummary).toHaveBeenCalledWith('subscriber-1');
 });

 it('returns the internal plan catalogue through the moderator endpoint',()=>{
  const plans=[{code:'free',is_public:true},{code:'internal',is_public:false}];
  listOperationsPlans.mockReturnValueOnce(plans);
  expect(controller.listOperationsPlans(req)).toEqual(plans);
  expect(listOperationsPlans).toHaveBeenCalledWith('subscriber-1');
 });

 it('rejects an absent authenticated moderator identity before calling the service',()=>{
  const request={} as Request&AuthenticatedRequest;
  expect(()=>controller.listOperationsPlans(request)).toThrow('Authenticated moderator identity is required.');
  expect(listOperationsPlans).not.toHaveBeenCalled();
 });

});