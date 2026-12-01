import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { ModerationService } from '../src/moderation/moderation.service';

describe('Moderation report lifecycle (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for moderation E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = new DatabaseService(pool);
  const moderation = new ModerationService(db);
  const previousModerators = process.env.MOMENTIA_MODERATOR_USER_IDS;

  let reporterId: string;
  let moderatorId: string;
  let outsiderId: string;
  let postId: string;

  beforeEach(async () => {
    reporterId = randomUUID();
    moderatorId = randomUUID();
    outsiderId = randomUUID();
    postId = randomUUID();
    process.env.MOMENTIA_MODERATOR_USER_IDS = moderatorId;

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [
        reporterId, `moderation-reporter-${reporterId}@momentia.test`,
        moderatorId, `moderation-moderator-${moderatorId}@momentia.test`,
        outsiderId, `moderation-outsider-${outsiderId}@momentia.test`,
      ],
    );
    await pool.query(
      `INSERT INTO posts(id,author_id,body,audience,status,published_at)
       VALUES($1,$2,'Report lifecycle E2E post','public','published',now())`,
      [postId, reporterId],
    );
  });

  afterEach(async () => {
    await pool.query('DELETE FROM moderation_audit_events WHERE moderator_id=ANY($1::uuid[]) OR report_id IN (SELECT id FROM user_reports WHERE reporter_id=ANY($1::uuid[]))', [[reporterId, moderatorId, outsiderId]]);
    await pool.query('DELETE FROM user_reports WHERE reporter_id=ANY($1::uuid[])', [[reporterId, moderatorId, outsiderId]]);
    await pool.query('DELETE FROM posts WHERE id=$1', [postId]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[reporterId, moderatorId, outsiderId]]);
  });

  afterAll(async () => {
    if (previousModerators === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    else process.env.MOMENTIA_MODERATOR_USER_IDS = previousModerators;
    await pool.end();
  });

  it('submits once, restricts the moderator queue, resolves with an enforcement action and audits the decision', async () => {
    const report = await moderation.submit(reporterId, {
      targetType: 'post',
      targetId: postId,
      reason: 'spam',
      details: 'Repeated unsolicited promotion',
    });
    expect(report).toMatchObject({
      target_type: 'post',
      target_id: postId,
      reason: 'spam',
      status: 'open',
    });

    await expect(moderation.submit(reporterId, {
      targetType: 'post',
      targetId: postId,
      reason: 'spam',
    })).rejects.toThrow('You already have an open report for this target.');

    await expect(moderation.queue(outsiderId)).rejects.toThrow('Platform moderator permission is required.');
    await expect(moderation.queue(moderatorId)).resolves.toEqual([
      expect.objectContaining({ id: report.id, reporter_id: reporterId, status: 'open' }),
    ]);
    await expect(moderation.listMine(reporterId)).resolves.toEqual([
      expect.objectContaining({ id: report.id, target_id: postId, details: 'Repeated unsolicited promotion' }),
    ]);

    await expect(moderation.review(moderatorId, String(report.id), {
      decision: 'resolve',
      action: 'hide',
      note: 'Confirmed spam',
    })).resolves.toMatchObject({ id: report.id, status: 'resolved', assigned_to: moderatorId });

    const storedPost = await pool.query('SELECT status FROM posts WHERE id=$1', [postId]);
    expect(storedPost.rows).toEqual([{ status: 'hidden' }]);

    const audit = await pool.query(
      'SELECT moderator_id,report_id,target_type,target_id,decision,action,note FROM moderation_audit_events WHERE report_id=$1',
      [report.id],
    );
    expect(audit.rows).toEqual([{
      moderator_id: moderatorId,
      report_id: report.id,
      target_type: 'post',
      target_id: postId,
      decision: 'resolved',
      action: 'hide',
      note: 'Confirmed spam',
    }]);

    await expect(moderation.review(moderatorId, String(report.id), {
      decision: 'dismiss',
    })).rejects.toThrow('This report is already closed.');
  });

  it('prevents concurrent duplicate reports for the same reporter and target', async () => {
    const submissions = await Promise.allSettled([
      moderation.submit(reporterId, {
        targetType: 'post', targetId: postId, reason: 'spam',
      }),
      moderation.submit(reporterId, {
        targetType: 'post', targetId: postId, reason: 'other',
      }),
    ]);

    const fulfilled = submissions.filter(result => result.status === 'fulfilled');
    const rejected = submissions.filter(result => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0].status === 'rejected') {
      expect(rejected[0].reason).toHaveProperty('message', 'You already have an open report for this target.');
    }

    const stored = await pool.query(
      'SELECT id FROM user_reports WHERE reporter_id=$1 AND target_type=\'post\' AND target_id=$2 AND status IN (\'open\',\'reviewing\')',
      [reporterId, postId],
    );
    expect(stored.rows).toHaveLength(1);
  });

  it('restores a post only through a new resolved moderation report and records both decisions', async () => {
    const hideReport = await moderation.submit(reporterId, {
      targetType: 'post', targetId: postId, reason: 'spam',
    });
    await moderation.review(moderatorId, String(hideReport.id), {
      decision: 'resolve', action: 'hide', note: 'Hide for review',
    });

    const restoreReport = await moderation.submit(reporterId, {
      targetType: 'post', targetId: postId, reason: 'other',
      details: 'Appeal: content was reviewed and should be restored',
    });
    await expect(moderation.review(moderatorId, String(restoreReport.id), {
      decision: 'resolve', action: 'restore', note: 'Appeal accepted',
    })).resolves.toMatchObject({ id: restoreReport.id, status: 'resolved' });

    const storedPost = await pool.query('SELECT status FROM posts WHERE id=$1', [postId]);
    expect(storedPost.rows).toEqual([{ status: 'published' }]);

    const audit = await pool.query(
      'SELECT action,decision FROM moderation_audit_events WHERE target_id=$1 ORDER BY created_at,id',
      [postId],
    );
    expect(audit.rows).toEqual([
      { action: 'hide', decision: 'resolved' },
      { action: 'restore', decision: 'resolved' },
    ]);
  });

  it('rejects malformed and self-targeted reports without writing records', async () => {
    await expect(moderation.submit(reporterId, {
      targetType: 'post',
      targetId: 'not-a-uuid',
      reason: 'spam',
    })).rejects.toThrow('targetId must be a UUID.');

    await expect(moderation.submit(reporterId, {
      targetType: 'user',
      targetId: reporterId,
      reason: 'other',
    })).rejects.toThrow('You cannot report your own account.');

    const reports = await pool.query('SELECT id FROM user_reports WHERE reporter_id=$1', [reporterId]);
    expect(reports.rows).toHaveLength(0);
  });
});
