import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { SocialService } from '../src/social/social.service';

describe('Social connection lists and pagination (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for social connection E2E tests.');
  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const social = new SocialService(new DatabaseService(pool));
  let ownerId: string;
  let followerId: string;
  let outsiderId: string;

  beforeEach(async () => {
    ownerId = randomUUID();
    followerId = randomUUID();
    outsiderId = randomUUID();
    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [ownerId, `connections-owner-${ownerId}@momentia.test`,
       followerId, `connections-follower-${followerId}@momentia.test`,
       outsiderId, `connections-outsider-${outsiderId}@momentia.test`],
    );
    await pool.query(
      `INSERT INTO user_profiles(user_id,display_name,visibility)
       VALUES($1,'Connections owner','public'),($2,'Connections follower','public'),($3,'Connections outsider','public')`,
      [ownerId, followerId, outsiderId],
    );
    await pool.query(
      `INSERT INTO user_relationships(requester_id,target_id,state,created_at)
       VALUES
         ($1,$2,'accepted',now()-interval '3 days'),
         ($1,$3,'accepted',now()-interval '2 days'),
         ($2,$1,'accepted',now()-interval '1 day'),
         ($3,$1,'pending',now())`,
      [ownerId, followerId, outsiderId],
    );
  });

  afterEach(async () => {
    const ids = [ownerId, followerId, outsiderId];
    await pool.query('DELETE FROM user_relationships WHERE requester_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_profiles WHERE user_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  });

  afterAll(async () => { await pool.end(); });

  it('paginates following deterministically and returns only the viewer\'s followers and pending requests', async () => {
    const first = await social.listConnections(ownerId, 'following', undefined, 1);
    expect(first.users).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await social.listConnections(ownerId, 'following', first.nextCursor!, 1);
    expect(second.users).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
    expect(second.users[0].userId).not.toBe(first.users[0].userId);
    expect(new Set([...first.users, ...second.users].map(user => user.userId))).toEqual(new Set([followerId, outsiderId]));

    await expect(social.listConnections(ownerId, 'followers')).resolves.toMatchObject({
      users: [expect.objectContaining({ userId: followerId })],
      hasMore: false,
      nextCursor: null,
    });
    await expect(social.listConnections(ownerId, 'requests')).resolves.toMatchObject({
      users: [expect.objectContaining({ userId: outsiderId })],
      hasMore: false,
      nextCursor: null,
    });
  });

  it('filters blocked connections and rejects malformed cursors and invalid limits', async () => {
    await pool.query('INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)', [ownerId, outsiderId]);

    const following = await social.listConnections(ownerId, 'following');
    expect(following.users.map(user => user.userId)).toEqual([followerId]);

    const requests = await social.listConnections(ownerId, 'requests');
    expect(requests.users).toHaveLength(0);

    await expect(social.listConnections(ownerId, 'following', 'not-a-cursor'))
      .rejects.toThrow('cursor is invalid.');
    await expect(social.listConnections(ownerId, 'following', undefined, 0))
      .rejects.toThrow('limit must be an integer between 1 and 50.');
    await expect(social.listConnections(ownerId, 'following', undefined, 51))
      .rejects.toThrow('limit must be an integer between 1 and 50.');
  });
});
