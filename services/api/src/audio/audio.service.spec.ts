import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AudioService } from './audio.service';
import { DatabaseService } from '../database/database.service';

describe('AudioService', () => {
  const query = jest.fn();
  const transaction = jest.fn();
  const db = { query, transaction } as unknown as DatabaseService;
  const service = new AudioService(db);

  beforeEach(() => { query.mockReset(); transaction.mockReset(); });

  it('rejects heartbeat for a participant who is not active', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
    await expect(service.heartbeat('user-1', '11111111-1111-4111-8111-111111111111'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[3][0]).toContain("sp.status='active'");
  });

  it('refreshes heartbeat only for an active participant', async () => {
    const heartbeatAt = new Date('2026-11-18T04:00:00.000Z');
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{session_id:'11111111-1111-4111-8111-111111111111',last_heartbeat_at:heartbeatAt}],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
    await expect(service.heartbeat('user-1', '11111111-1111-4111-8111-111111111111'))
      .resolves.toEqual({ sessionId: '11111111-1111-4111-8111-111111111111', heartbeatAt });
    expect(clientQuery).toHaveBeenCalledTimes(4);
  });

  it('checks active audio participation under the shared authorization lock', async () => {
    const sessionId='11111111-1111-4111-8111-111111111111';
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.isActiveParticipant('11111111-1111-4111-8111-111111111111',sessionId)).resolves.toBe(true);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[1][0]).toContain('space_memberships');
  });

  it('rejects malformed space identifiers before database access', async () => {
    await expect(service.createSession('user-1', 'bad-id', 'external')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects providers outside the allowlist', async () => {
    await expect(service.createSession('user-1', '11111111-1111-4111-8111-111111111111', 'unknown')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('requires a host-controlled playback action', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({ rows: [{ id: 's', host_user_id: 'another-user', server_version: 1 }], rowCount: 1 });
    transaction.mockImplementation(async (operation: (client: { query: jest.Mock }) => Promise<unknown>) =>
      operation({ query: clientQuery }),
    );
    await expect(service.updatePlayback('user-1', '11111111-1111-4111-8111-111111111111', { action: 'play' }))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects unsupported playback actions before database access', async () => {
    await expect(service.updatePlayback('user-1', '11111111-1111-4111-8111-111111111111', { action: 'skip' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('clears the current track and resets position when the host ends playback', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'s',host_user_id:'user-1',state:'playing',server_version:7}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'s',state:'ended',playback_state:'ended',position_ms:0,current_item_id:null,server_version:8,playback_updated_at:new Date('2026-12-13T12:00:00.000Z')}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));

    await expect(service.updatePlayback('user-1','11111111-1111-4111-8111-111111111111',{action:'end',expectedVersion:7}))
      .resolves.toMatchObject({state:'ended',playback_state:'ended',position_ms:0,current_item_id:null,playback_updated_at:expect.any(Date)});
    const updateCall=clientQuery.mock.calls.find((call:any[])=>String(call[0]).includes('UPDATE audio_sessions SET'));
    expect(updateCall).toBeDefined();
    expect(updateCall[0]).toContain('position_ms=CASE');
    expect(updateCall[0]).toContain('current_item_id=CASE');
    expect(updateCall[0]).toContain('RETURNING id,state,playback_state,position_ms,current_item_id,server_version,updated_at,playback_updated_at');
    expect(updateCall[1][6]).toBe(true);
    expect(updateCall[1][7]).toBe(true);
    expect(clientQuery.mock.calls.at(-1)[0]).toContain("state='played'");
  });

  it('clears the current track when the host leaves the session', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'11111111-1111-4111-8111-111111111111',state:'playing'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'p',role:'host'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));

    await expect(service.leave('user-1','11111111-1111-4111-8111-111111111111'))
      .resolves.toMatchObject({left:true,sessionEnded:true,reason:'HOST_LEFT'});
    expect(clientQuery.mock.calls[3][0]).toContain('FOR UPDATE OF a');
    expect(clientQuery.mock.calls[4][0]).toContain('FOR UPDATE OF p');
    const endCall=clientQuery.mock.calls.find((call:any[])=>String(call[0]).includes("SET state='ended'"));
    expect(endCall).toBeDefined();
    expect(endCall[0]).toContain('current_item_id=NULL');
    expect(endCall[0]).toContain('position_ms=0');
  });

  it('rejects invalid votes before database access', async () => {
    await expect(service.vote('user-1', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 0))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });
  it('requires an active space for heartbeat, queue writes, playback and votes', async () => {
    const sessionId='11111111-1111-4111-8111-111111111111';
    const itemId='22222222-2222-4222-8222-222222222222';
    const trackReference='momentia-local-v1:'+Buffer.from(JSON.stringify({version:1,name:'track.mp3',size:1024,sha256:'a'.repeat(43)})).toString('base64url');

    const queueQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:sessionId,source_provider:'device_library'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{next_position:0}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:itemId}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:queueQuery}));
    await service.addQueueItem('user-1',sessionId,trackReference);
    expect(queueQuery.mock.calls[3][0]).toContain("sp.status='active'");

    const playbackQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'s',host_user_id:'user-1',state:'playing',server_version:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'s',state:'playing'}],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:playbackQuery}));
    await service.updatePlayback('user-1',sessionId,{action:'play'});
    expect(playbackQuery.mock.calls[3][0]).toContain("sp.status='active'");

    const voteQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{queue_item_id:itemId,vote:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:voteQuery}));
    await service.vote('user-1',sessionId,itemId,1);
    expect(voteQuery.mock.calls[3][0]).toContain("sp.status='active'");
    expect(voteQuery.mock.calls[3][0]).toContain('FOR UPDATE OF a');
  });

  it('locks the audio session before removing a queue item', async () => {
    const sessionId='11111111-1111-4111-8111-111111111111';
    const itemId='22222222-2222-4222-8222-222222222222';
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:sessionId}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:itemId}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));

    await expect(service.removeQueueItem('user-1',sessionId,itemId)).resolves.toEqual({removed:true});
    expect(clientQuery.mock.calls[3][0]).toContain('FOR UPDATE OF a');
    expect(clientQuery.mock.calls[4][0]).toContain("state='removed'");
    expect(clientQuery.mock.calls[5][0]).toContain('server_version=server_version+1');
  });

  it('requires an active account, membership and fresh heartbeat for socket participation', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.isActiveParticipant(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    )).resolves.toBe(true);
    expect(clientQuery.mock.calls[1][0]).toContain("u.status='active'");
    expect(clientQuery.mock.calls[1][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[1][0]).toContain('last_heartbeat_at');
  });


  it('rejects an unsafe stale participant timeout before opening a transaction', async () => {
    await expect(service.cleanupStaleParticipants(5)).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('expires stale participants transactionally and returns affected session ids', async () => {
    const sessionId='11111111-1111-4111-8111-111111111111';
    const clientQuery=jest.fn().mockResolvedValueOnce({rows:[{id:sessionId}],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
    await expect(service.cleanupStaleParticipants(45)).resolves.toEqual([sessionId]);
    expect(clientQuery).toHaveBeenCalledTimes(2);
    const cleanupSql=String(clientQuery.mock.calls[0][0]);
    expect(cleanupSql).toContain('WITH locked_sessions AS MATERIALIZED');
    expect(cleanupSql.indexOf('FOR UPDATE')).toBeLessThan(cleanupSql.indexOf('UPDATE audio_participants'));
    expect(cleanupSql).toContain('last_heartbeat_at');
    expect(clientQuery.mock.calls[0][1]).toEqual([45]);
    expect(clientQuery.mock.calls[1][0]).toContain("state='ended'");
  });

  it('rejects stale playback commands using the locked server version', async () => {
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'s',host_user_id:'user-1',state:'playing',server_version:4}],rowCount:1});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));

    await expect(service.updatePlayback(
      'user-1','11111111-1111-4111-8111-111111111111',{action:'pause',expectedVersion:3},
    )).rejects.toThrow('Playback state changed; refresh and retry.');
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[3][0]).toContain('FOR UPDATE OF a');
    expect(clientQuery.mock.calls.some((call:any[])=>String(call[0]).includes('UPDATE audio_sessions SET'))).toBe(false);
  });

  it('rejects queue votes unless the user is an active session participant', async () => {
    const sessionId='11111111-1111-4111-8111-111111111111';
    const itemId='22222222-2222-4222-8222-222222222222';
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{enabled:true}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));

    await expect(service.vote('user-1',sessionId,itemId,1)).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[3][0]).toContain('p.left_at IS NULL');
    expect(clientQuery.mock.calls[3][0]).toContain("q.state='queued'");
    expect(clientQuery.mock.calls.some((call:any[])=>String(call[0]).includes('INSERT INTO audio_votes'))).toBe(false);
  });


  it('allows only local device-library sessions and rejects external provider references', async () => {
    await expect(service.createSession('user-1', '11111111-1111-4111-8111-111111111111', 'spotify'))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.addQueueItem('user-1', '11111111-1111-4111-8111-111111111111', 'https://spotify.com/track/1'))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

});
