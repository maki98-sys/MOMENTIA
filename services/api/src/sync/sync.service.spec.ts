import { BadRequestException } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import { SyncService } from './sync.service';

describe('SyncService', () => {
  const query = jest.fn();
  const clientQuery = jest.fn();
  const transaction = jest.fn();
  const db = { query, transaction } as unknown as DatabaseService;
  const service = new SyncService(db);
  const client = { query: clientQuery };
  const deviceId = '123e4567-e89b-42d3-a456-426614174000';
  const operationId = '123e4567-e89b-42d3-a456-426614174001';

  beforeEach(() => {
    query.mockReset();
    clientQuery.mockReset();
    transaction.mockReset();
    transaction.mockImplementation(async (work: (connection: typeof client) => unknown) => work(client));
  });

  it('rejects malformed push envelopes before opening a transaction', async () => {
    await expect(service.push('user-1', null)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.push('user-1', { operations: [] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.push('user-1', { operations: [{ operationId: 'bad', type: 'post.create', payload: {} }] }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.push('user-1', { operations: [{
      operationId, type: 'unknown', payload: {},
    }] })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects unsupported operation properties and oversized operation batches and payloads', async () => {
    await expect(service.push('user-1', { operations: [{
      operationId, type: 'post.create', payload: {}, injected: true,
    }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.push('user-1', { operations: Array.from({ length: 51 }, (_, i) => ({
      operationId, type: 'post.create', payload: { i },
    })) })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.push('user-1', { operations: [{
      operationId, type: 'post.create', payload: { body: 'x'.repeat(64001) },
    }] })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('validates pull cursors and positive integer limits before database access', async () => {
    for (const cursor of ['-1', '1.5', '1e2', '1234567890123456789']) {
      await expect(service.pull('user-1', cursor)).rejects.toBeInstanceOf(BadRequestException);
    }
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(service.pull('user-1', undefined, limit)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it('requests a fresh snapshot when the client cursor is ahead of the server', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '3', latest_sequence: '9' }] });
    const result = await service.pull('user-1', '12');
    expect(result).toMatchObject({
      changes: [], nextCursor: '12', hasMore: false, resetRequired: true,
      resetReason: 'cursor_ahead', oldestCursor: '2', serverCursor: '9',
    });
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('requires a snapshot when requested change history has expired', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '20', latest_sequence: '90' }] });
    await expect(service.pull('user-1', '3')).resolves.toMatchObject({
      changes: [], nextCursor: '3', hasMore: false, resetRequired: true,
      resetReason: 'history_expired', oldestCursor: '19', serverCursor: '90',
    });
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('does not expose change-log payloads and caps pull page size at 500', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '1', latest_sequence: '700' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        sequence_id: '6', entity_type: 'post', entity_id: 'post-1',
        change_type: 'created', occurred_at: new Date(0), payload: { private: true },
      }] });
    const result = await service.pull('user-1', '5', 900);
    expect(clientQuery).toHaveBeenNthCalledWith(3, expect.any(String), ['user-1', '5', 500]);
    expect(result).toMatchObject({
      nextCursor: '6', hasMore: false, resetRequired: false, refreshRequired: true,
      changes: [{ sequence_id: '6', payload: null }],
    });
  });

  it('keeps the cursor unchanged when there are no changes', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '1', latest_sequence: '8' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.pull('user-1', '8', 20)).resolves.toMatchObject({
      changes: [], nextCursor: '8', hasMore: false, resetRequired: false,
      refreshRequired: false, serverCursor: '8',
    });
  });

  it('marks a full pull page as having more changes', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '1', latest_sequence: '4' }] })
      .mockResolvedValueOnce({ rowCount: 2, rows: [
        { sequence_id: '2', entity_type: 'post', entity_id: 'p1', change_type: 'created', occurred_at: new Date(0) },
        { sequence_id: '3', entity_type: 'post', entity_id: 'p2', change_type: 'created', occurred_at: new Date(1) },
      ] });
    await expect(service.pull('user-1', '1', 2)).resolves.toMatchObject({
      nextCursor: '3', hasMore: true, resetRequired: false, refreshRequired: true,
    });
  });

  it('executes a valid public post.create operation and stores its successful receipt', async () => {
    const post = {
      id: 'post-1', author_id: 'user-1', space_id: null, media_asset_id: null,
      body: 'hello', audience: 'public', status: 'published',
      created_at: new Date(0), published_at: new Date(0),
    };
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-1' }] }) // idempotency receipt
      .mockResolvedValueOnce({ rowCount: 1, rows: [post] }) // post insert
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // receipt completion

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'post.create', payload: { body: 'hello', audience: 'public' },
    }] })).resolves.toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId, state: 'succeeded', result: { entityType: 'post', id: 'post-1' } }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[2][0]).toContain('INSERT INTO posts');
    expect(clientQuery.mock.calls[3][0]).toContain("SET state='succeeded'");
  });

  it.each([
    ['EVENT',{type:'EVENT',name:'Offline birthday',visibility:'private',startsAt:'2026-12-20T18:00:00.000Z',endsAt:'2026-12-20T22:00:00.000Z'}],
    ['CIRCLE',{type:'CIRCLE',name:'Family circle',visibility:'unlisted',description:'Private family updates',joinPolicy:'approval'}],
  ])('creates an offline %s space under the normal plan and membership rules', async (_type,payload) => {
    const space={id:'space-1',type:payload.type,name:payload.name,visibility:payload.visibility,status:'active',owner_id:'user-1',created_at:new Date(0)};
    clientQuery
      .mockResolvedValueOnce({rows:[]}) // authorization lock
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-1'}]}) // idempotency receipt
      .mockResolvedValueOnce({rowCount:1,rows:[{max_spaces:5,features:{events:true,circles:true}}]}) // plan
      .mockResolvedValueOnce({rowCount:1,rows:[{total:0}]}) // quota
      .mockResolvedValueOnce({rowCount:1,rows:[space]}) // space
      .mockResolvedValueOnce({rowCount:1,rows:[]}) // owner membership
      .mockResolvedValueOnce({rowCount:1,rows:[]}); // event/circle details
    if (payload.type === 'EVENT') {
      clientQuery.mockResolvedValueOnce({rowCount:1,rows:[]}); // default shared event album
    }
    clientQuery.mockResolvedValueOnce({rowCount:1,rows:[]}); // successful receipt
    await expect(service.push('user-1',{operations:[{
      operationId,type:'space.create',payload,
    }]})).resolves.toMatchObject({
      accepted:1,rejected:0,
      results:[{operationId,state:'succeeded',result:{entityType:'space',id:'space-1',memberCount:1}}],
    });
    expect(clientQuery).toHaveBeenCalledTimes(payload.type === 'EVENT' ? 9 : 8);
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO spaces');
    expect(clientQuery.mock.calls[5][0]).toContain('INSERT INTO space_memberships');
    expect(clientQuery.mock.calls[6][0]).toContain(payload.type==='EVENT'?'INSERT INTO event_details':'INSERT INTO circle_details');
    if (payload.type === 'EVENT') {
      expect(clientQuery.mock.calls[7][0]).toContain('INSERT INTO space_albums');
      expect(clientQuery.mock.calls[7][0]).toContain('Momentos del evento');
    }
  });

  it('rejects an offline event whose end time is equal to its start time', async () => {
    const payload = {
      type: 'EVENT',
      name: 'Offline event',
      visibility: 'private',
      startsAt: '2026-12-20T18:00:00.000Z',
      endsAt: '2026-12-20T18:00:00.000Z',
    };
    const fingerprint = require('node:crypto').createHash('sha256')
      .update(JSON.stringify({
        payload: {
          endsAt: payload.endsAt,
          name: payload.name,
          startsAt: payload.startsAt,
          type: payload.type,
          visibility: payload.visibility,
        },
        type: 'space.create',
      })).digest('hex');

    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-1' }] }); // initial receipt
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // persist rejected receipt
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: 'space.create',
        state: 'rejected',
        error_code: 'INVALID_EVENT_RANGE',
        request_hash: fingerprint,
      }] }); // read rejected receipt

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'space.create', payload,
    }] })).resolves.toMatchObject({
      accepted: 0,
      rejected: 1,
      results: [{ operationId, state: 'rejected', errorCode: 'INVALID_EVENT_RANGE' }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('dispatches every supported operation and persists invalid domain payloads as rejected receipts', async () => {
    const types = [
      'post.create', 'space.create', 'timeline.add', 'comment.create', 'comment.update', 'comment.remove',
      'reaction.set', 'reaction.remove', 'album.item.add', 'album.item.remove',
      'event.rsvp.set', 'event.rsvp.remove', 'couple.journal.create',
      'couple.journal.update', 'couple.journal.remove', 'circle.join_request.create', 'circle.join_request.cancel', 'circle.join_request.respond',
      'event.invitation.create', 'event.invitation.respond', 'event.invitation.cancel',
    ];

    for (const type of types) {
      clientQuery.mockReset();
      query.mockReset();
      clientQuery
        .mockResolvedValueOnce({ rows: [] }) // authorization lock
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-1' }] }); // new receipt
      const fingerprint = require('node:crypto').createHash('sha256')
        .update(JSON.stringify({ payload: {}, type })).digest('hex');
      query
        .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // persist rejection
        .mockResolvedValueOnce({ rowCount: 1, rows: [{
          operation_type: type, state: 'rejected', error_code: 'DOMAIN_VALIDATION_FAILED',
          request_hash: fingerprint,
        }] }); // read the persisted rejection receipt

      const result = await service.push('user-1', { operations: [{
        operationId, type, payload: {},
      }] });

      expect(result).toMatchObject({
        accepted: 0, rejected: 1,
        results: [{ operationId, state: 'rejected', errorCode: 'DOMAIN_VALIDATION_FAILED', replayed: true }],
      });
      expect(transaction).toHaveBeenCalled();
      expect(clientQuery).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledTimes(2);
    }
  });

  it('replays a successful push receipt for an identical idempotency key and payload', async () => {
    // Match SyncService.canonicalJson: object keys are sorted recursively.
    const operation = { operationId, type: 'post.create', payload: { body: 'same body' } };
    const fingerprint = require('node:crypto').createHash('sha256')
      .update('{"payload":{"body":"same body"},"type":"post.create"}').digest('hex');
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: operation.type, state: 'succeeded', result: { postId: 'p1' },
        error_code: null, request_hash: fingerprint, created_at: new Date(),
      }] });
    await expect(service.push('user-1', { operations: [operation] })).resolves.toMatchObject({
      accepted: 1, rejected: 0, results: [{ operationId, state: 'succeeded', replayed: true }],
    });
  });

  it('rejects reuse of an idempotency key with a different request body', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: 'post.create', state: 'succeeded', result: { postId: 'p1' },
        error_code: null, request_hash: 'different-fingerprint', created_at: new Date(),
      }] });
    await expect(service.push('user-1', { operations: [{
      operationId, type: 'post.create', payload: { body: 'new body' },
    }] })).resolves.toMatchObject({
      accepted: 0, rejected: 1, results: [{ operationId, state: 'rejected', errorCode: 'IDEMPOTENCY_KEY_REUSED' }],
    });
  });

  it('releases only the snapshot owned by the authenticated user and reports missing snapshots', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'snapshot-1' }] });
    await expect(service.releaseSnapshot('user-1', deviceId)).resolves.toEqual({ released: true });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('id=$1 AND user_id=$2 RETURNING id'), [deviceId, 'user-1']);
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.releaseSnapshot('user-1', deviceId)).resolves.toEqual({ released: false });
    await expect(service.releaseSnapshot('user-1', 'not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates checkpoint ownership fields before starting a transaction', async () => {
    await expect(service.saveCheckpoint('user-1', { cursor: '4' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveCheckpoint('user-1', { deviceId: 'not-a-uuid', cursor: '4' }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '-1' }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '4', injected: true }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('persists a checkpoint only for an active device and never advances beyond the server cursor', async () => {
    clientQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: deviceId }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ value: '8' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ device_id: deviceId, last_sequence_id: '5' }] });
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '5' })).resolves.toMatchObject({
      device_id: deviceId, last_sequence_id: '5',
    });
    expect(clientQuery).toHaveBeenCalledTimes(3);
    expect(clientQuery.mock.calls[2][0]).toContain('GREATEST(sync_device_cursors.last_sequence_id,EXCLUDED.last_sequence_id)');
    expect(clientQuery.mock.calls[2][1]).toEqual([deviceId, 'user-1', '5']);

    clientQuery.mockReset();
    clientQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: deviceId }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ value: '4' }] });
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '5' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects revoked or foreign devices and checkpoint ownership conflicts', async () => {
    clientQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '0' }))
      .rejects.toBeInstanceOf(BadRequestException);

    clientQuery.mockReset();
    clientQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: deviceId }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ value: '4' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.saveCheckpoint('user-1', { deviceId, cursor: '2' }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports healthy device sync status and recommends a snapshot for expired history', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{
      id: deviceId, platform: 'ios', last_seen_at: new Date(0), revoked_at: null,
      device_cursor: '8', oldest_sequence: '3', latest_sequence: '9',
    }] });
    await expect(service.getDeviceSyncStatus('user-1', deviceId)).resolves.toMatchObject({
      deviceId, platform: 'ios', cursor: '8', oldestCursor: '2', serverCursor: '9',
      resetRequired: false, resetReason: null, recommendedAction: 'pull',
    });

    query.mockResolvedValueOnce({ rowCount: 1, rows: [{
      id: deviceId, platform: 'android', last_seen_at: new Date(0), revoked_at: null,
      device_cursor: '1', oldest_sequence: '5', latest_sequence: '9',
    }] });
    await expect(service.getDeviceSyncStatus('user-1', deviceId)).resolves.toMatchObject({
      resetRequired: true, resetReason: 'history_expired', recommendedAction: 'snapshot',
    });
  });

  it('rejects missing or revoked devices when reading sync status', async () => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.getDeviceSyncStatus('user-1', deviceId)).rejects.toBeInstanceOf(BadRequestException);
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{
      id: deviceId, platform: 'android', revoked_at: new Date(), device_cursor: '0',
      oldest_sequence: '0', latest_sequence: '0',
    }] });
    await expect(service.getDeviceSyncStatus('user-1', deviceId)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects invalid snapshot input and section names', async () => {
    clientQuery.mockResolvedValue({ rowCount: 0, rows: [] });
    await expect(service.snapshot('user-1', null)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { sections: ['unknown'] })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid device IDs before querying sync status', async () => {
    await expect(service.getDeviceSyncStatus('user-1', 'bad-device')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('requires a snapshot when a device cursor is ahead of the server cursor', async () => {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{
      id: deviceId, platform: 'android', last_seen_at: new Date(0), revoked_at: null,
      device_cursor: '12', oldest_sequence: '3', latest_sequence: '9',
    }] });
    await expect(service.getDeviceSyncStatus('user-1', deviceId)).resolves.toMatchObject({
      cursor: '12', serverCursor: '9', resetRequired: true,
      resetReason: 'cursor_ahead', recommendedAction: 'snapshot',
    });
  });

  it('handles an empty change log without requesting a reset for a new device', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ oldest_sequence: '0', latest_sequence: '0' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await expect(service.pull('user-1', '0')).resolves.toMatchObject({
      changes: [], nextCursor: '0', hasMore: false, resetRequired: false,
      refreshRequired: false, serverCursor: '0',
    });
    expect(clientQuery).toHaveBeenCalledTimes(3);
  });

  it('rejects snapshot offsets that target an unrequested section', async () => {
    clientQuery.mockResolvedValue({ rowCount: 0, rows: [] });
    await expect(service.snapshot('user-1', {
      sections: ['profile'], offsets: { posts: 10 },
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('creates a comment only after confirming the target post is visible to the actor', async () => {
    const postId = '123e4567-e89b-42d3-a456-426614174010';
    const comment = {
      id: '123e4567-e89b-42d3-a456-426614174011',
      post_id: postId, author_id: 'user-1', body: 'hello world',
      status: 'visible', created_at: new Date(0),
    };
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-comment' }] }) // idempotency receipt
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        id: postId, author_id: 'author-1', space_id: null,
        audience: 'public', status: 'published', comment_id: null,
      }] }) // target post
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // visibility and block check
      .mockResolvedValueOnce({ rowCount: 1, rows: [comment] }) // comment insert
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // successful receipt

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'comment.create', payload: { postId, body: '  hello world  ' },
    }] })).resolves.toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId, state: 'succeeded', result: {
        entityType: 'comment', id: comment.id, body: 'hello world',
      } }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO post_comments');
    expect(clientQuery.mock.calls[4][1]).toEqual([postId, 'user-1', 'hello world']);
    expect(clientQuery.mock.calls[5][0]).toContain("SET state='succeeded'");
  });

  it('rejects comment creation when the actor cannot access the target post', async () => {
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-comment' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        id: '123e4567-e89b-42d3-a456-426614174010', author_id: 'author-1',
        space_id: null, audience: 'private', status: 'published', comment_id: null,
      }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: 'comment.create', state: 'rejected',
        error_code: 'TARGET_NOT_ACCESSIBLE',
        request_hash: require('node:crypto').createHash('sha256')
          .update(JSON.stringify({ payload: {
            body: 'not allowed', postId: '123e4567-e89b-42d3-a456-426614174010',
          }, type: 'comment.create' })).digest('hex'),
      }] });
    await expect(service.push('user-1', { operations: [{
      operationId, type: 'comment.create',
      payload: { postId: '123e4567-e89b-42d3-a456-426614174010', body: 'not allowed' },
    }] })).resolves.toMatchObject({
      accepted: 0, rejected: 1,
      results: [{ operationId, state: 'rejected', errorCode: 'TARGET_NOT_ACCESSIBLE', replayed: true }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls.some(call => String(call[0]).includes('INSERT INTO post_comments'))).toBe(false);
  });


  it('sets a reaction only after confirming access to the target post and stores the result', async () => {
    const postId = '123e4567-e89b-42d3-a456-426614174020';
    const reaction = {
      id: '123e4567-e89b-42d3-a456-426614174021',
      target_type: 'post', target_id: postId, user_id: 'user-1',
      reaction_type: 'love', created_at: new Date(0),
    };
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-reaction' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        id: postId, author_id: 'author-1', space_id: null,
        audience: 'public', status: 'published', comment_id: null,
      }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [reaction] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'reaction.set',
      payload: { targetType: 'post', targetId: postId, reactionType: 'love' },
    }] })).resolves.toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId, state: 'succeeded', result: {
        entityType: 'reaction', id: reaction.id, reaction_type: 'love',
      } }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO content_reactions');
    expect(clientQuery.mock.calls[4][0]).toContain('ON CONFLICT');
    expect(clientQuery.mock.calls[5][0]).toContain("SET state='succeeded'");
  });

  it('removes only the authenticated actor reaction after target visibility is verified', async () => {
    const postId = '123e4567-e89b-42d3-a456-426614174022';
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-remove-reaction' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        id: postId, author_id: 'author-1', space_id: null,
        audience: 'public', status: 'published', comment_id: null,
      }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // delete own reaction
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // successful receipt

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'reaction.remove',
      payload: { targetType: 'post', targetId: postId },
    }] })).resolves.toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId, state: 'succeeded', result: {
        entityType: 'reaction', targetType: 'post', targetId: postId, removed: true,
      } }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(6);
    expect(clientQuery.mock.calls[4][0]).toContain('DELETE FROM content_reactions');
    expect(clientQuery.mock.calls[4][1]).toEqual(['post', postId, 'user-1']);
  });


  it('updates only the actor-owned visible comment after checking post and comment visibility', async () => {
    const commentId = '123e4567-e89b-42d3-a456-426614174020';
    const postId = '123e4567-e89b-42d3-a456-426614174021';
    const updated = {
      id: commentId, post_id: postId, author_id: 'user-1',
      body: 'edited text', status: 'visible', created_at: new Date(0),
    };
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'receipt-update' }] }) // receipt
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        id: postId, author_id: 'author-1', space_id: null,
        audience: 'public', status: 'published', comment_id: commentId,
      }] }) // comment target and parent post
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // post visibility
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ '?column?': 1 }] }) // comment author/block visibility
      .mockResolvedValueOnce({ rowCount: 1, rows: [updated] }) // owned comment update
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // receipt completion

    await expect(service.push('user-1', { operations: [{
      operationId, type: 'comment.update', payload: { commentId, body: ' edited text ' },
    }] })).resolves.toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId, state: 'succeeded', result: {
        entityType: 'comment', id: commentId, body: 'edited text',
      } }],
    });
    expect(clientQuery).toHaveBeenCalledTimes(7);
    expect(clientQuery.mock.calls[5][0]).toContain('UPDATE post_comments SET body=$3');
    expect(clientQuery.mock.calls[5][0]).toContain('author_id=$2 AND status=\'visible\'');
    expect(clientQuery.mock.calls[5][1]).toEqual([commentId, 'user-1', 'edited text']);
    expect(clientQuery.mock.calls[6][0]).toContain("SET state='succeeded'");
  });

  it('removes only an actor-owned comment after validating parent-post visibility', async () => {
    const commentId='123e4567-e89b-42d3-a456-426614174030';
    const postId='123e4567-e89b-42d3-a456-426614174031';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-remove-comment'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:postId,author_id:'author-1',space_id:null,audience:'public',status:'published',comment_id:commentId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{'?column?':1}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{'?column?':1}]}) // comment author/block visibility
      .mockResolvedValueOnce({rowCount:1,rows:[{id:commentId,post_id:postId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'comment.remove',payload:{commentId}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'comment',id:commentId,postId,removed:true}}]});
    expect(clientQuery.mock.calls[5][0]).toContain("author_id=$2 AND status='visible'");
    expect(clientQuery.mock.calls[6][0]).toContain('DELETE FROM content_reactions');
  });

  it('adds a timeline post only for an active non-guest member and a visible space post', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174032', postId='123e4567-e89b-42d3-a456-426614174033';
    const entry={id:'123e4567-e89b-42d3-a456-426614174034',space_id:spaceId,post_id:postId,media_asset_id:null,source:'post'};
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-timeline'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{role:'member'}]}).mockResolvedValueOnce({rowCount:1,rows:[{id:postId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[entry]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'timeline.add',payload:{spaceId,postId,source:'post'}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'timeline_entry',id:entry.id}}]});
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[3][0]).toContain("p.audience='space'");
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO timeline_entries');
  });

  it('locks a ready actor-owned media asset before adding it to a timeline', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174051';
    const mediaAssetId='123e4567-e89b-42d3-a456-426614174052';
    const entryId='123e4567-e89b-42d3-a456-426614174053';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-timeline-media'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{role:'member'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:mediaAssetId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:entryId,space_id:spaceId,media_asset_id:mediaAssetId,source:'upload'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'timeline.add',payload:{spaceId,mediaAssetId,source:'upload'}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'timeline_entry',id:entryId}}]});
    expect(clientQuery.mock.calls[3][0]).toContain("owner_id=$2 AND status='ready' FOR SHARE");
    expect(clientQuery.mock.calls[3][1]).toEqual([mediaAssetId,'user-1']);
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO timeline_entries');
  });

  it('adds a ready owned media asset to an accessible album and records timeline/audit entries', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174035', albumId='123e4567-e89b-42d3-a456-426614174036';
    const mediaAssetId='123e4567-e89b-42d3-a456-426614174037', itemId='123e4567-e89b-42d3-a456-426614174038';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-album-add'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:albumId,visibility:'members',role:'member'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:mediaAssetId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:itemId,album_id:albumId,media_asset_id:mediaAssetId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'album.item.add',payload:{spaceId,albumId,mediaAssetId,caption:'moment'}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'album_item',id:itemId}}]});
    expect(clientQuery.mock.calls[3][0]).toContain("owner_id=$2 AND status='ready'");
    expect(clientQuery.mock.calls[5][0]).toContain('INSERT INTO timeline_entries');
    expect(clientQuery.mock.calls[6][0]).toContain('album.item_added');
  });

  it('removes an album item only by its contributor or a space moderator', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174039', albumId='123e4567-e89b-42d3-a456-426614174040';
    const itemId='123e4567-e89b-42d3-a456-426614174041';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-album-remove'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:itemId,added_by:'user-1',role:'member'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'album.item.remove',payload:{spaceId,albumId,itemId}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'album_item',id:itemId,removed:true}}]});
    expect(clientQuery.mock.calls[2][0]).toContain("s.status='active'");
    expect(clientQuery.mock.calls[2][0]).toContain('FOR UPDATE OF i,sm,s');
    expect(clientQuery.mock.calls[3][0]).toContain("status='removed'");
    expect(clientQuery.mock.calls[4][0]).toContain('album.item_removed');
  });

  it('rejects album-item removal by a non-contributor who is not a moderator', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174054';
    const albumId='123e4567-e89b-42d3-a456-426614174055';
    const itemId='123e4567-e89b-42d3-a456-426614174056';
    const payload={spaceId,albumId,itemId};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{albumId,itemId,spaceId},type:'album.item.remove'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-album-remove-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:itemId,added_by:'another-user',role:'member'}]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'album.item.remove',state:'rejected',
        error_code:'ALBUM_ITEM_NOT_REMOVABLE',request_hash:requestHash,
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'album.item.remove',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'ALBUM_ITEM_NOT_REMOVABLE',replayed:true}],
      });
    expect(clientQuery).toHaveBeenCalledTimes(3);
    expect(clientQuery.mock.calls[2][0]).toContain('FOR UPDATE OF i,sm,s');
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes("SET status='removed'"))).toBe(false);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('album.item_removed'))).toBe(false);
  });

  it('sets an RSVP only for an active member of an active event', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174042';
    const rsvp={id:'123e4567-e89b-42d3-a456-426614174043',space_id:spaceId,user_id:'user-1',response:'going',guest_count:2};
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-rsvp-set'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId,ends_at:null}]})
      .mockResolvedValueOnce({rowCount:1,rows:[rsvp]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'event.rsvp.set',payload:{spaceId,response:'going',guestCount:2,note:'plus two'}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'event_rsvp',id:rsvp.id,response:'going',guest_count:2}}]});
    expect(clientQuery.mock.calls[2][0]).toContain("s.type='EVENT' AND s.status='active'");
    expect(clientQuery.mock.calls[3][0]).toContain('ON CONFLICT(space_id,user_id)');
  });

  it('removes only the authenticated user RSVP from an active event membership', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174044';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-rsvp-remove'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'rsvp-1',space_id:spaceId}]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'event.rsvp.remove',payload:{spaceId}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'event_rsvp',spaceId,removed:true}}]});
    expect(clientQuery.mock.calls[2][0]).toContain('r.user_id=$2');
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
  });

  it('creates an encrypted couple journal entry only after entitlement, two-person membership and shared-key checks', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174045', entryId='123e4567-e89b-42d3-a456-426614174046';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-create'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{enabled:true}]}).mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2,safety_numbers:1}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:entryId,space_id:spaceId,author_id:'user-1',key_version:1}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.create',payload:{spaceId,entryId,ciphertext:'YQ==',nonce:'AAAAAAAAAAAAAAAA',keyVersion:1,encryptionVersion:1}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'couple_journal_entry',id:entryId}}]});
    expect(clientQuery.mock.calls[4][0]).toContain('count(DISTINCT available.user_id)');
    expect(clientQuery.mock.calls[6][0]).toContain('INSERT INTO couple_journal_entries');
  });

  it('rejects couple journal creation when the encryption key is not shared with both active members', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174057';
    const entryId='123e4567-e89b-42d3-a456-426614174058';
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-key-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{enabled:true}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:1}]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'couple.journal.create',state:'rejected',
        error_code:'COUPLE_KEY_NOT_SHARED',
        request_hash:require('node:crypto').createHash('sha256')
          .update(JSON.stringify({payload:{ciphertext:'YQ==',encryptionVersion:1,entryId,keyVersion:1,nonce:'AAAAAAAAAAAAAAAA',spaceId},type:'couple.journal.create'})).digest('hex'),
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.create',payload:{
      spaceId,entryId,ciphertext:'YQ==',nonce:'AAAAAAAAAAAAAAAA',keyVersion:1,encryptionVersion:1,
    }}]})).resolves.toMatchObject({
      accepted:0,rejected:1,
      results:[{operationId,state:'rejected',errorCode:'COUPLE_KEY_NOT_SHARED',replayed:true}],
    });
    expect(clientQuery).toHaveBeenCalledTimes(5);
    expect(clientQuery.mock.calls[4][0]).toContain('count(DISTINCT available.user_id)');
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO couple_journal_entries'))).toBe(false);
    expect(query.mock.calls[0][0]).toContain('INSERT INTO sync_operation_receipts');
  });

  it('updates only the author-owned encrypted couple journal entry', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174047', entryId='123e4567-e89b-42d3-a456-426614174048';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-update'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{enabled:true}]}).mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2,safety_numbers:1}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:entryId,space_id:spaceId,author_id:'user-1',key_version:1}]})
      .mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.update',payload:{spaceId,entryId,ciphertext:'Yg==',nonce:'AAAAAAAAAAAAAAAA',keyVersion:1,encryptionVersion:1}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'couple_journal_entry',id:entryId}}]});
    expect(clientQuery.mock.calls[6][0]).toContain('author_id=$3');
    expect(clientQuery.mock.calls[6][1]).toEqual([entryId,spaceId,'user-1',Buffer.from('b'),Buffer.alloc(12),1]);
  });

  it('allows the author to delete a couple journal entry after plan entitlement expires', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174049', entryId='123e4567-e89b-42d3-a456-426614174050';
    clientQuery.mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-remove'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:entryId}]}).mockResolvedValueOnce({rowCount:1,rows:[]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.remove',payload:{spaceId,entryId}}]}))
      .resolves.toMatchObject({accepted:1,rejected:0,results:[{state:'succeeded',result:{entityType:'couple_journal_entry',id:entryId,deleted:true}}]});
    expect(clientQuery).toHaveBeenCalledTimes(5);
    expect(clientQuery.mock.calls[2][0]).toContain("s.type='COUPLE' AND s.status='active'");
    expect(clientQuery.mock.calls[3][0]).toContain('author_id=$3');
    expect(clientQuery.mock.calls[3][0]).toContain('deleted_at IS NULL');
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('subscription_plans'))).toBe(false);
  });

  it('rejects couple journal writes when the couple space is inactive or the actor membership was revoked', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174058';
    const entryId='123e4567-e89b-42d3-a456-426614174059';
    const payload={spaceId,entryId,ciphertext:'YQ==',nonce:'AAAAAAAAAAAAAAAA',keyVersion:1,encryptionVersion:1};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{ciphertext:'YQ==',encryptionVersion:1,entryId,keyVersion:1,nonce:'AAAAAAAAAAAAAAAA',spaceId},type:'couple.journal.create'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-couple-access-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{enabled:true}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'couple.journal.create',state:'rejected',
        error_code:'COUPLE_SPACE_ACCESS_DENIED',request_hash:requestHash,
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.create',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'COUPLE_SPACE_ACCESS_DENIED',replayed:true}],
      });
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[3][0]).toContain("mine.state='active'");
    expect(clientQuery.mock.calls[3][0]).toContain("s.status='active'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('couple_space_key_envelopes'))).toBe(false);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO couple_journal_entries'))).toBe(false);
    expect(query.mock.calls[0][0]).toContain('INSERT INTO sync_operation_receipts');
  });

  it('rejects adding an album item when the album space is inactive or membership is no longer active', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174059';
    const albumId='123e4567-e89b-42d3-a456-426614174060';
    const mediaAssetId='123e4567-e89b-42d3-a456-426614174061';
    const payload={spaceId,albumId,mediaAssetId};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{albumId,mediaAssetId,spaceId},type:'album.item.add'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-album-access-denied'}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'album.item.add',state:'rejected',
        error_code:'ALBUM_ACCESS_DENIED',request_hash:requestHash,
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'album.item.add',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'ALBUM_ACCESS_DENIED',replayed:true}],
      });
    expect(clientQuery).toHaveBeenCalledTimes(3);
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[2][0]).toContain("s.status='active'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('FROM media_assets'))).toBe(false);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO space_album_items'))).toBe(false);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('space_audit_events'))).toBe(false);
  });

  it('rejects updating an encrypted couple journal entry owned by another member', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174062';
    const entryId='123e4567-e89b-42d3-a456-426614174063';
    const payload={spaceId,entryId,ciphertext:'Yg==',nonce:'AAAAAAAAAAAAAAAA',keyVersion:1,encryptionVersion:1};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{ciphertext:'Yg==',encryptionVersion:1,entryId,keyVersion:1,nonce:'AAAAAAAAAAAAAAAA',spaceId},type:'couple.journal.update'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-update-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{enabled:true}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{total:2,safety_numbers:1}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'couple.journal.update',state:'rejected',
        error_code:'JOURNAL_ENTRY_NOT_OWNED',request_hash:requestHash,
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.update',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'JOURNAL_ENTRY_NOT_OWNED',replayed:true}],
      });
    expect(clientQuery.mock.calls[6][0]).toContain('author_id=$3');
    expect(clientQuery.mock.calls[6][1]).toEqual([entryId,spaceId,'user-1',Buffer.from('b'),Buffer.alloc(12),1]);
    expect(query.mock.calls[0][0]).toContain("VALUES($1,$2,$3,$4,'rejected',$5,now())");
  });

  it('rejects deleting an encrypted couple journal entry owned by another member', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174064';
    const entryId='123e4567-e89b-42d3-a456-426614174065';
    const payload={spaceId,entryId};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{entryId,spaceId},type:'couple.journal.remove'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-journal-remove-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:spaceId}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'couple.journal.remove',state:'rejected',
        error_code:'JOURNAL_ENTRY_NOT_OWNED',request_hash:requestHash,
      }]});
    await expect(service.push('user-1',{operations:[{operationId,type:'couple.journal.remove',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'JOURNAL_ENTRY_NOT_OWNED',replayed:true}],
      });
    expect(clientQuery.mock.calls[3][0]).toContain('author_id=$3');
    expect(clientQuery.mock.calls[3][0]).toContain('deleted_at IS NULL');
    expect(clientQuery.mock.calls[3][1]).toEqual([entryId,spaceId,'user-1']);
    expect(query.mock.calls[0][0]).toContain("VALUES($1,$2,$3,$4,'rejected',$5,now())");
  });

  it('rejects unsupported snapshot fields, invalid IDs, limits and offset shapes', async () => {
    clientQuery.mockResolvedValue({ rowCount: 0, rows: [] });
    await expect(service.snapshot('user-1', { injected: true })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { snapshotId: 'not-a-uuid' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { limit: 0 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { limit: 1001 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { offsets: [] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { offsets: { unknown: 1 } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.snapshot('user-1', { sections: ['profile'], offsets: { posts: 1 } }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).toHaveBeenCalledTimes(7);
  });


  it('rejects adding a suspended author post to a space timeline', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174071';
    const postId='123e4567-e89b-42d3-a456-426614174072';
    const payload={spaceId,postId,source:'post'};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{postId,source:'post',spaceId},type:'timeline.add'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-suspended-timeline'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{role:'member'}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'timeline.add',state:'rejected',
        error_code:'POST_NOT_FOUND',request_hash:requestHash,
      }]});

    await expect(service.push('user-1',{operations:[{operationId,type:'timeline.add',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'POST_NOT_FOUND',replayed:true}],
      });
    expect(clientQuery.mock.calls[3][0]).toContain("JOIN users u ON u.id=p.author_id AND u.status='active'");
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO timeline_entries'))).toBe(false);
  });


  it('rejects guest counts for interested or declined RSVPs and persists the rejection receipt', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174073';
    const payload={spaceId,response:'interested',guestCount:1};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{guestCount:1,response:'interested',spaceId},type:'event.rsvp.set'})).digest('hex');
    clientQuery.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-rsvp-guests-invalid'}]});
    query.mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'event.rsvp.set',state:'rejected',
        error_code:'GUESTS_REQUIRE_GOING_RSVP',request_hash:requestHash,
      }]});

    await expect(service.push('user-1',{operations:[{operationId,type:'event.rsvp.set',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'GUESTS_REQUIRE_GOING_RSVP',replayed:true}],
      });
    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('FROM event_details'))).toBe(false);
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO event_rsvps'))).toBe(false);
  });


  it('rejects invalid RSVP guest-count boundaries and oversized notes before querying the event', async () => {
    const spaceId='123e4567-e89b-42d3-a456-426614174074';
    const invalidCases = [
      { payload:{spaceId,response:'going',guestCount:-1}, code:'INVALID_GUEST_COUNT' },
      { payload:{spaceId,response:'going',guestCount:21}, code:'INVALID_GUEST_COUNT' },
      { payload:{spaceId,response:'going',guestCount:1.5}, code:'INVALID_GUEST_COUNT' },
      { payload:{spaceId,response:'going',guestCount:0,note:'x'.repeat(501)}, code:'INVALID_RSVP_NOTE' },
    ];

    for (const [index, item] of invalidCases.entries()) {
      clientQuery.mockReset();
      query.mockReset();
      clientQuery.mockResolvedValueOnce({rows:[]})
        .mockResolvedValueOnce({rowCount:1,rows:[{id:`receipt-rsvp-invalid-${index}`}]});
      const canonicalPayload=Object.fromEntries(Object.entries(item.payload).sort(([a],[b])=>a.localeCompare(b)));
      const requestHash=require('node:crypto').createHash('sha256')
        .update(JSON.stringify({payload:canonicalPayload,type:'event.rsvp.set'})).digest('hex');
      query.mockResolvedValueOnce({rowCount:1,rows:[]})
        .mockResolvedValueOnce({rowCount:1,rows:[{
          operation_type:'event.rsvp.set',state:'rejected',error_code:item.code,request_hash:requestHash,
        }]});

      await expect(service.push('user-1',{operations:[{
        operationId:`123e4567-e89b-42d3-a456-4266141740${75+index}`,
        type:'event.rsvp.set',payload:item.payload,
      }]})).resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{state:'rejected',errorCode:item.code,replayed:true}],
      });
      expect(clientQuery).toHaveBeenCalledTimes(2);
      expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('FROM event_details'))).toBe(false);
      expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO event_rsvps'))).toBe(false);
      expect(query.mock.calls[0][0]).toContain('INSERT INTO sync_operation_receipts');
    }
  });


  it('materializes all sixteen snapshot sections through their authorized queries', async () => {
    const sections = [
      'profile','relationships','blocks','spaces','posts','comments','reactions','timeline',
      'albums','notifications','notificationPreferences','devices','rsvps','coupleJournal',
      'coupleKeyEnvelopes','media',
    ];
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT COALESCE(MAX(sequence_id)')) return { rows: [{ cursor: '42' }] };
      if (sql.includes('INSERT INTO sync_snapshot_sessions')) return { rows: [{
        id: '123e4567-e89b-42d3-a456-426614174099', created_at: new Date(0),
      }] };
      if (sql.includes('ORDER BY created_at DESC OFFSET 1')) return { rowCount: 1, rows: [{ id: '123e4567-e89b-42d3-a456-426614174098' }] };
      return { rowCount: 0, rows: [] };
    });

    const result = await service.snapshot('user-1', { sections });

    expect(result.sections).toEqual(sections);
    expect(result.data).toEqual(Object.fromEntries(sections.map(section => [section, []])));
    expect(result).toMatchObject({ cursor: '42', hasMore: false, nextOffsets: {} });
    expect(clientQuery).toHaveBeenCalledTimes(24);
    const sectionQueries = clientQuery.mock.calls.slice(5, 21);
    expect(sectionQueries).toHaveLength(16);
    expect(sectionQueries.map(([sql]) => String(sql))).toEqual(expect.arrayContaining([
      expect.stringContaining('user_profiles'),
      expect.stringContaining('FROM user_relationships'),
      expect.stringContaining('FROM user_blocks'),
      expect.stringContaining('spaces s'),
      expect.stringContaining('FROM posts'),
      expect.stringContaining('FROM post_comments'),
      expect.stringContaining('FROM content_reactions'),
      expect.stringContaining('FROM timeline_entries'),
      expect.stringContaining('FROM space_albums'),
      expect.stringContaining('FROM notifications'),
      expect.stringContaining('FROM notification_preferences'),
      expect.stringContaining('FROM devices'),
      expect.stringContaining('FROM event_rsvps'),
      expect.stringContaining('FROM couple_journal_entries'),
      expect.stringContaining('FROM couple_space_key_envelopes'),
      expect.stringContaining('FROM media_assets'),
    ]));
  });

  it('replays rejected receipts and expires stale processing receipts', async () => {
    const operation = { operationId, type: 'post.create', payload: { body: 'same body' } };
    const fingerprint = require('node:crypto').createHash('sha256')
      .update('{"payload":{"body":"same body"},"type":"post.create"}').digest('hex');
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: operation.type, state: 'rejected', error_code: 'DOMAIN_VALIDATION_FAILED',
        request_hash: fingerprint, created_at: new Date(),
      }] });
    await expect(service.push('user-1', { operations: [operation] })).resolves.toMatchObject({
      rejected: 1, results: [{ state: 'rejected', errorCode: 'DOMAIN_VALIDATION_FAILED', replayed: true }],
    });

    clientQuery.mockReset();
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: operation.type, state: 'processing', error_code: null,
        request_hash: fingerprint, created_at: new Date(Date.now() - 11 * 60 * 1000),
      }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    await expect(service.push('user-1', { operations: [operation] })).resolves.toMatchObject({
      rejected: 1, results: [{ state: 'rejected', errorCode: 'SYNC_OPERATION_INTERRUPTED', replayed: true }],
    });
    expect(clientQuery.mock.calls[3][0]).toContain("SET state='rejected'");
  });

  it('does not allow snapshot sections to change during pagination', async () => {
    const snapshotId = '123e4567-e89b-42d3-a456-426614174097';
    clientQuery
      .mockResolvedValueOnce({ rows: [] }) // isolation
      .mockResolvedValueOnce({ rows: [] }) // shared authorization lock
      .mockResolvedValueOnce({ rows: [] }) // user lock
      .mockResolvedValueOnce({ rows: [] }) // expired session cleanup
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        sections: ['profile'], cursor: '8', created_at: new Date(0),
      }] }); // saved snapshot
    await expect(service.snapshot('user-1', { snapshotId, sections: ['posts'] }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps a fresh processing receipt in processing state', async () => {
    const operation = { operationId, type: 'post.create', payload: { body: 'same body' } };
    const fingerprint = require('node:crypto').createHash('sha256')
      .update('{"payload":{"body":"same body"},"type":"post.create"}').digest('hex');
    clientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        operation_type: operation.type, state: 'processing', error_code: null,
        request_hash: fingerprint, created_at: new Date(),
      }] });
    await expect(service.push('user-1', { operations: [operation] })).resolves.toMatchObject({
      accepted: 0, rejected: 0, results: [{ state: 'processing' }],
    });
  });

  it('preserves the original change-feed cursor and snapshot timestamp across pagination', async () => {
    const snapshotId='123e4567-e89b-42d3-a456-426614174076';
    const createdAt=new Date('2026-11-29T06:00:00.000Z');
    clientQuery
      .mockResolvedValueOnce({rows:[]}) // isolation
      .mockResolvedValueOnce({rows:[]}) // shared authorization lock
      .mockResolvedValueOnce({rows:[]}) // user lock
      .mockResolvedValueOnce({rows:[]}) // expired session cleanup
      .mockResolvedValueOnce({rows:[{cursor:'10'}]}) // initial watermark
      .mockResolvedValueOnce({rows:[{id:snapshotId,created_at:createdAt}]}) // create session
      .mockResolvedValueOnce({rows:[]}); // session cap
    const first=await service.snapshot('user-1',{sections:[]});
    expect(first.cursor).toBe('10');
    expect(first.snapshotAt).toEqual(createdAt);

    clientQuery.mockReset();
    clientQuery
      .mockResolvedValueOnce({rows:[]}) // isolation
      .mockResolvedValueOnce({rows:[]}) // shared authorization lock
      .mockResolvedValueOnce({rows:[]}) // user lock
      .mockResolvedValueOnce({rows:[]}) // expired session cleanup
      .mockResolvedValueOnce({rowCount:1,rows:[{sections:[],cursor:'10',created_at:createdAt}]}) // saved session
      .mockResolvedValueOnce({rows:[]}) // consume prior session
      .mockResolvedValueOnce({rows:[{cursor:'25'}]}) // newer changes exist
      .mockResolvedValueOnce({rows:[{id:snapshotId,created_at:createdAt}]}) // recreate same session
      .mockResolvedValueOnce({rows:[]}) // session cap
      .mockResolvedValueOnce({rows:[{created_at:createdAt}]}); // stable timestamp read

    const next=await service.snapshot('user-1',{snapshotId,sections:[]});
    expect(next.cursor).toBe('10');
    expect(next.snapshotAt).toEqual(createdAt);
    expect(clientQuery.mock.calls[7][0]).toContain('expires_at,created_at');
    expect(clientQuery.mock.calls[7][1]).toEqual([
      snapshotId,'user-1',[],JSON.stringify({}),'10',createdAt,
    ]);
  });


  it('rejects post creation when attached media is not ready or not owned', async () => {
    const mediaAssetId='123e4567-e89b-42d3-a456-426614174081';
    const payload={body:'post with media',mediaAssetId};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{body:'post with media',mediaAssetId},type:'post.create'})).digest('hex');
    clientQuery
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-media-not-ready'}]})
      .mockResolvedValueOnce({rowCount:0,rows:[]});
    query
      .mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'post.create',state:'rejected',
        error_code:'MEDIA_NOT_READY_OR_NOT_OWNED',request_hash:requestHash,
      }]});

    await expect(service.push('user-1',{operations:[{operationId,type:'post.create',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,
        results:[{operationId,state:'rejected',errorCode:'MEDIA_NOT_READY_OR_NOT_OWNED',replayed:true}],
      });
    expect(clientQuery.mock.calls[2][0]).toContain("status='ready'");
    expect(clientQuery.mock.calls[2][0]).toContain('owner_id=$2');
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO posts'))).toBe(false);
  });

  it.each([
    ['missing membership',{rowCount:0,rows:[]}],
    ['guest membership',{rowCount:1,rows:[{role:'guest'}]}],
  ])('rejects space post creation for %s', async (_label, membership) => {
    const spaceId='123e4567-e89b-42d3-a456-426614174082';
    const payload={body:'space post',audience:'space',spaceId};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{audience:'space',body:'space post',spaceId},type:'post.create'})).digest('hex');
    clientQuery
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-space-post-denied'}]})
      .mockResolvedValueOnce(membership);
    const code=membership.rowCount ? 'INTERACTION_NOT_ALLOWED' : 'SPACE_ACCESS_DENIED';
    query
      .mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'post.create',state:'rejected',error_code:code,request_hash:requestHash,
      }]});

    await expect(service.push('user-1',{operations:[{operationId,type:'post.create',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,results:[{operationId,state:'rejected',errorCode:code,replayed:true}],
      });
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[2][0]).toContain("s.status='active'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO posts'))).toBe(false);
  });

  it.each([
    ['missing active membership',{rowCount:0,rows:[]}],
    ['guest role',{rowCount:1,rows:[{role:'guest'}]}],
  ])('blocks space-post interaction for %s', async (_label, role) => {
    const postId='123e4567-e89b-42d3-a456-426614174083';
    const payload={postId,body:'comment denied'};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{body:'comment denied',postId},type:'comment.create'})).digest('hex');
    clientQuery
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'receipt-space-interaction-denied'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        id:postId,author_id:'author-1',space_id:'123e4567-e89b-42d3-a456-426614174084',
        audience:'space',status:'published',comment_id:null,
      }]})
      .mockResolvedValueOnce({rowCount:1,rows:[{'?column?':1}]})
      .mockResolvedValueOnce(role);
    const code=role.rowCount ? 'INTERACTION_NOT_ALLOWED' : 'INTERACTION_NOT_ALLOWED';
    query
      .mockResolvedValueOnce({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{
        operation_type:'comment.create',state:'rejected',error_code:code,request_hash:requestHash,
      }]});

    await expect(service.push('user-1',{operations:[{operationId,type:'comment.create',payload}]}))
      .resolves.toMatchObject({
        accepted:0,rejected:1,results:[{operationId,state:'rejected',errorCode:code,replayed:true}],
      });
    expect(clientQuery.mock.calls[4][0]).toContain("state='active'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO post_comments'))).toBe(false);
  });


  it.each([
    ['missing receipt',undefined,'rejected','IDEMPOTENCY_KEY_REUSED'],
    ['mismatched receipt',{operation_type:'comment.create',state:'rejected',error_code:'OLD_ERROR',request_hash:'different'},'rejected','IDEMPOTENCY_KEY_REUSED'],
    ['persisted success',{operation_type:'post.create',state:'succeeded',result:{id:'persisted-post'},request_hash:null},'succeeded',undefined],
    ['persisted processing',{operation_type:'post.create',state:'processing',request_hash:null},'processing',undefined],
  ])('reconciles a failed transaction against a %s receipt', async (_label,row,state,errorCode) => {
    const payload={body:'transaction failed'};
    const requestHash=require('node:crypto').createHash('sha256')
      .update(JSON.stringify({payload:{body:'transaction failed'},type:'post.create'})).digest('hex');
    transaction.mockRejectedValueOnce(new Error('TRANSACTION_ABORTED'));
    query
      .mockResolvedValueOnce({rowCount:1,rows:[]}) // persist fallback rejection receipt
      .mockResolvedValueOnce({rowCount:row?1:0,rows:row?[{
        ...row,
        operation_type:row.operation_type ?? 'post.create',
        request_hash:row.request_hash ?? requestHash,
      }]:[]});
    const expected = state==='succeeded'
      ? {accepted:1,rejected:0,results:[{operationId,state:'succeeded',result:{id:'persisted-post'},replayed:true}]}
      : state==='processing'
        ? {accepted:0,rejected:0,results:[{operationId,state:'processing'}]}
        : {accepted:0,rejected:1,results:[{operationId,state:'rejected',errorCode}]};
    await expect(service.push('user-1',{operations:[{operationId,type:'post.create',payload}]}))
      .resolves.toMatchObject(expected);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT(user_id,operation_id) DO NOTHING');
    expect(query.mock.calls[1][0]).toContain('SELECT operation_type,state,result,error_code,request_hash');
  });

});
