import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { ModerationService } from '../src/moderation/moderation.service';
import { SocialService } from '../src/social/social.service';
import { ProfileService } from '../src/profile/profile.service';

describe('Social visibility after moderation (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for social moderation E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const social = new SocialService(db);
  const profiles = new ProfileService(db);
  const moderation = new ModerationService(db);
  const previousModerators = process.env.MOMENTIA_MODERATOR_USER_IDS;

  let authorId: string;
  let reporterId: string;
  let moderatorId: string;
  let postId: string;

  beforeEach(async () => {
    authorId = randomUUID();
    reporterId = randomUUID();
    moderatorId = randomUUID();
    postId = randomUUID();
    process.env.MOMENTIA_MODERATOR_USER_IDS = moderatorId;

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [
        authorId, `social-mod-author-${authorId}@momentia.test`,
        reporterId, `social-mod-reporter-${reporterId}@momentia.test`,
        moderatorId, `social-mod-moderator-${moderatorId}@momentia.test`,
      ],
    );
    await pool.query(
      `INSERT INTO user_profiles(user_id,display_name,visibility)
       VALUES($1,'Moderated author','public'),($2,'Moderation reporter','public'),($3,'Moderation moderator','public')`,
      [authorId, reporterId, moderatorId],
    );
    const post = await social.create(authorId, {
      body: 'A public post used for moderation visibility regression',
      audience: 'public',
    });
    postId = String(post.id);
  });

  afterEach(async () => {
    const ids = [authorId, reporterId, moderatorId];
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
    await pool.query('DELETE FROM user_profiles WHERE user_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  });

  afterAll(async () => {
    if (previousModerators === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    else process.env.MOMENTIA_MODERATOR_USER_IDS = previousModerators;
    await pool.end();
  });

  it('removes hidden posts from feed and blocks post/comment reads until moderation restores them', async () => {
    const report = await moderation.submit(reporterId, {
      targetType: 'post', targetId: postId, reason: 'spam',
    });
    await moderation.review(moderatorId, String(report.id), {
      decision: 'resolve', action: 'hide', note: 'Hide post for policy review',
    });

    expect(await social.feed(reporterId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
    await expect(social.getPost(reporterId, postId)).rejects.toThrow('Post not found.');
    await expect(social.comments(reporterId, postId)).rejects.toThrow('Post not found.');

    const appeal = await moderation.submit(reporterId, {
      targetType: 'post', targetId: postId, reason: 'other', details: 'Appeal after review',
    });
    await moderation.review(moderatorId, String(appeal.id), {
      decision: 'resolve', action: 'restore', note: 'Restore after review',
    });
    await expect(social.getPost(reporterId, postId)).resolves.toMatchObject({ id: postId, status: 'published' });
    expect(await social.feed(reporterId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
  });


  it('removes a suspended account from profiles and social content, then restores visibility on unsuspension', async () => {
    await expect(social.getPost(reporterId, postId))
      .resolves.toMatchObject({ id: postId, status: 'published' });
    await expect(profiles.getPublicProfile(reporterId, authorId))
      .resolves.toMatchObject({ id: authorId, displayName: 'Moderated author' });

    const report = await moderation.submit(reporterId, {
      targetType: 'user', targetId: authorId, reason: 'impersonation',
    });
    await moderation.review(moderatorId, String(report.id), {
      decision: 'resolve', action: 'suspend_user', note: 'Suspend account for policy review',
    });

    expect(await social.feed(reporterId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
    await expect(social.getPost(reporterId, postId)).rejects.toThrow('Post not found.');
    await expect(profiles.getPublicProfile(reporterId, authorId)).rejects.toThrow('Profile not found.');

    const appeal = await moderation.submit(reporterId, {
      targetType: 'user', targetId: authorId, reason: 'other', details: 'Account reinstatement review',
    });
    await moderation.review(moderatorId, String(appeal.id), {
      decision: 'resolve', action: 'unsuspend_user', note: 'Restore account after review',
    });

    await expect(social.getPost(reporterId, postId))
      .resolves.toMatchObject({ id: postId, status: 'published' });
    await expect(profiles.getPublicProfile(reporterId, authorId))
      .resolves.toMatchObject({ id: authorId, displayName: 'Moderated author' });
    expect(await social.feed(reporterId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId })]),
    );
  });

  it('hides moderated comments from readers and prevents reactions to them', async () => {
    const comment = await social.addComment(reporterId, postId, 'A comment awaiting moderation');
    const report = await moderation.submit(authorId, {
      targetType: 'comment', targetId: String(comment.id), reason: 'harassment',
    });
    await moderation.review(moderatorId, String(report.id), {
      decision: 'resolve', action: 'hide', note: 'Hide abusive comment',
    });

    expect(await social.comments(authorId, postId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: comment.id })]),
    );
    await expect(social.reactToComment(authorId, String(comment.id), 'like'))
      .rejects.toThrow('Comment not found.');
    expect(await social.feed(authorId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: postId, comment_count: 0 })]),
    );
  });
});
