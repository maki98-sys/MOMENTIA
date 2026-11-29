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
  const service = new NotificationsService({ query } as unknown as DatabaseService);

  beforeEach(() => query.mockReset());

  it('accepts the maximum page size and returns an unread count', async () => {
    query.mockResolvedValueOnce({ rows: Array.from({ length: 100 }, (_, index) => ({ id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`, created_at: `2026-11-18T00:00:${String(59 - Math.floor(index / 2)).padStart(2, '0')}.000Z` })) });
    query.mockResolvedValueOnce({ rows: [{ count: 4 }] });

    const result = await service.list('user-1', undefined, 100);

    expect(query.mock.calls[0][1]).toEqual(['user-1', null, null, false, 100]);
    expect(query.mock.calls[0][0]).toContain('user_blocks');
    expect(query.mock.calls[1][0]).toContain('user_blocks');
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
    query.mockResolvedValueOnce({rows:[{id:'11111111-1111-4111-8111-111111111111',created_at:'2026-11-18T00:00:00.000Z'}]});
    query.mockResolvedValueOnce({rows:[{count:1}]});
    await expect(service.list('user-1', undefined, 2)).resolves.toMatchObject({unreadCount:1,nextCursor:null});
  });

  it('accepts a canonical cursor and passes its timestamp and id to the query', async () => {
    const cursor=Buffer.from(JSON.stringify({createdAt:'2026-11-18T00:00:00.000Z',id:'11111111-1111-4111-8111-111111111111'})).toString('base64url');
    query.mockResolvedValueOnce({rows:[]});
    query.mockResolvedValueOnce({rows:[{count:0}]});
    await service.list('user-1',cursor,10,true);
    expect(query.mock.calls[0][1]).toEqual(['user-1','2026-11-18T00:00:00.000Z','11111111-1111-4111-8111-111111111111',true,10]);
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

});
