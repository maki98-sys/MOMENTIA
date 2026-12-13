import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MembershipsService } from './memberships.service';

describe('MembershipsService', () => {
  const query = jest.fn();
  const transaction = jest.fn();
  const service = new MembershipsService({ query, transaction } as unknown as DatabaseService);

  beforeEach(() => { query.mockReset(); transaction.mockReset(); });

  it('requires active membership before listing members', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.list('u1','s1')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[1][0]).toContain("caller.state = 'active'");
  });

  it('lists only active, visible members after verifying caller access', async () => {
    const expected=[{user_id:'u1',role:'owner',display_name:'Member',avatar_media_id:null}];
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:expected,rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.list('u1','s1')).resolves.toEqual(expected);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[1][1]).toEqual(['s1','u1']);
    expect(clientQuery.mock.calls[1][0]).toContain('LEFT JOIN user_profiles');
    expect(clientQuery.mock.calls[1][0]).toContain("sm.state = 'active'");
    expect(clientQuery.mock.calls[1][0]).toContain("caller.state = 'active'");
    expect(clientQuery.mock.calls[1][0]).toContain("s.status IN ('active','archived')");
    expect(clientQuery.mock.calls[1][0]).toContain('NOT EXISTS');
  });

  it('rejects unsupported roles before querying', async () => {
    await expect(service.changeRole('u1', 's1', 'u2', 'owner')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('allows only the owner to grant admin role', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.changeRole('admin-1', 's1', 'u2', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery.mock.calls[1][0]).toContain("owner.role='owner'");
  });

  it('prevents admins from changing another admin role', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.changeRole('admin-1', 's1', 'admin-2', 'member')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery.mock.calls[1][0]).toContain("target.role<>'admin'");
    expect(clientQuery.mock.calls[1][0]).toContain("owner.role='owner'");
  });

  it('prevents moderators from removing another moderator', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.remove('mod-1', 's1', 'mod-2')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery.mock.calls[1][0]).toContain("target.role <> 'moderator' OR EXISTS");
    expect(clientQuery.mock.calls[1][0]).toContain("admin_or_owner.role IN ('owner','admin')");
  });

  it('prevents removing oneself through the moderation endpoint', async () => {
    await expect(service.remove('u1', 's1', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('transfers ownership atomically to another active member and records an audit event', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 's1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 'u2' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) =>
      work({ query: clientQuery }));
    await expect(service.transferOwnership('u1', 's1', 'u2')).resolves.toEqual({
      spaceId: 's1', previousOwnerId: 'u1', ownerId: 'u2',
    });
    expect(clientQuery).toHaveBeenCalledTimes(7);
    expect(clientQuery.mock.calls[3][0]).toContain("role = 'admin'");
    expect(clientQuery.mock.calls[4][0]).toContain("role = 'owner'");
    expect(clientQuery.mock.calls[5][0]).toContain('UPDATE spaces SET owner_id');
    expect(clientQuery.mock.calls[6][0]).toContain('space_audit_events');
  });

  it('rejects ownership transfer to a non-member without changing ownership', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 's1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    transaction.mockImplementationOnce(async (work: (client: unknown) => Promise<unknown>) =>
      work({ query: clientQuery }));
    await expect(service.transferOwnership('u1', 's1', 'u3')).rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(3);
  });

  it('prevents owner self-removal through leave', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.leave('owner-1', 's1')).rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery.mock.calls[1][0]).toContain("role <> 'owner'");
  });

  it('scopes member removal to an authorized active moderator', async () => {
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[{user_id:'u2',state:'removed'}],rowCount:1}).mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.remove('mod-1', 's1', 'u2')).resolves.toMatchObject({ state: 'removed' });
    expect(clientQuery.mock.calls[1][0]).toContain("actor.role IN ('owner','admin','moderator')");
    expect(clientQuery.mock.calls[1][1]).toEqual(['mod-1', 's1', 'u2']);
  });

  it('audits role changes and ends hosted audio sessions when the host loses moderation rights', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{role:'moderator'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{user_id:'u2',role:'member',state:'active'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'audio-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.changeRole('owner-1','s1','u2','member'))
      .resolves.toMatchObject({user_id:'u2',role:'member'});
    expect(clientQuery).toHaveBeenCalledTimes(7);
    expect(clientQuery.mock.calls[3][0]).toContain('membership.role_changed');
    expect(clientQuery.mock.calls[4][0]).toContain("state='ended'");
    expect(clientQuery.mock.calls[5][0]).toContain('audio_queue_items');
    expect(clientQuery.mock.calls[6][0]).toContain('audio_participants');
  });

  it('ends a departed host audio session and records the leave audit event', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{user_id:'u2',state:'left'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{session_id:'audio-1',role:'host'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'audio-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.leave('u2','s1')).resolves.toMatchObject({state:'left'});
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[2][0]).toContain('audio_participants');
    expect(clientQuery.mock.calls[3][0]).toContain("playback_state='ended'");
    expect(clientQuery.mock.calls[4][0]).toContain('audio_queue_items');
    expect(clientQuery.mock.calls[5][0]).toContain('membership.left');
  });

});
