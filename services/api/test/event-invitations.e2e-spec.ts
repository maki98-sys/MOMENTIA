import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { EventInvitationsService } from '../src/spaces/event-invitations.service';
import { SyncService } from '../src/sync/sync.service';

describe('Direct event invitations (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for event invitation E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const invitations = new EventInvitationsService(db);
  const sync = new SyncService(db);
  let ownerId: string;
  let adminId: string;
  let inviteeId: string;
  let outsiderId: string;
  let spaceId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      ownerId = randomUUID();
      adminId = randomUUID();
      inviteeId = randomUUID();
      outsiderId = randomUUID();
      spaceId = randomUUID();
      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active'),($7,$8,'active')`,
        [
          ownerId, `event-owner-${ownerId}@momentia.test`,
          adminId, `event-admin-${adminId}@momentia.test`,
          inviteeId, `event-invitee-${inviteeId}@momentia.test`,
          outsiderId, `event-outsider-${outsiderId}@momentia.test`,
        ],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'Direct invitation E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO event_details(space_id,starts_at,ends_at,timezone) VALUES($1,now()+interval '1 day',now()+interval '2 days','UTC')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'admin','active',now())`,
        [spaceId, ownerId, adminId],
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
      [[ownerId, adminId, inviteeId, outsiderId]],
    );
    await pool.query(
      'DELETE FROM users WHERE id=ANY($1::uuid[])',
      [[ownerId, adminId, inviteeId, outsiderId]],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates an invitation, exposes it only to its invitee, and accepts membership atomically', async () => {
    const created = await invitations.create(adminId, spaceId, { inviteeUserId: inviteeId });
    expect(created).toMatchObject({ space_id: spaceId, invitee_id: inviteeId, status: 'pending' });
    await expect(invitations.create(adminId, spaceId, { inviteeUserId: inviteeId }))
      .rejects.toThrow('A pending invitation already exists.');

    const inbox = await invitations.listInbox(inviteeId);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ id: created.id, space_id: spaceId, inviter_id: adminId });
    expect(await invitations.listInbox(outsiderId)).toHaveLength(0);
    await expect(invitations.respond(outsiderId, String(created.id), 'accept'))
      .rejects.toThrow('Invitation not found.');

    const accepted = await invitations.respond(inviteeId, String(created.id), 'accept');
    expect(accepted).toEqual({ invitationId: created.id, spaceId, status: 'accepted' });

    const membership = await pool.query(
      'SELECT role,state FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, inviteeId],
    );
    expect(membership.rows).toEqual([{ role: 'member', state: 'active' }]);

    // Verify the mobile client's authorized snapshot now materializes the accepted event.
    const snapshot = await sync.snapshot(inviteeId, { sections: ['spaces'], limit: 50 });
    expect(snapshot.data.spaces).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: spaceId, type: 'EVENT', role: 'member', state: 'active' }),
    ]));

    const audit = await pool.query(
      'SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2 ORDER BY occurred_at',
      [spaceId, created.id],
    );
    expect(audit.rows).toEqual([
      { action: 'event.invitation_created' },
      { action: 'event.invitation_accepted' },
    ]);
    await expect(invitations.respond(inviteeId, String(created.id), 'accept'))
      .rejects.toThrow('Invitation has already been answered.');
  });

  it('rejects invitations without granting membership and lets an owner or admin cancel a pending invitation', async () => {
    const rejectedInvite = await invitations.create(ownerId, spaceId, { inviteeUserId: inviteeId });
    expect(await invitations.respond(inviteeId, String(rejectedInvite.id), 'reject'))
      .toEqual({ invitationId: rejectedInvite.id, status: 'rejected' });
    const absent = await pool.query(
      'SELECT id FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, inviteeId],
    );
    expect(absent.rows).toHaveLength(0);

    const cancelledInvite = await invitations.create(ownerId, spaceId, { inviteeUserId: outsiderId });
    await expect(invitations.cancel(adminId, spaceId, String(cancelledInvite.id)))
      .resolves.toMatchObject({ id: cancelledInvite.id, status: 'cancelled' });
    await expect(invitations.cancel(ownerId, spaceId, String(cancelledInvite.id)))
      .rejects.toThrow('Pending invitation not found.');
  });

  it('blocks invitations across user blocks and prevents banned accounts from accepting', async () => {
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [inviteeId, ownerId],
    );
    await expect(invitations.create(ownerId, spaceId, { inviteeUserId: inviteeId }))
      .rejects.toThrow('This invitation cannot be sent.');
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2', [inviteeId, ownerId]);

    const invite = await invitations.create(ownerId, spaceId, { inviteeUserId: inviteeId });
    await pool.query(
      "INSERT INTO space_memberships(space_id,user_id,role,state) VALUES($1,$2,'member','banned')",
      [spaceId, inviteeId],
    );
    await expect(invitations.respond(inviteeId, String(invite.id), 'accept'))
      .rejects.toThrow('Invitation not found.');
    const stored = await pool.query('SELECT status FROM event_invitations WHERE id=$1', [invite.id]);
    expect(stored.rows).toEqual([{ status: 'pending' }]);
  });
  it('creates a guest invite link, stores only its hash, and redeems it once into guest membership', async () => {
    const link = await invitations.createLink(ownerId, spaceId, {
      role: 'guest',
      maxUses: 1,
      expiresInHours: 24,
    });
    expect(link).toMatchObject({ space_id: spaceId, role: 'guest', max_uses: 1, uses: 0 });
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const stored = await pool.query(
      'SELECT token_hash,role,max_uses,uses FROM space_invitations WHERE id=$1',
      [link.id],
    );
    expect(stored.rows).toEqual([{
      token_hash: createHash('sha256').update(link.token).digest('hex'),
      role: 'guest',
      max_uses: 1,
      uses: 0,
    }]);
    expect(stored.rows[0].token_hash).not.toBe(link.token);

    await expect(invitations.redeemLink(inviteeId, { token: link.token }))
      .resolves.toEqual({ spaceId, role: 'guest', uses: 1, maxUses: 1 });

    const membership = await pool.query(
      'SELECT role,state FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, inviteeId],
    );
    expect(membership.rows).toEqual([{ role: 'guest', state: 'active' }]);

    await expect(invitations.redeemLink(outsiderId, { token: link.token }))
      .rejects.toThrow('Invite link is invalid or no longer available.');
    const usage = await pool.query('SELECT uses FROM space_invitations WHERE id=$1', [link.id]);
    expect(usage.rows).toEqual([{ uses: 1 }]);
  });

  it('does not redeem a revoked event invite link', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { role: 'member', maxUses: 5 });
    await expect(invitations.revokeLink(ownerId, spaceId, String(link.id)))
      .resolves.toMatchObject({ id: link.id });
    await expect(invitations.redeemLink(inviteeId, { token: link.token }))
      .rejects.toThrow('Invite link is invalid or no longer available.');
    const membership = await pool.query(
      'SELECT id FROM space_memberships WHERE space_id=$1 AND user_id=$2',
      [spaceId, inviteeId],
    );
    expect(membership.rows).toHaveLength(0);
  });
});
