import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { EventInvitationsService } from '../src/spaces/event-invitations.service';

describe('Event invite links (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for event invite-link E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const db = new DatabaseService(pool);
  const invitations = new EventInvitationsService(db);
  let ownerId: string;
  let memberOneId: string;
  let memberTwoId: string;
  let spaceId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      ownerId = randomUUID();
      memberOneId = randomUUID();
      memberTwoId = randomUUID();
      spaceId = randomUUID();
      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
        [
          ownerId, `invite-link-owner-${ownerId}@momentia.test`,
          memberOneId, `invite-link-one-${memberOneId}@momentia.test`,
          memberTwoId, `invite-link-two-${memberTwoId}@momentia.test`,
        ],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'Invite link E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query("INSERT INTO event_details(space_id,timezone) VALUES($1,'UTC')", [spaceId]);
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now())`,
        [spaceId, ownerId],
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
      'DELETE FROM users WHERE id=ANY($1::uuid[])',
      [[ownerId, memberOneId, memberTwoId]],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('stores only a token digest and redeems a link once at its configured use limit', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { maxUses: 1, role: 'member' });
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const stored = await pool.query(
      'SELECT token_hash,uses,max_uses FROM space_invitations WHERE id=$1',
      [link.id],
    );
    expect(stored.rows[0].token_hash).not.toBe(link.token);
    expect(stored.rows[0].uses).toBe(0);
    expect(stored.rows[0].max_uses).toBe(1);

    await expect(invitations.redeemLink(memberOneId, { token: link.token }))
      .resolves.toMatchObject({ spaceId, role: 'member', uses: 1, maxUses: 1 });
    await expect(invitations.redeemLink(memberTwoId, { token: link.token }))
      .rejects.toThrow('Invite link is invalid or no longer available.');

    const membership = await pool.query(
      "SELECT state,role FROM space_memberships WHERE space_id=$1 AND user_id=$2",
      [spaceId, memberOneId],
    );
    expect(membership.rows[0]).toEqual({ state: 'active', role: 'member' });
    const usage = await pool.query('SELECT uses FROM space_invitations WHERE id=$1', [link.id]);
    expect(usage.rows[0].uses).toBe(1);
  });

  it('serializes concurrent redemptions so a one-use link cannot be over-consumed', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { maxUses: 1 });
    const results = await Promise.allSettled([
      invitations.redeemLink(memberOneId, { token: link.token }),
      invitations.redeemLink(memberTwoId, { token: link.token }),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const usage = await pool.query('SELECT uses,max_uses FROM space_invitations WHERE id=$1', [link.id]);
    expect(usage.rows[0]).toEqual({ uses: 1, max_uses: 1 });
    const memberships = await pool.query(
      "SELECT count(*)::int AS total FROM space_memberships WHERE space_id=$1 AND state='active' AND role='member'",
      [spaceId],
    );
    expect(memberships.rows[0].total).toBe(1);
  });

  it('does not redeem an expired link', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { maxUses: 2 });
    await pool.query(
      "UPDATE space_invitations SET created_at=now()-interval '2 days', expires_at=now()-interval '1 second' WHERE id=$1",
      [link.id],
    );

    await expect(invitations.redeemLink(memberOneId, { token: link.token }))
      .rejects.toThrow('Invite link is invalid or no longer available.');
    const usage = await pool.query('SELECT uses FROM space_invitations WHERE id=$1', [link.id]);
    expect(usage.rows[0].uses).toBe(0);
  });

  it('revokes a link, removes it from the active listing, and blocks redemption', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { maxUses: 2 });
    await expect(invitations.listLinks(ownerId, spaceId)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: link.id })]),
    );

    await invitations.revokeLink(ownerId, spaceId, link.id);

    await expect(invitations.listLinks(ownerId, spaceId)).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: link.id })]),
    );
    await expect(invitations.redeemLink(memberOneId, { token: link.token }))
      .rejects.toThrow('Invite link is invalid or no longer available.');
    const stored = await pool.query('SELECT revoked_at,uses FROM space_invitations WHERE id=$1', [link.id]);
    expect(stored.rows[0].revoked_at).not.toBeNull();
    expect(stored.rows[0].uses).toBe(0);
  });

  it('does not expose invite-link tokens in listing metadata', async () => {
    const link = await invitations.createLink(ownerId, spaceId, { maxUses: 3 });
    const listed = await invitations.listLinks(ownerId, spaceId);
    const row = listed.find(item => item.id === link.id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('token');
    expect(row).not.toHaveProperty('token_hash');
  });
});
