import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { SyncService } from '../src/sync/sync.service';

describe('Offline event and circle space operations (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for offline space E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const sync = new SyncService(db);
  let ownerId: string;
  let memberId: string;
  let outsiderId: string;
  const createdSpaceIds: string[] = [];

  beforeEach(async () => {
    ownerId = randomUUID();
    memberId = randomUUID();
    outsiderId = randomUUID();
    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [
        ownerId, `offline-space-owner-${ownerId}@momentia.test`,
        memberId, `offline-space-member-${memberId}@momentia.test`,
        outsiderId, `offline-space-outsider-${outsiderId}@momentia.test`,
      ],
    );
    createdSpaceIds.length = 0;
  });

  afterEach(async () => {
    if (createdSpaceIds.length) {
      await pool.query('DELETE FROM spaces WHERE id=ANY($1::uuid[])', [createdSpaceIds]);
    }
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId,memberId,outsiderId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates EVENT and CIRCLE spaces offline with owner membership and replay safety', async () => {
    const startsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const eventOperationId = randomUUID();
    const event = await sync.push(ownerId, { operations: [{
      operationId: eventOperationId,
      type: 'space.create',
      payload: { type: 'EVENT', name: 'Offline event', visibility: 'private', timezone: 'America/Guayaquil', startsAt, endsAt },
    }] });
    expect(event).toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId: eventOperationId, state: 'succeeded', result: { entityType: 'space', type: 'EVENT', name: 'Offline event', memberCount: 1 } }],
    });
    const eventId = String((event.results[0] as any).result.id);
    createdSpaceIds.push(eventId);

    const replay = await sync.push(ownerId, { operations: [{
      operationId: eventOperationId,
      type: 'space.create',
      payload: { type: 'EVENT', name: 'Offline event', visibility: 'private', timezone: 'America/Guayaquil', startsAt, endsAt },
    }] });
    expect(replay.results[0]).toMatchObject({ state: 'succeeded', replayed: true });

    const circleOperationId = randomUUID();
    const circle = await sync.push(ownerId, { operations: [{
      operationId: circleOperationId,
      type: 'space.create',
      payload: { type: 'CIRCLE', name: 'Offline circle', visibility: 'public', description: 'Created without internet', joinPolicy: 'approval' },
    }] });
    expect(circle).toMatchObject({
      accepted: 1, rejected: 0,
      results: [{ operationId: circleOperationId, state: 'succeeded', result: { entityType: 'space', type: 'CIRCLE', name: 'Offline circle', memberCount: 1 } }],
    });
    const circleId = String((circle.results[0] as any).result.id);
    createdSpaceIds.push(circleId);

    const stored = await pool.query(
      `SELECT s.id,s.type,sm.user_id,sm.role,sm.state
       FROM spaces s JOIN space_memberships sm ON sm.space_id=s.id
       WHERE s.id=ANY($1::uuid[]) ORDER BY s.type`,
      [[eventId,circleId]],
    );
    expect(stored.rows).toEqual([
      { id: circleId, type: 'CIRCLE', user_id: ownerId, role: 'owner', state: 'active' },
      { id: eventId, type: 'EVENT', user_id: ownerId, role: 'owner', state: 'active' },
    ]);
    const details = await pool.query(
      `SELECT 'EVENT' AS type,timezone FROM event_details WHERE space_id=$1
       UNION ALL SELECT 'CIRCLE' AS type,join_policy AS timezone FROM circle_details WHERE space_id=$2`,
      [eventId,circleId],
    );
    expect(details.rows).toHaveLength(2);
  });

  it('sets, updates, replays, and removes only an active member event RSVP', async () => {
    const startsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const created = await sync.push(ownerId, { operations: [{
      operationId: randomUUID(),
      type: 'space.create',
      payload: { type: 'EVENT', name: 'RSVP event', visibility: 'private', startsAt, endsAt, timezone: 'UTC' },
    }] });
    expect(created.results[0]).toMatchObject({ state: 'succeeded' });
    const eventId = String((created.results[0] as any).result.id);
    createdSpaceIds.push(eventId);

    await pool.query(
      `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
       VALUES($1,$2,'member','active',now())`,
      [eventId,memberId],
    );

    const setOperationId = randomUUID();
    const setPayload = { spaceId: eventId, response: 'going', guestCount: 2, note: 'Llegamos temprano' };
    const set = await sync.push(memberId, { operations: [{ operationId: setOperationId, type: 'event.rsvp.set', payload: setPayload }] });
    expect(set.results[0]).toMatchObject({
      state: 'succeeded',
      result: { entityType: 'event_rsvp', space_id: eventId, user_id: memberId, response: 'going', guest_count: 2, note: 'Llegamos temprano' },
    });

    const replay = await sync.push(memberId, { operations: [{ operationId: setOperationId, type: 'event.rsvp.set', payload: setPayload }] });
    expect(replay.results[0]).toMatchObject({ state: 'succeeded', replayed: true });

    const outsider = await sync.push(outsiderId, { operations: [{
      operationId: randomUUID(), type: 'event.rsvp.set',
      payload: { spaceId: eventId, response: 'going', guestCount: 0 },
    }] });
    expect(outsider).toMatchObject({ accepted: 0, rejected: 1 });

    const update = await sync.push(memberId, { operations: [{
      operationId: randomUUID(), type: 'event.rsvp.set',
      payload: { spaceId: eventId, response: 'interested', guestCount: 0, note: null },
    }] });
    expect(update.results[0]).toMatchObject({ state: 'succeeded', result: { response: 'interested', guest_count: 0, note: null } });

    const removed = await sync.push(memberId, { operations: [{
      operationId: randomUUID(), type: 'event.rsvp.remove', payload: { spaceId: eventId },
    }] });
    expect(removed.results[0]).toMatchObject({ state: 'succeeded', result: { entityType: 'event_rsvp', spaceId: eventId, removed: true } });
    const stored = await pool.query('SELECT id FROM event_rsvps WHERE space_id=$1 AND user_id=$2',[eventId,memberId]);
    expect(stored.rows).toHaveLength(0);
  });
});
