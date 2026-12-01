import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { CircleJoinRequestsService } from '../src/spaces/circle-join-requests.service';

describe('Circle join-request lifecycle (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for circle join-request E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const requests = new CircleJoinRequestsService(db);
  let ownerId: string;
  let moderatorId: string;
  let requesterId: string;
  let outsiderId: string;
  let spaceId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      ownerId = randomUUID();
      moderatorId = randomUUID();
      requesterId = randomUUID();
      outsiderId = randomUUID();
      spaceId = randomUUID();
      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active'),($7,$8,'active')`,
        [
          ownerId, `circle-owner-${ownerId}@momentia.test`,
          moderatorId, `circle-moderator-${moderatorId}@momentia.test`,
          requesterId, `circle-requester-${requesterId}@momentia.test`,
          outsiderId, `circle-outsider-${outsiderId}@momentia.test`,
        ],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'CIRCLE',$2,'Join request E2E','public','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO circle_details(space_id,description,join_policy) VALUES($1,'Approval circle','approval')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'moderator','active',now())`,
        [spaceId, ownerId, moderatorId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  afterEach(async () => {
    await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
    await pool.query(
      'DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])',
      [[ownerId, moderatorId, requesterId, outsiderId]],
    );
    await pool.query(
      'DELETE FROM users WHERE id=ANY($1::uuid[])',
      [[ownerId, moderatorId, requesterId, outsiderId]],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates a pending request, limits queue visibility to moderators, and approves membership atomically', async () => {
    const created = await requests.create(requesterId, spaceId);
    expect(created).toMatchObject({ space_id: spaceId, requester_id: requesterId, status: 'pending' });

    await expect(requests.create(requesterId, spaceId))
      .rejects.toThrow('A join request is already pending.');
    await expect(requests.list(outsiderId, spaceId)).rejects.toThrow('Circle not found.');

    const queue = await requests.list(moderatorId, spaceId);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ id: created.id, requester_id: requesterId, status: 'pending' });

    const approved = await requests.respond(moderatorId, spaceId, String(created.id), 'approve');
    expect(approved).toMatchObject({ id: created.id, status: 'approved', reviewed_by: moderatorId });

    const membership = await pool.query(
      'SELECT role,state FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, requesterId],
    );
    expect(membership.rows).toEqual([{ role: 'member', state: 'active' }]);

    const audit = await pool.query(
      "SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2",
      [spaceId, created.id],
    );
    expect(audit.rows).toEqual([{ action: 'circle.join_request_approved' }]);
    await expect(requests.respond(moderatorId, spaceId, String(created.id), 'approve'))
      .rejects.toThrow('Pending join request not found.');
  });

  it('rejects requests without creating membership and allows only the requester to cancel their own pending request', async () => {
    const rejectedRequest = await requests.create(requesterId, spaceId);
    const rejected = await requests.respond(ownerId, spaceId, String(rejectedRequest.id), 'reject');
    expect(rejected).toMatchObject({ id: rejectedRequest.id, status: 'rejected' });

    const noMembership = await pool.query(
      'SELECT id FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, requesterId],
    );
    expect(noMembership.rows).toHaveLength(0);

    const cancellable = await requests.create(outsiderId, spaceId);
    await expect(requests.cancel(requesterId, spaceId, String(cancellable.id)))
      .rejects.toThrow('Pending join request not found.');
    const cancelled = await requests.cancel(outsiderId, spaceId, String(cancellable.id));
    expect(cancelled).toMatchObject({ id: cancellable.id, status: 'cancelled' });
  });

  it('prevents approval while a block exists and prevents banned accounts from requesting access', async () => {
    const blockedRequest = await requests.create(requesterId, spaceId);
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [requesterId, ownerId],
    );
    await expect(requests.respond(ownerId, spaceId, String(blockedRequest.id), 'approve'))
      .rejects.toThrow('A block relationship prevents this membership.');

    const unchanged = await pool.query(
      'SELECT status FROM space_join_requests WHERE id=$1',
      [blockedRequest.id],
    );
    expect(unchanged.rows).toEqual([{ status: 'pending' }]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2', [requesterId, ownerId]);

    await pool.query(
      "INSERT INTO space_memberships(space_id,user_id,role,state) VALUES($1,$2,'member','banned')",
      [spaceId, outsiderId],
    );
    await expect(requests.create(outsiderId, spaceId)).rejects.toThrow('Circle not found.');
  });
});
