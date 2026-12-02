import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { SocialService } from '../src/social/social.service';
import { ProfileService } from '../src/profile/profile.service';

describe('Social privacy and relationships (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for social E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const social = new SocialService(db);
  const profiles = new ProfileService(db);

  let authorId: string;
  let followerId: string;
  let outsiderId: string;

  beforeEach(async () => {
    authorId = randomUUID();
    followerId = randomUUID();
    outsiderId = randomUUID();

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [
        authorId, `social-author-${authorId}@momentia.test`,
        followerId, `social-follower-${followerId}@momentia.test`,
        outsiderId, `social-outsider-${outsiderId}@momentia.test`,
      ],
    );
    await pool.query(
      `INSERT INTO user_profiles(user_id,display_name,visibility)
       VALUES($1,'Social author','public'),($2,'Social follower','public'),($3,'Social outsider','public')`,
      [authorId, followerId, outsiderId],
    );
  });

  afterEach(async () => {
    const ids = [authorId, followerId, outsiderId];
    await pool.query(
      `DELETE FROM content_reactions
       WHERE target_id IN (SELECT id FROM posts WHERE author_id=ANY($1::uuid[]))
          OR target_id IN (SELECT c.id FROM post_comments c JOIN posts p ON p.id=c.post_id WHERE p.author_id=ANY($1::uuid[]))`,
      [ids],
    );
    await pool.query('DELETE FROM post_comments WHERE post_id IN (SELECT id FROM posts WHERE author_id=ANY($1::uuid[]))', [ids]);
    await pool.query('DELETE FROM posts WHERE author_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_relationships WHERE requester_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM user_profiles WHERE user_id=ANY($1::uuid[])', [ids]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('enforces public, followers-only and private profile visibility without leaking blocked profiles', async () => {
    await expect(profiles.getPublicProfile(outsiderId, authorId)).resolves.toMatchObject({ id: authorId, displayName: 'Social author' });
    await pool.query("UPDATE user_profiles SET visibility='followers' WHERE user_id=$1", [authorId]);
    await expect(profiles.getPublicProfile(outsiderId, authorId)).rejects.toThrow('Profile not found.');
    await expect(social.follow(followerId, authorId)).resolves.toMatchObject({ state: 'pending' });
    await expect(profiles.getPublicProfile(followerId, authorId)).rejects.toThrow('Profile not found.');
    await expect(social.respondToFollowRequest(authorId, followerId, 'accepted')).resolves.toMatchObject({ state: 'accepted' });
    await expect(profiles.getPublicProfile(followerId, authorId)).resolves.toMatchObject({ id: authorId, displayName: 'Social author' });
    await social.block(authorId, followerId);
    await expect(profiles.getPublicProfile(followerId, authorId)).rejects.toThrow('Profile not found.');
    await expect(profiles.getPublicProfile(authorId, authorId)).resolves.toMatchObject({ id: authorId });
    await pool.query("UPDATE user_profiles SET visibility='private' WHERE user_id=$1", [authorId]);
    await expect(profiles.getPublicProfile(outsiderId, authorId)).rejects.toThrow('Profile not found.');
    await expect(profiles.getPublicProfile(authorId, authorId)).resolves.toMatchObject({ id: authorId });
  });

  it('shares followers-only posts only after an accepted follow and authorizes comments and reactions', async () => {
    await expect(social.follow(followerId, authorId)).resolves.toMatchObject({ state: 'accepted' });
    const post = await social.create(authorId, { body: 'A followers-only memory', audience: 'followers' });

    expect(await social.feed(followerId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id, audience: 'followers' })]),
    );
    expect(await social.feed(outsiderId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id })]),
    );
    await expect(social.getPost(outsiderId, String(post.id))).rejects.toThrow('Post not found.');

    const comment = await social.addComment(followerId, String(post.id), 'Lovely memory');
    expect(comment).toMatchObject({ post_id: post.id, author_id: followerId, body: 'Lovely memory' });
    await expect(social.react(followerId, String(post.id), 'love')).resolves.toMatchObject({
      target_id: post.id,
      reaction_type: 'love',
    });
    await expect(social.comments(authorId, String(post.id))).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: comment.id, author_id: followerId })]),
    );
  });

  it('keeps followers-only posts hidden while a follow request is pending, then reveals them after acceptance', async () => {
    await pool.query("UPDATE user_profiles SET visibility='followers' WHERE user_id=$1", [authorId]);
    await expect(social.follow(followerId, authorId)).resolves.toMatchObject({ state: 'pending' });
    const post = await social.create(authorId, { body: 'Private-to-followers memory', audience: 'followers' });

    expect(await social.feed(followerId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id })]),
    );
    await expect(social.respondToFollowRequest(authorId, followerId, 'accepted'))
      .resolves.toMatchObject({ state: 'accepted' });
    expect(await social.feed(followerId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id })]),
    );
  });

  it('removes both relationship directions and hides content after either user blocks the other', async () => {
    await social.follow(followerId, authorId);
    const post = await social.create(authorId, { body: 'Blocked relationship memory', audience: 'followers' });
    await social.block(followerId, authorId);

    const relationships = await pool.query(
      'SELECT id FROM user_relationships WHERE (requester_id=$1 AND target_id=$2) OR (requester_id=$2 AND target_id=$1)',
      [followerId, authorId],
    );
    expect(relationships.rows).toHaveLength(0);
    expect(await social.feed(followerId)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id })]),
    );
    await expect(social.getPost(followerId, String(post.id))).rejects.toThrow('Post not found.');
    await expect(social.follow(followerId, authorId)).rejects.toThrow('User not found.');
  });

  it('does not create a follow request for a fully private profile', async () => {
    await pool.query("UPDATE user_profiles SET visibility='private' WHERE user_id=$1", [authorId]);
    await expect(social.follow(followerId, authorId)).rejects.toThrow('User not found.');
    const relationships = await pool.query(
      'SELECT id FROM user_relationships WHERE requester_id=$1 AND target_id=$2',
      [followerId, authorId],
    );
    expect(relationships.rows).toHaveLength(0);
  });

  it('enforces comment ownership and supports editing, reacting, unreacting and removal', async () => {
    await social.follow(followerId, authorId);
    const post = await social.create(authorId, { body: 'Comment lifecycle post', audience: 'followers' });
    const comment = await social.addComment(followerId, String(post.id), 'Original comment');
    await expect(social.updateComment(outsiderId, String(comment.id), 'Unauthorized edit')).rejects.toThrow('Comment not found.');
    await expect(social.updateComment(followerId, String(comment.id), 'Edited comment')).resolves.toMatchObject({ id: comment.id, body: 'Edited comment' });
    await expect(social.reactToComment(authorId, String(comment.id), 'like')).resolves.toMatchObject({ target_id: comment.id, reaction_type: 'like' });
    await expect(social.reactToComment(authorId, String(comment.id), 'love')).resolves.toMatchObject({ target_id: comment.id, reaction_type: 'love' });
    const reactions = await pool.query("SELECT reaction_type FROM content_reactions WHERE target_type='comment' AND target_id=$1 AND user_id=$2", [comment.id, authorId]);
    expect(reactions.rows).toEqual([{ reaction_type: 'love' }]);
    await expect(social.removeCommentReaction(authorId, String(comment.id))).resolves.toMatchObject({ removed: true });
    await expect(social.deleteComment(followerId, String(comment.id))).resolves.toMatchObject({ removed: true, commentId: comment.id });
    await expect(social.reactToComment(authorId, String(comment.id), 'love')).rejects.toThrow('Comment not found.');
  });

  it('paginates the feed deterministically without repeating posts', async () => {
    const first = await social.create(authorId, { body: 'Feed page one', audience: 'public' });
    const second = await social.create(authorId, { body: 'Feed page two', audience: 'public' });
    const firstPage = await social.feed(outsiderId, undefined, 1);
    expect(firstPage).toHaveLength(1);
    const cursor = `${String(firstPage[0].published_at)}|${firstPage[0].id}`;
    const secondPage = await social.feed(outsiderId, cursor, 1);
    expect(secondPage).toHaveLength(1);
    expect(secondPage[0].id).not.toBe(firstPage[0].id);
    expect([String(first.id), String(second.id)]).toContain(String(firstPage[0].id));
    expect([String(first.id), String(second.id)]).toContain(String(secondPage[0].id));
  });
  it('rejects invalid feed page sizes instead of silently coercing them', async () => {
    await expect(social.feed(outsiderId, undefined, 0))
      .rejects.toThrow('limit must be an integer between 1 and 50.');
    await expect(social.feed(outsiderId, undefined, 51))
      .rejects.toThrow('limit must be an integer between 1 and 50.');
    await expect(social.feed(outsiderId, undefined, Number.NaN))
      .rejects.toThrow('limit must be an integer between 1 and 50.');
  });


  it('rejects malformed feed cursors and validates timestamp plus UUID cursors', async () => {
    await expect(social.feed(outsiderId, 'not-a-date'))
      .rejects.toThrow('Feed cursor must be an ISO date-time optionally followed by a post UUID.');
    await expect(social.feed(outsiderId, '2026-12-01T00:00:00.000Z|not-a-uuid'))
      .rejects.toThrow('Feed cursor post id must be a UUID.');

    await social.create(authorId, { body: 'Cursor contract post', audience: 'public' });
    const page = await social.feed(outsiderId, undefined, 1);
    const cursor = `${String(page[0].published_at)}|${page[0].id}`;
    const next = await social.feed(outsiderId, cursor, 1);
    expect(next.every(row => row.id !== page[0].id)).toBe(true);
  });
});
