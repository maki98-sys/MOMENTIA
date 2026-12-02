import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { ModerationService } from '../src/moderation/moderation.service';
import { ProfileService } from '../src/profile/profile.service';
import { SocialService } from '../src/social/social.service';

describe('Social cross-feature regression (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for social cross-feature E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const social = new SocialService(db);
  const profiles = new ProfileService(db);
  const moderation = new ModerationService(db);
  const previousModerators = process.env.MOMENTIA_MODERATOR_USER_IDS;

  let authorId: string;
  let followerId: string;
  let reporterId: string;
  let moderatorId: string;
  let postId: string;

  beforeEach(async () => {
    authorId = randomUUID();
    followerId = randomUUID();
    reporterId = randomUUID();
    moderatorId = randomUUID();
    postId = randomUUID();
    process.env.MOMENTIA_MODERATOR_USER_IDS = moderatorId;

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active'),($7,$8,'active')`,
      [
        authorId, `cross-author-${authorId}@momentia.test`,
        followerId, `cross-follower-${followerId}@momentia.test`,
        reporterId, `cross-reporter-${reporterId}@momentia.test`,
        moderatorId, `cross-moderator-${moderatorId}@momentia.test`,
      ],
    );
    await pool.query(
      `INSERT INTO user_profiles(user_id,display_name,visibility)
       VALUES($1,'Cross-feature author','followers'),
             ($2,'Cross-feature follower','public'),
             ($3,'Cross-feature reporter','public'),
             ($4,'Cross-feature moderator','public')`,
      [authorId, followerId, reporterId, moderatorId],
    );
  });

  afterEach(async () => {
    const ids = [authorId, followerId, reporterId, moderatorId];
    await pool.query(
      `DELETE FROM moderation_audit_events
       WHERE moderator_id=ANY($1::uuid[])
          OR report_id IN (SELECT id FROM user_reports WHERE reporter_id=ANY($1::uuid[]))`,
      [ids],
    );
    await pool.query('DELETE FROM user_audit_events WHERE actor_id=ANY($1::uuid[])', [ids]);
    await pool.query(
      `DELETE FROM content_reactions
       WHERE target_id IN (SELECT id FROM posts WHERE author_id=ANY($1::uuid[]))
          OR target_id IN (SELECT c.id FROM post_comments c JOIN posts p ON p.id=c.post_id WHERE p.author_id=ANY($1::uuid[]))`,
      [ids],
    );
    await pool.query('DELETE FROM post_comments WHERE post_id=$1', [postId]);
    await pool.query('DELETE FROM user_reports WHERE reporter_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM posts WHERE id=$1', [postId]);
    await pool.query('DELETE FROM user_relationships WHERE requester_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_profiles WHERE user_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  });

  afterAll(async () => {
    if (previousModerators === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    else process.env.MOMENTIA_MODERATOR_USER_IDS = previousModerators;
    await pool.end();
  });

  it('keeps follow, block, profile privacy and account moderation consistent across one lifecycle', async () => {
    await expect(social.follow(followerId, authorId)).resolves.toMatchObject({ state: 'pending' });
    const firstRequest = await pool.query(
      `SELECT id FROM user_relationships WHERE requester_id=$1 AND target_id=$2 AND state='pending'`,
      [followerId, authorId],
    );
    expect(firstRequest.rowCount).toBe(1);
    await expect(social.respondToFollowRequest(authorId, followerId, 'accepted'))
      .resolves.toMatchObject({ state: 'accepted' });

    const post = await social.create(authorId, {
      body: 'Cross-feature followers-only regression memory',
      audience: 'followers',
    });
    postId = String(post.id);
    expect(await social.feed(followerId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
    expect(await social.feed(reporterId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
    await expect(profiles.getPublicProfile(reporterId, authorId))
      .rejects.toThrow('Profile not found.');

    await social.block(followerId, authorId);
    await expect(social.getPost(followerId, postId)).rejects.toThrow('Post not found.');
    expect(await social.feed(followerId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
    await social.unblock(followerId, authorId);
    await expect(social.getPost(followerId, postId)).rejects.toThrow('Post not found.');

    await expect(social.follow(followerId, authorId)).resolves.toMatchObject({ state: 'pending' });
    await expect(social.respondToFollowRequest(authorId, followerId, 'accepted'))
      .resolves.toMatchObject({ state: 'accepted' });
    await expect(social.getPost(followerId, postId))
      .resolves.toMatchObject({ id: postId, status: 'published' });

    const report = await moderation.submit(reporterId, {
      targetType: 'user',
      targetId: authorId,
      reason: 'impersonation',
    });
    await moderation.review(moderatorId, String(report.id), {
      decision: 'resolve',
      action: 'suspend_user',
      note: 'Cross-feature regression suspension',
    });
    await expect(social.getPost(followerId, postId)).rejects.toThrow('Post not found.');
    await expect(profiles.getPublicProfile(followerId, authorId))
      .rejects.toThrow('Profile not found.');
    expect(await social.feed(followerId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );

    const reinstatement = await moderation.submit(reporterId, {
      targetType: 'user',
      targetId: authorId,
      reason: 'other',
      details: 'Cross-feature regression reinstatement',
    });
    await moderation.review(moderatorId, String(reinstatement.id), {
      decision: 'resolve',
      action: 'unsuspend_user',
      note: 'Cross-feature regression reinstatement',
    });
    await expect(social.getPost(followerId, postId))
      .resolves.toMatchObject({ id: postId, status: 'published' });
    await expect(profiles.getPublicProfile(followerId, authorId))
      .resolves.toMatchObject({ id: authorId, displayName: 'Cross-feature author' });
    expect(await social.feed(followerId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
  });
});
