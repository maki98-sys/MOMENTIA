import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { CoupleInvitationsService } from '../src/spaces/couple-invitations.service';

describe('Couple invitation consent flow (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for couple invitation E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const db = new DatabaseService(pool);
  const invitations = new CoupleInvitationsService(db);
  let inviterId: string;
  let inviteeId: string;

  beforeEach(async () => {
    inviterId = randomUUID();
    inviteeId = randomUUID();
    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active')`,
      [inviterId, `couple-inviter-${inviterId}@momentia.test`,
        inviteeId, `couple-invitee-${inviteeId}@momentia.test`],
    );
  });

  afterEach(async () => {
    await pool.query(
      'DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])',
      [[inviterId, inviteeId]],
    );
    // Acceptance creates a real COUPLE space owned by the inviter.
    // Remove it before deleting users to satisfy spaces.owner_id's FK.
    await pool.query(
      "DELETE FROM spaces WHERE type='COUPLE' AND owner_id=$1",
      [inviterId],
    );
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[inviterId, inviteeId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates no couple space until the invitee explicitly accepts, then creates both memberships atomically', async () => {
    const invite = await invitations.create(inviterId, {
      inviteeUserId: inviteeId,
      name: 'Our private journal',
    });

    const before = await pool.query(
      "SELECT id FROM spaces WHERE type='COUPLE' AND owner_id=$1",
      [inviterId],
    );
    expect(before.rows).toHaveLength(0);

    const inbox = await invitations.listInbox(inviteeId);
    expect(inbox).toHaveLength(1);
    expect(inbox[0].id).toBe(invite.id);
    expect(inbox[0].inviter_id).toBe(inviterId);

    await expect(invitations.respond(randomUUID(), String(invite.id), 'accept'))
      .rejects.toThrow('Invitation not found.');

    const accepted = await invitations.respond(inviteeId, String(invite.id), 'accept');
    if (!('id' in accepted)) throw new Error('Expected accepted invitation to return the created couple space.');
    expect(accepted).toMatchObject({
      id: expect.any(String),
      type: 'COUPLE',
      name: 'Our private journal',
      visibility: 'private',
      owner_id: inviterId,
      memberCount: 2,
    });

    const memberships = await pool.query(
      `SELECT user_id,role,state FROM space_memberships
       WHERE space_id=$1 ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END`,
      [accepted.id],
    );
    expect(memberships.rows).toEqual([
      { user_id: inviterId, role: 'owner', state: 'active' },
      { user_id: inviteeId, role: 'member', state: 'active' },
    ]);

    const details = await pool.query('SELECT space_id FROM couple_details WHERE space_id=$1', [accepted.id]);
    expect(details.rows).toHaveLength(1);

    const storedInvite = await pool.query(
      'SELECT status,responded_at FROM couple_invitations WHERE id=$1',
      [invite.id],
    );
    expect(storedInvite.rows[0].status).toBe('accepted');
    expect(storedInvite.rows[0].responded_at).not.toBeNull();

    await expect(invitations.respond(inviteeId, String(invite.id), 'accept'))
      .rejects.toThrow('Invitation has already been answered.');
  });

  it('does not create a couple space when the invitee rejects the invitation', async () => {
    const invite = await invitations.create(inviterId, {
      inviteeUserId: inviteeId,
      name: 'Private memories',
    });

    const rejected = await invitations.respond(inviteeId, String(invite.id), 'reject');
    expect(rejected).toEqual({ invitationId: invite.id, status: 'rejected' });

    const spaces = await pool.query(
      "SELECT id FROM spaces WHERE type='COUPLE' AND owner_id=$1",
      [inviterId],
    );
    expect(spaces.rows).toHaveLength(0);

    const inbox = await invitations.listInbox(inviteeId);
    expect(inbox).toHaveLength(0);
  });

  it('prevents a blocked partner from accepting and leaves the invitation pending', async () => {
    const invite = await invitations.create(inviterId, {
      inviteeUserId: inviteeId,
      name: 'Shared journal',
    });
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [inviteeId, inviterId],
    );

    await expect(invitations.respond(inviteeId, String(invite.id), 'accept'))
      .rejects.toThrow('Invitation not found.');

    const storedInvite = await pool.query(
      'SELECT status FROM couple_invitations WHERE id=$1',
      [invite.id],
    );
    expect(storedInvite.rows[0].status).toBe('pending');

    const spaces = await pool.query(
      "SELECT id FROM spaces WHERE type='COUPLE' AND owner_id=$1",
      [inviterId],
    );
    expect(spaces.rows).toHaveLength(0);
  });
});
