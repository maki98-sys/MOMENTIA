import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { BillingWebhookService } from './billing-webhook.service';

describe('BillingWebhookService',()=>{
  const query=jest.fn();
  const transaction=jest.fn();
  const service=new BillingWebhookService({query,transaction} as unknown as DatabaseService);
  const userId='11111111-1111-4111-8111-111111111111';
  const eventId='22222222-2222-4222-8222-222222222222';
  const validPayload={
    userId,planCode:'pro',subscriptionId:'sub_123',
    status:'active',occurredAt:'2026-11-22T00:00:00.000Z',
    periodStart:'2026-11-01T00:00:00.000Z',
    periodEnd:'2026-12-01T00:00:00.000Z',
  };

  beforeEach(()=>{query.mockReset();transaction.mockReset();});

  it('rejects invalid provider metadata before writing an event',async()=>{
    await expect(service.ingestVerifiedEvent('Stripe','evt_1','subscription.activated',validPayload))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.ingestVerifiedEvent('stripe','', 'subscription.activated',validPayload))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('stores a verified provider event once and reports duplicates',async()=>{
    query.mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:eventId,processing_status:'processed'}],rowCount:1});
    await expect(service.ingestVerifiedEvent('stripe','evt_123','subscription.activated',validPayload))
      .resolves.toMatchObject({accepted:true,duplicate:true,event:{id:eventId}});
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT(provider,provider_event_id) DO NOTHING');
    expect(query.mock.calls[1][0]).toContain('SELECT id,processing_status');
  });

  it('claims webhook work with SKIP LOCKED and clamps batch size',async()=>{
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[{id:eventId}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.claimBatch(1000)).resolves.toEqual([{id:eventId}]);
    expect(clientQuery.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(clientQuery.mock.calls[0][1]).toEqual([100]);
  });

  it('ignores unsupported provider event types without applying subscription changes',async()=>{
    const event={id:eventId,provider:'stripe',provider_event_id:'evt_1',event_type:'customer.updated',payload:{},attempts:1};
    const claimQuery=jest.fn().mockResolvedValueOnce({rows:[event],rowCount:1});
    const applyQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:claimQuery}))
      .mockImplementationOnce(async(work:any)=>work({query:applyQuery}));
    query.mockResolvedValueOnce({rows:[{processing_status:'ignored'}],rowCount:1});
    await expect(service.processBatch()).resolves.toEqual({claimed:1,processed:0,ignored:1,failed:0});
    expect(applyQuery.mock.calls[0][0]).toContain("processing_status='ignored'");
  });

  it('applies a valid activation and records provider event ordering',async()=>{
    const event={id:eventId,provider:'stripe',provider_event_id:'evt_1',event_type:'subscription.activated',payload:validPayload,attempts:1};
    const claimQuery=jest.fn().mockResolvedValueOnce({rows:[event],rowCount:1});
    const applyQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'plan-id'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:userId}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:claimQuery}))
      .mockImplementationOnce(async(work:any)=>work({query:applyQuery}));
    query.mockResolvedValueOnce({rows:[{processing_status:'processed'}],rowCount:1});
    await expect(service.processBatch()).resolves.toEqual({claimed:1,processed:1,ignored:0,failed:0});
    expect(applyQuery.mock.calls[4][0]).toContain('INSERT INTO user_subscriptions');
    expect(applyQuery.mock.calls[4][0]).toContain('last_provider_event_at');
    expect(applyQuery.mock.calls[5][0]).toContain("processing_status='processed'");
  });

  it('ignores an older provider event instead of overwriting newer subscription state',async()=>{
    const event={id:eventId,provider:'stripe',provider_event_id:'evt_old',event_type:'subscription.updated',
      payload:{...validPayload,occurredAt:'2026-10-01T00:00:00.000Z'},attempts:1};
    const claimQuery=jest.fn().mockResolvedValueOnce({rows:[event],rowCount:1});
    const applyQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'plan-id'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:userId}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'subscription-id',user_id:userId,last_provider_event_at:'2026-11-01T00:00:00.000Z'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:claimQuery}))
      .mockImplementationOnce(async(work:any)=>work({query:applyQuery}));
    query.mockResolvedValueOnce({rows:[{processing_status:'ignored'}],rowCount:1});
    await expect(service.processBatch()).resolves.toEqual({claimed:1,processed:0,ignored:1,failed:0});
    expect(applyQuery.mock.calls[3][0]).toContain("'STALE_PROVIDER_EVENT'");
    expect(applyQuery).toHaveBeenCalledTimes(4);
  });

  it('marks malformed verified payloads failed for retry',async()=>{
    const event={id:eventId,provider:'stripe',provider_event_id:'evt_bad',event_type:'subscription.activated',payload:{userId:'invalid'},attempts:1};
    const claimQuery=jest.fn().mockResolvedValueOnce({rows:[event],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:claimQuery}))
      .mockImplementationOnce(async(work:any)=>work({query:jest.fn()}));
    query.mockResolvedValueOnce({rows:[],rowCount:1});
    await expect(service.processBatch()).resolves.toEqual({claimed:1,processed:0,ignored:0,failed:1});
    expect(query.mock.calls[0][0]).toContain("processing_status=CASE WHEN attempts>=10 THEN 'dead_letter' ELSE 'failed' END");
  });

  it('validates stale lease recovery bounds and recovers expired processing leases',async()=>{
    await expect(service.recoverStale(10)).rejects.toBeInstanceOf(BadRequestException);
    query.mockResolvedValueOnce({rows:[{id:eventId}],rowCount:1});
    await expect(service.recoverStale(300)).resolves.toEqual({recovered:1});
    expect(query.mock.calls[0][0]).toContain("'PROCESSING_LEASE_EXPIRED'");
  });

  it('retries only valid dead-letter event identifiers',async()=>{
    await expect(service.retryDeadLetter('not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
    query.mockResolvedValueOnce({rows:[{id:eventId,processing_status:'received'}],rowCount:1});
    await expect(service.retryDeadLetter(eventId)).resolves.toMatchObject({retried:true,event:{id:eventId}});
    expect(query.mock.calls[0][0]).toContain("processing_status='dead_letter'");
  });
  
  it.each([
    ['non-object payload', []],
    ['invalid user UUID', { ...validPayload, userId: 'bad' }],
    ['invalid plan code', { ...validPayload, planCode: 'INVALID' }],
    ['empty subscription identity', { ...validPayload, subscriptionId: '   ' }],
    ['oversized subscription identity', { ...validPayload, subscriptionId: 's'.repeat(256) }],
    ['invalid period start', { ...validPayload, periodStart: 'not-a-date' }],
    ['invalid period end', { ...validPayload, periodEnd: 'not-a-date' }],
    ['non-increasing subscription period', { ...validPayload, periodStart: '2026-12-01T00:00:00.000Z' }],
    ['invalid customer identity', { ...validPayload, customerId: 42 }],
    ['invalid cancellation flag', { ...validPayload, cancelAtPeriodEnd: 'yes' }],
    ['invalid provider timestamp', { ...validPayload, occurredAt: 'not-a-date' }],
    ['unsupported subscription status', { ...validPayload, status: 'paused' }],
  ])('rejects %s and schedules the verified event for retry', async (_label, payload) => {
    const event = {
      id: eventId,
      provider: 'stripe',
      provider_event_id: 'evt_invalid',
      event_type: 'subscription.updated',
      payload,
      attempts: 1,
    };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    transaction
      .mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: jest.fn() }));
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await expect(service.processBatch()).resolves.toEqual({
      claimed: 1, processed: 0, ignored: 0, failed: 1,
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("processing_status=CASE WHEN attempts>=10 THEN 'dead_letter' ELSE 'failed' END"),
      [eventId, expect.any(String)],
    );
  });

  
  it('updates an existing provider subscription instead of inserting a duplicate', async () => {
    const event = {
      id: eventId,
      provider: 'stripe',
      provider_event_id: 'evt_update',
      event_type: 'subscription.updated',
      payload: validPayload,
      attempts: 2,
    };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'plan-id' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: userId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'subscription-id', user_id: userId, last_provider_event_at: null }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction
      .mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [{ processing_status: 'processed' }], rowCount: 1 });

    await expect(service.processBatch()).resolves.toEqual({
      claimed: 1, processed: 1, ignored: 0, failed: 0,
    });
    expect(applyQuery.mock.calls[4][0]).toContain('UPDATE user_subscriptions SET user_id=$1');
    expect(applyQuery.mock.calls[4][1]).toEqual([
      userId, 'plan-id', 'active', 'stripe', null, 'sub_123',
      validPayload.periodStart, validPayload.periodEnd, false,
      new Date(validPayload.occurredAt), 'subscription-id',
    ]);
    expect(applyQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO user_subscriptions'))).toBe(false);
  });

  it.each([
    [0, 50],
    [200, 100],
    [25, 25],
  ])('lists dead-letter events with a bounded limit (%s -> %s)', async (limit, expected) => {
    const items = [{ id: eventId }];
    query.mockResolvedValueOnce({ rows: items, rowCount: 1 });
    await expect(service.listDeadLetter(limit)).resolves.toEqual({ items });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("processing_status='dead_letter'"), [expected]);
  });


  it('accepts a newly inserted verified event and rejects oversized payloads', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: eventId, processing_status: 'received' }], rowCount: 1 });
    await expect(service.ingestVerifiedEvent('stripe', 'evt_new', 'subscription.activated', validPayload))
      .resolves.toMatchObject({ accepted: true, duplicate: false, event: { id: eventId } });
    await expect(service.ingestVerifiedEvent('stripe', 'evt_large', 'subscription.activated', { data: 'x'.repeat(32001) }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns a null prior event for a duplicate whose original row is missing', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 }).mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.ingestVerifiedEvent('stripe', 'evt_missing', 'subscription.updated', validPayload))
      .resolves.toEqual({ accepted: true, duplicate: true, event: null });
  });

  it.each([
    ['subscription.cancelled', { cancelAtPeriodEnd: false }, 'cancelled', false],
    ['subscription.cancelled', { cancelAtPeriodEnd: true, status: 'trialing' }, 'trialing', true],
    ['subscription.payment_failed', {}, 'past_due', false],
    ['subscription.expired', { cancelAtPeriodEnd: true }, 'expired', false],
  ])('maps %s into the expected subscription state', async (eventType, overrides, expectedStatus, expectedCancel) => {
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_state', event_type: eventType,
      payload: { ...validPayload, ...overrides }, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'plan-id' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: userId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [{ processing_status: 'processed' }], rowCount: 1 });

    await expect(service.processBatch()).resolves.toMatchObject({ claimed: 1, processed: 1, failed: 0 });
    const insert = applyQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO user_subscriptions'));
    expect(insert[1][2]).toBe(expectedStatus);
    expect(insert[1][8]).toBe(expectedCancel);
    expect(applyQuery.mock.calls.some(([sql]) => String(sql).includes("status='cancelled'"))).toBe(expectedStatus === 'trialing' || expectedStatus === 'past_due');
  });

  it.each([
    ['unknown plan', { plan: { rows: [], rowCount: 0 }, user: { rows: [{ id: userId }], rowCount: 1 }, existing: { rows: [], rowCount: 0 } }],
    ['unknown user', { plan: { rows: [{ id: 'plan-id' }], rowCount: 1 }, user: { rows: [], rowCount: 0 }, existing: { rows: [], rowCount: 0 } }],
    ['subscription linked to another user', { plan: { rows: [{ id: 'plan-id' }], rowCount: 1 }, user: { rows: [{ id: userId }], rowCount: 1 }, existing: { rows: [{ id: 'sub-id', user_id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 } }],
  ])('schedules retry when applying an event fails: %s', async (_label, results) => {
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_failure',
      event_type: 'subscription.updated', payload: validPayload, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce(results.plan)
      .mockResolvedValueOnce(results.user)
      .mockResolvedValueOnce(results.existing);
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await expect(service.processBatch()).resolves.toMatchObject({ claimed: 1, processed: 0, failed: 1 });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("processing_status=CASE WHEN attempts>=10 THEN 'dead_letter' ELSE 'failed' END"),
      [eventId, expect.any(String)]);
  });

  it('moves exhausted attempts to dead letter and handles non-Error failures', async () => {
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_dead',
      event_type: 'subscription.updated', payload: validPayload, attempts: 10 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockRejectedValueOnce('unexpected');
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await expect(service.processBatch()).resolves.toEqual({ claimed: 1, processed: 0, ignored: 0, failed: 1 });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("ELSE 'failed' END"),
      [eventId, 'Unknown billing webhook error']);
  });

  it('uses the default claim size and counts a missing processing state as processed', async () => {
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_default',
      event_type: 'subscription.activated', payload: validPayload, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'plan-id' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: userId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.processBatch(0)).resolves.toEqual({ claimed: 1, processed: 1, ignored: 0, failed: 0 });
    expect(claimQuery.mock.calls[0][1]).toEqual([30]);
  });

  it('returns zero when stale recovery has a null row count and validates unsafe timeouts', async () => {
    await expect(service.recoverStale(Number.NaN)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.recoverStale(3601)).rejects.toBeInstanceOf(BadRequestException);
    query.mockResolvedValueOnce({ rows: [], rowCount: null });
    await expect(service.recoverStale(60)).resolves.toEqual({ recovered: 0 });
  });

  it('rejects a dead-letter retry when the event is not retryable', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.retryDeadLetter(eventId)).rejects.toBeInstanceOf(BadRequestException);
  });


  it('rejects customer identifiers longer than 255 characters', async () => {
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_long_customer',
      event_type: 'subscription.updated', payload: { ...validPayload, customerId: 'c'.repeat(256) }, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: jest.fn() }));
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await expect(service.processBatch()).resolves.toMatchObject({ claimed: 1, failed: 1 });
    expect(query.mock.calls[0][1][1]).toContain('Invalid customerId.');
  });

  it('uses the fallback claim size for a non-numeric limit', async () => {
    const clientQuery = jest.fn().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: clientQuery }));
    await expect(service.claimBatch('invalid' as any)).resolves.toEqual([]);
    expect(clientQuery.mock.calls[0][1]).toEqual([30]);
  });

  it('processes an event without occurredAt and uses default maintenance limits', async () => {
    const payload = { userId, planCode: 'pro', subscriptionId: 'sub_no_timestamp' };
    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_no_timestamp',
      event_type: 'subscription.updated', payload, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'plan-id' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: userId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [{ processing_status: 'processed' }], rowCount: 1 });
    await expect(service.processBatch()).resolves.toMatchObject({ processed: 1, failed: 0 });
    const insert = applyQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO user_subscriptions'));
    expect(insert[1][9]).toBeNull();

    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.recoverStale()).resolves.toEqual({ recovered: 0 });
    expect(query.mock.calls[1][1]).toEqual([300]);
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.listDeadLetter()).resolves.toEqual({ items: [] });
    expect(query.mock.calls[2][1]).toEqual([50]);
  });


  it('loads the billing dependency module without initializing the OIDC runtime', () => {
    jest.doMock('../auth/oidc-bearer.guard', () => ({ OidcBearerGuard: class OidcBearerGuard {} }));
    const { BillingModule } = require('./billing.module');
    expect(BillingModule).toBeDefined();
    jest.dontMock('../auth/oidc-bearer.guard');
  });

  it('covers default claim size and the active cancellation fallback', async () => {
    const clientQuery = jest.fn().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: clientQuery }));
    await expect(service.claimBatch()).resolves.toEqual([]);
    expect(clientQuery.mock.calls[0][1]).toEqual([30]);

    const event = { id: eventId, provider: 'stripe', provider_event_id: 'evt_cancel_active',
      event_type: 'subscription.cancelled',
      payload: { ...validPayload, status: 'active', cancelAtPeriodEnd: true }, attempts: 1 };
    const claimQuery = jest.fn().mockResolvedValueOnce({ rows: [event], rowCount: 1 });
    const applyQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'plan-id' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: userId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: any) => work({ query: claimQuery }))
      .mockImplementationOnce(async (work: any) => work({ query: applyQuery }));
    query.mockResolvedValueOnce({ rows: [{ processing_status: 'processed' }], rowCount: 1 });
    await expect(service.processBatch()).resolves.toMatchObject({ processed: 1, failed: 0 });
    const insert = applyQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO user_subscriptions'));
    expect(insert[1][2]).toBe('active');
    expect(insert[1][8]).toBe(true);
  });

});
