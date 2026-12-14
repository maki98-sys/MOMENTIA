import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { SpacesService } from './spaces.service';

describe('SpacesService', () => {
  const query = jest.fn();
  const transaction = jest.fn();
  const database = { query, transaction } as unknown as DatabaseService;
  const service = new SpacesService(database);

  beforeEach(() => { query.mockReset(); transaction.mockReset(); });

  it('validates event space input and normalizes the name', () => {
    expect(service.validateCreateInput({
      type: 'EVENT', name: '  Birthday  ', visibility: 'private',
      startsAt: '2026-12-01T10:00:00Z', endsAt: '2026-12-01T12:00:00Z',
    })).toMatchObject({ type: 'EVENT', name: 'Birthday', visibility: 'private' });
  });

  it('keeps V1 circles private and invitation-only', () => {
    expect(service.validateCreateInput({type:'CIRCLE',name:'Friends',visibility:'private',joinPolicy:'invite'})).toMatchObject({visibility:'private',joinPolicy:'invite'});
    expect(() => service.validateCreateInput({type:'CIRCLE',name:'Community',visibility:'public',joinPolicy:'approval'})).toThrow(BadRequestException);
    expect(() => service.validateCreateInput({type:'CIRCLE',name:'Community',visibility:'unlisted'})).toThrow(BadRequestException);
    expect(() => service.validateCreateInput({type:'EVENT',name:'Event',joinPolicy:'approval'})).toThrow(BadRequestException);
    expect(() => service.validateCreateInput({type:'CIRCLE',name:'Community',joinPolicy:'automatic'})).toThrow(BadRequestException);
  });

  it('requires a second user for a couple space', () => {
    expect(() => service.validateCreateInput({ type: 'COUPLE', name: 'Us' }))
      .toThrow(BadRequestException);
  });

  it('does not add a partner to a couple space without an acceptance flow', async () => {
    await expect(service.create('user-1', {
      type: 'COUPLE', name: 'Us', visibility: 'private', partnerUserId: 'user-2',
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid date ranges and unsupported properties', () => {
    expect(() => service.validateCreateInput({
      type: 'EVENT', name: 'Event', startsAt: '2026-12-02T10:00:00Z',
      endsAt: '2026-12-01T10:00:00Z',
    })).toThrow(BadRequestException);
    expect(() => service.validateCreateInput({
      type: 'EVENT', name: 'Event', startsAt: '2026-12-02T10:00:00Z',
      endsAt: '2026-12-02T10:00:00Z',
    })).toThrow(BadRequestException);
    expect(() => service.validateCreateInput({
      type: 'CIRCLE', name: 'Friends', isAdmin: true,
    })).toThrow(BadRequestException);
  });

  it('rejects invalid event update fields before accessing the database', async () => {
    await expect(service.updateEvent('user-1','event-1',{})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateEvent('user-1','event-1',{downloadPolicy:'anyone'})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateEvent('user-1','event-1',{startsAt:'2026-12-03T10:00:00Z',endsAt:'2026-12-02T10:00:00Z'})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateEvent('user-1','event-1',{startsAt:'2026-12-02T10:00:00Z',endsAt:'2026-12-02T10:00:00Z'})).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('updates event settings only for owner/admin in one transaction', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'event-1',name:'Launch',starts_at:null,ends_at:null,timezone:'UTC',moderation_mode:'host',download_policy:'members'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{starts_at:'2026-12-01T10:00:00Z',ends_at:null,timezone:'UTC',moderation_mode:'approval',download_policy:'members'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async (work:(client:unknown)=>Promise<unknown>)=>work({query:clientQuery}));
    await expect(service.updateEvent('user-1','event-1',{startsAt:'2026-12-01T10:00:00Z',moderationMode:'approval'}))
      .resolves.toMatchObject({spaceId:'event-1',moderation_mode:'approval'});
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[1][0]).toContain("sm.role IN ('owner','admin')");
    expect(clientQuery.mock.calls[3][0]).toContain('space_audit_events');
  });

  it('archives an active space only for its owner and audits the transition', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rowCount:0,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'space-1',type:'CIRCLE',status:'active'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'space-1',type:'CIRCLE',status:'archived'}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]})
      .mockResolvedValueOnce({rowCount:0,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[]});
    transaction.mockImplementationOnce(async (work:(client:unknown)=>Promise<unknown>)=>work({query:clientQuery}));
    await expect(service.changeLifecycle('owner-1','space-1','archive')).resolves.toMatchObject({status:'archived'});
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[1][0]).toContain("sm.role='owner'");
    expect(clientQuery.mock.calls[5][0]).toContain('space_audit_events');
  });

  it('does not allow admins or non-owners to change lifecycle', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rowCount:0,rows:[]}).mockResolvedValueOnce({rowCount:0,rows:[]});
    transaction.mockImplementationOnce(async (work:(client:unknown)=>Promise<unknown>)=>work({query:clientQuery}));
    await expect(service.changeLifecycle('admin-1','space-1','archive')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid lifecycle transitions', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rowCount:0,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'space-1',type:'EVENT',status:'closed'}]});
    transaction.mockImplementationOnce(async (work:(client:unknown)=>Promise<unknown>)=>work({query:clientQuery}));
    await expect(service.changeLifecycle('owner-1','space-1','reopen')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.changeLifecycle('owner-1','space-1','destroy')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists only active memberships under the shared authorization lock', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'space-1', type: 'CIRCLE' }], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    await expect(service.listMine('user-1')).resolves.toEqual([{ id: 'space-1', type: 'CIRCLE' }]);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[0][0]).toContain('momentia.sync.authorization');
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[1][0]).toContain("sm.state = 'active'");
    expect(clientQuery.mock.calls[1][0]).toContain("s.status IN ('active','archived')");
  });

  it('does not reveal spaces the user cannot access under the shared authorization lock', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    await expect(service.getMine('user-1', 'space-secret')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[1][0]).toContain("sm.user_id = $1 AND sm.state = 'active'");
  });

  it('queues event reminders only for active accounts under the authorization lock', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 'notification-1', user_id: 'user-1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));

    await expect(service.enqueueEventReminders()).resolves.toEqual({ queued: 1 });

    expect(clientQuery).toHaveBeenCalledTimes(3);
    expect(clientQuery.mock.calls[0][0]).toContain('momentia.sync.authorization');
    expect(clientQuery.mock.calls[1][0]).toContain("JOIN users u ON u.id=sm.user_id AND u.status='active'");
    expect(clientQuery.mock.calls[1][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[2][0]).toContain('notification_outbox');
  });

  it('creates a circle and its owner membership atomically', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ max_spaces: 5, features: { circles: true } }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ total: 0 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'space-1', type: 'CIRCLE', name: 'Friends' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const client = { query: clientQuery };
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work(client));
    await expect(service.create('user-1', {
      type: 'CIRCLE', name: 'Friends', visibility: 'private',
    })).resolves.toMatchObject({ id: 'space-1', memberCount: 1 });
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[4][0]).toContain('space_memberships');
    expect(clientQuery.mock.calls[5][0]).toContain('circle_details');
  });

  it('creates an event with its details in one transaction', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ max_spaces: 5, features: { events: true } }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ total: 0 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'event-1', type: 'EVENT', name: 'Launch' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    await service.create('user-1', { type: 'EVENT', name: 'Launch', visibility: 'private' });
    expect(clientQuery.mock.calls[5][0]).toContain('event_details');
    expect(clientQuery.mock.calls[6][0]).toContain('INSERT INTO space_albums');
    expect(clientQuery.mock.calls[6][0]).toContain("'Momentos del evento'");
    expect(clientQuery.mock.calls[6][1]).toEqual(['event-1', 'user-1']);
  });

  it('discovers public approval circles under the shared authorization lock', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'circle-public', request_status: 'pending' }], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    await expect(service.discoverPublicCircles('user-1', '  hiking  '))
      .resolves.toEqual([{ id: 'circle-public', request_status: 'pending' }]);
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    const [sql, params] = clientQuery.mock.calls[1];
    expect(sql).toContain("s.visibility='public'");
    expect(sql).toContain("cir.join_policy='approval'");
    expect(sql).toContain("mine.state IN ('active','banned')");
    expect(sql).toContain('user_blocks');
    expect(sql).toContain("r.status='pending'");
    expect(sql).toContain('pending_request.id AS request_id');
    expect(sql).toContain('LEFT JOIN LATERAL');
    expect(params).toEqual(['user-1', 'hiking']);
  });

  it('bounds circle discovery search terms and defaults invalid search input to empty', async () => {
    const clientQuery = jest.fn().mockResolvedValueOnce({ rows: [], rowCount: 1 }).mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
    await expect(service.discoverPublicCircles('user-1', 'x'.repeat(100))).resolves.toEqual([]);
    expect(clientQuery.mock.calls[1][1][1]).toHaveLength(80);
    const nextClientQuery = jest.fn().mockResolvedValueOnce({ rows: [], rowCount: 1 }).mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) => work({ query: nextClientQuery }));
    await service.discoverPublicCircles('user-1', { unsafe: true });
    expect(nextClientQuery.mock.calls[1][1][1]).toBe('');
  });

});