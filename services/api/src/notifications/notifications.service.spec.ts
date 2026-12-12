import { BadRequestException, NotFoundException } from '@nestjs/common';
import { isValidExpoPushToken, NotificationsService } from './notifications.service';
import { DatabaseService } from '../database/database.service';

describe('Expo push token validation', () => {
  it('accepts current Expo token prefixes with a bracketed token value', () => {
    expect(isValidExpoPushToken('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]')).toBe(true);
    expect(isValidExpoPushToken('ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]')).toBe(true);
  });

  it.each([
    '',
    'ExponentPushToken',
    'ExponentPushToken[]',
    'ExponentPushToken[short]',
    'ExponentPushToken[bad token value]',
    'OtherPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
    'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]trailing',
  ])('rejects malformed token %s', token => {
    expect(isValidExpoPushToken(token)).toBe(false);
  });
});

describe('NotificationsService', () => {
  const query = jest.fn();
  const transaction = jest.fn();
  const service = new NotificationsService({ query, transaction } as unknown as DatabaseService);

  beforeEach(() => { query.mockReset(); transaction.mockReset(); });

  it('accepts the maximum page size and returns an unread count', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({ rows: Array.from({ length: 100 }, (_, index) => ({ id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`, created_at: `2026-11-18T00:00:${String(59 - Math.floor(index / 2)).padStart(2, '0')}.000Z` })) })
      .mockResolvedValueOnce({ rows: [{ count: 4 }] });
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));

    const result = await service.list('user-1', undefined, 100);

    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[1][1]).toEqual(['user-1', null, null, false, 100]);
    expect(clientQuery.mock.calls[1][0]).toContain('user_blocks');
    expect(clientQuery.mock.calls[2][0]).toContain('user_blocks');
    expect(result.unreadCount).toBe(4);
    expect(result.items).toHaveLength(100);
    expect(result.nextCursor).toBeTruthy();
  });

  it('rejects invalid cursors before querying', async () => {
    await expect(service.list('user-1', 'not-a-date')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects malformed notification ids before querying', async () => {
    await expect(service.markRead('user-1', 'not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('does not expose another user notification', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(service.markRead('user-1', '11111111-1111-4111-8111-111111111111')).rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls[0][1]).toEqual(['11111111-1111-4111-8111-111111111111', 'user-1']);
  });

  it('marks all unread notifications for the authenticated user only', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 3 });
    await expect(service.markAllRead('user-1')).resolves.toEqual({ updated: 3 });
    expect(query.mock.calls[0][1]).toEqual(['user-1']);
  });
  it('cancels a claimed push when the device was revoked before dispatch', async () => {
    const transaction=jest.fn();
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'outbox-1',notification_id:'n1',user_id:'user-1',device_id:'device-1',attempts:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'outbox-1',notification_id:'n1',user_id:'user-1',device_id:'device-1',attempts:1,platform:'ios',push_token_encrypted:'encrypted',category:'social.comment',payload:{}}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    const dispatchService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    query.mockResolvedValueOnce({rows:[{revoked_at:new Date(),push_token_encrypted:'encrypted',push_enabled:true}],rowCount:1});
    query.mockResolvedValueOnce({rows:[],rowCount:1});

    await expect(dispatchService.dispatchPushBatch(1)).resolves.toEqual({claimed:1,delivered:0,failed:0});
    expect(query.mock.calls[0][0]).toContain('d.revoked_at');
    expect(query.mock.calls[1][0]).toContain("status='cancelled'");
    expect(query.mock.calls[1][0]).toContain('AND attempts=$3');
    expect(query.mock.calls[1][1]).toEqual(['outbox-1','DEVICE_UNAVAILABLE',1]);
  });

  it('does not create notifications for suspended or deleted users',async()=>{
    const transaction=jest.fn();
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    const createService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(createService.createForUser('user-1','social.comment',{postId:'p1'}))
      .rejects.toThrow('Notification recipient is not active.');
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('does not invalidate a newly rotated push token when an old Expo token is unregistered', async () => {
    const originalKey = process.env.PUSH_TOKEN_ENCRYPTION_KEY;
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    const { encryptPushToken } = await import('./push-token-crypto');
    const oldCipher = encryptPushToken('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]');
    const invalidationQuery = jest.fn().mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const transaction = jest.fn()
      .mockImplementationOnce(async (work: any) => work({ query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: 'outbox-1', notification_id: 'n1', user_id: 'user-1', device_id: 'device-1', attempts: 1 }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ id: 'outbox-1', notification_id: 'n1', user_id: 'user-1', device_id: 'device-1', attempts: 1, platform: 'ios', push_token_encrypted: oldCipher, category: 'social.comment', payload: {} }], rowCount: 1 }) }))
      .mockImplementationOnce(async (work: any) => work({ query: invalidationQuery }));
    const dispatchService = new NotificationsService({ query, transaction } as unknown as DatabaseService);
    query.mockResolvedValueOnce({ rows: [{ revoked_at: null, platform: 'ios', push_token_encrypted: oldCipher, push_enabled: true, actor_blocked: false }], rowCount: 1 });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ data: { status: 'error', details: { error: 'DeviceNotRegistered' } } }),
    } as Response);
    try {
      await expect(dispatchService.dispatchPushBatch(1)).resolves.toEqual({ claimed: 1, delivered: 0, failed: 0 });
      expect(invalidationQuery).toHaveBeenCalledTimes(1);
      expect(invalidationQuery.mock.calls[0][0]).toContain('push_token_encrypted=$2');
      expect(invalidationQuery.mock.calls[0][1]).toEqual(['device-1', oldCipher]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      if (originalKey === undefined) delete process.env.PUSH_TOKEN_ENCRYPTION_KEY;
      else process.env.PUSH_TOKEN_ENCRYPTION_KEY = originalKey;
    }
  });

  it('cancels pending push notifications from an actor the recipient has blocked',async()=>{
    const transaction=jest.fn();
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'outbox-2',notification_id:'n2',user_id:'user-1',device_id:'device-2',attempts:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'outbox-2',notification_id:'n2',user_id:'user-1',device_id:'device-2',attempts:1,platform:'ios',push_token_encrypted:'encrypted',category:'social.comment',payload:{actorId:'blocked-user'}}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    const dispatchService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    query.mockResolvedValueOnce({rows:[{revoked_at:null,platform:'ios',push_token_encrypted:'encrypted',push_enabled:true,actor_blocked:true}],rowCount:1});
    query.mockResolvedValueOnce({rows:[],rowCount:1});
    await expect(dispatchService.dispatchPushBatch(1)).resolves.toEqual({claimed:1,delivered:0,failed:0});
    expect(query.mock.calls[1][1][1]).toBe('ACTOR_BLOCKED');
  });


  it.each([0,-1,1.5,101,Number.NaN])('rejects invalid page limits: %s', async limit => {
    await expect(service.list('user-1', undefined, limit)).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('returns no next cursor when a page is shorter than its requested size', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'11111111-1111-4111-8111-111111111111',created_at:'2026-11-18T00:00:00.000Z'}]})
      .mockResolvedValueOnce({rows:[{count:1}]});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.list('user-1', undefined, 2)).resolves.toMatchObject({unreadCount:1,nextCursor:null});
  });

  it('accepts a canonical cursor and passes its timestamp and id to the query', async () => {
    const cursor=Buffer.from(JSON.stringify({createdAt:'2026-11-18T00:00:00.000Z',id:'11111111-1111-4111-8111-111111111111'})).toString('base64url');
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{count:0}]});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await service.list('user-1',cursor,10,true);
    expect(clientQuery.mock.calls[1][1]).toEqual(['user-1','2026-11-18T00:00:00.000Z','11111111-1111-4111-8111-111111111111',true,10]);
  });

  it.each([
    '!',
    Buffer.from(JSON.stringify({createdAt:'not-a-date',id:'11111111-1111-4111-8111-111111111111'})).toString('base64url'),
    Buffer.from(JSON.stringify({createdAt:'2026-11-18T00:00:00.000Z',id:'not-a-uuid'})).toString('base64url'),
  ])('rejects malformed or non-canonical cursor payloads', async cursor => {
    await expect(service.list('user-1',cursor)).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('marks an owned notification read idempotently', async () => {
    const row={id:'11111111-1111-4111-8111-111111111111',read_at:new Date()};
    query.mockResolvedValueOnce({rows:[row],rowCount:1});
    await expect(service.markRead('user-1',row.id)).resolves.toBe(row);
    expect(query.mock.calls[0][0]).toContain('COALESCE(read_at, now())');
  });

  it('rejects invalid notification categories and payload shapes before a transaction', async () => {
    const transaction=jest.fn();
    const createService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(createService.createForUser('user-1','X',{})).rejects.toBeInstanceOf(BadRequestException);
    await expect(createService.createForUser('user-1','social.comment',[] as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(createService.createForUser('user-1','social.comment',{body:'x'},'   ')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid preference patches and category names', async () => {
    const transaction=jest.fn();
    const preferenceService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(preferenceService.setPreference('user-1','INVALID',{pushEnabled:false})).rejects.toBeInstanceOf(BadRequestException);
    await expect(preferenceService.setPreference('user-1','social.comment',{})).rejects.toBeInstanceOf(BadRequestException);
    await expect(preferenceService.setPreference('user-1','social.comment',{pushEnabled:'false'})).rejects.toBeInstanceOf(BadRequestException);
    await expect(preferenceService.setPreference('user-1','social.comment',{pushEnabled:false,unexpected:true})).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('updates a push preference and cancels queued deliveries when the user opts out', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{category:'social.comment',in_app_enabled:true,push_enabled:false}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:2});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const preferenceService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(preferenceService.setPreference('user-1','social.comment',{pushEnabled:false}))
      .resolves.toMatchObject({push_enabled:false});
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[1][0]).toContain("PUSH_OPTED_OUT");
  });

  it('formats notification titles and bodies with safe fallbacks', () => {
    const internals=service as any;
    expect(internals.notificationTitle('social.comment')).toBe('Nuevo comentario');
    expect(internals.notificationTitle('unknown.category')).toBe('Tienes una nueva notificación');
    expect(internals.notificationBody(null)).toContain('MOMENTIA');
    expect(internals.notificationBody({message:'Hola'})).toBe('Hola');
    expect(internals.notificationBody({actorName:'Ana'})).toBe('Ana');
    expect(internals.notificationBody({eventName:'Cena',reminder:'1h'})).toContain('en una hora');
    expect(internals.notificationBody({eventName:'',reminder:'24h'})).toContain('mañana');
    expect(internals.notificationBody({message:'x'.repeat(181)})).toContain('MOMENTIA');
  });


  it('claims no push deliveries without loading details', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const deliveryService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(deliveryService.claimPushDeliveries(0)).resolves.toEqual([]);
    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(clientQuery.mock.calls[0][1]).toEqual([50]);
    expect(clientQuery.mock.calls[0][0]).toContain('FOR UPDATE OF o SKIP LOCKED');
  });

  it('claims push deliveries and returns only the claimed delivery details', async () => {
    const ids=['11111111-1111-4111-8111-111111111111'];
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:ids.map(id=>({id,notification_id:'n1',user_id:'u1',device_id:'d1',attempts:1})),rowCount:1})
      .mockResolvedValueOnce({rows:[{id:ids[0],platform:'android',push_token_encrypted:'cipher',category:'social.comment'}],rowCount:1});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const deliveryService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(deliveryService.claimPushDeliveries(500)).resolves.toHaveLength(1);
    expect(clientQuery.mock.calls[0][1]).toEqual([100]);
    expect(clientQuery.mock.calls[1][1]).toEqual([ids]);
  });

  it('completes a successful push delivery and stores the provider receipt', async () => {
    const row={id:'11111111-1111-4111-8111-111111111111',status:'delivered'};
    query.mockResolvedValueOnce({rows:[row],rowCount:1});
    await expect(service.completePushDelivery(row.id,1,{delivered:true,providerMessageId:'expo-ticket-1'})).resolves.toBe(row);
    expect(query.mock.calls[0][0]).toContain('AND attempts=$3');
    expect(query.mock.calls[0][1]).toEqual([row.id,'expo-ticket-1',1]);
    expect(query.mock.calls[0][0]).toContain("status='processing'");
  });

  it('rejects completion for a delivery that is no longer processing', async () => {
    query.mockResolvedValueOnce({rows:[],rowCount:0});
    await expect(service.completePushDelivery('11111111-1111-4111-8111-111111111111',1,{delivered:true}))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('schedules a retry for a failed push delivery', async () => {
    const row={id:'11111111-1111-4111-8111-111111111111',status:'failed',attempts:2};
    query.mockResolvedValueOnce({rows:[row],rowCount:1});
    await expect(service.completePushDelivery(row.id,2,{delivered:false,errorCode:'EXPO_UNAVAILABLE'})).resolves.toBe(row);
    expect(query.mock.calls[0][0]).toContain("status=CASE WHEN attempts>=8 THEN 'cancelled' ELSE 'failed' END");
    expect(query.mock.calls[0][0]).toContain('AND attempts=$3');
    expect(query.mock.calls[0][1]).toEqual([row.id,'EXPO_UNAVAILABLE',2]);
  });

  it('rejects stale push delivery attempts after a newer claim has taken ownership', async () => {
    query.mockResolvedValueOnce({rows:[],rowCount:0});
    await expect(service.completePushDelivery(
      '11111111-1111-4111-8111-111111111111',1,{delivered:true,providerMessageId:'late-ticket'},
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls[0][0]).toContain("status='processing' AND attempts=$3");
    expect(query.mock.calls[0][1]).toEqual(['11111111-1111-4111-8111-111111111111','late-ticket',1]);
  });

  it('rejects invalid delivery attempt numbers before querying', async () => {
    await expect(service.completePushDelivery('11111111-1111-4111-8111-111111111111',0,{delivered:true}))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.completePushDelivery('11111111-1111-4111-8111-111111111111',9,{delivered:true}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects malformed failed-delivery results before querying', async () => {
    await expect(service.completePushDelivery('11111111-1111-4111-8111-111111111111',1,{delivered:false,errorCode:''}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('recovers expired delivery leases and reports retryable and cancelled counts', async () => {
    query.mockResolvedValueOnce({rows:[{status:'failed'},{status:'cancelled'},{status:'failed'}],rowCount:3});
    await expect(service.recoverStalePushDeliveries(300)).resolves.toEqual({recovered:3,cancelled:1,retryable:2});
    expect(query.mock.calls[0][1]).toEqual([300]);
  });

  it('rejects invalid stale-delivery lease windows before querying', async () => {
    await expect(service.recoverStalePushDeliveries(59)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.recoverStalePushDeliveries(3601)).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('lists the authenticated user notification preferences', async () => {
    const rows=[{category:'social.comment',in_app_enabled:true,push_enabled:false}];
    query.mockResolvedValueOnce({rows,rowCount:1});
    await expect(service.listPreferences('user-1')).resolves.toBe(rows);
    expect(query.mock.calls[0][1]).toEqual(['user-1']);
  });

  it('re-enables opted-out queued deliveries when push is turned back on', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{category:'social.comment',push_enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:2});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const preferenceService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(preferenceService.setPreference('user-1','social.comment',{pushEnabled:true}))
      .resolves.toMatchObject({push_enabled:true});
    expect(clientQuery.mock.calls[1][0]).toContain("status='pending'");
    expect(clientQuery.mock.calls[1][0]).toContain("PUSH_OPTED_OUT");
  });

  it('creates a notification and enqueues push for active registered devices', async () => {
    const notification={id:'11111111-1111-4111-8111-111111111111',category:'social.comment'};
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'user-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[notification],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const createService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(createService.createForUser('user-1','social.comment',{postId:'post-1'},'dedupe-1')).resolves.toBe(notification);
    expect(clientQuery).toHaveBeenCalledTimes(5);
    expect(clientQuery.mock.calls[4][0]).toContain('push_token_encrypted IS NOT NULL');
  });

  it('returns the existing notification for an idempotent duplicate key', async () => {
    const existing={id:'11111111-1111-4111-8111-111111111111',category:'social.comment'};
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'user-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[existing],rowCount:1})
      .mockResolvedValueOnce({rows:[{push_enabled:false}],rowCount:1});
    const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
    const createService=new NotificationsService({query,transaction} as unknown as DatabaseService);
    await expect(createService.createForUser('user-1','social.comment',{postId:'post-1'},'dedupe-1')).resolves.toBe(existing);
    expect(clientQuery).toHaveBeenCalledTimes(5);
  });

});
