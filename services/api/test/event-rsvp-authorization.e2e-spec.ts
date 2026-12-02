import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { EventRsvpsService } from '../src/events/event-rsvps.service';

describe('Event RSVP authorization (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for event RSVP authorization E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const db = new DatabaseService(pool);
  const rsvps = new EventRsvpsService(db);
  let ownerId: string;
  let memberId: string;
  let outsiderId: string;
  let spaceId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      ownerId = randomUUID();
      memberId = randomUUID();
      outsiderId = randomUUID();
      spaceId = randomUUID();
      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
        [
          ownerId, `rsvp-owner-${ownerId}@momentia.test`,
          memberId, `rsvp-member-${memberId}@momentia.test`,
          outsiderId, `rsvp-outsider-${outsiderId}@momentia.test`,
        ],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'RSVP authorization test','private','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO event_details(space_id,starts_at,ends_at,timezone) VALUES($1,now()+interval '1 day',now()+interval '2 days','UTC')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'member','active',now())`,
        [spaceId, ownerId, memberId],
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
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, memberId, outsiderId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('does not allow a non-member to create an RSVP or read event summary', async () => {
    await expect(rsvps.respond(outsiderId, spaceId, { response: 'going' }))
      .rejects.toThrow('Event not found.');
    await expect(rsvps.summary(outsiderId, spaceId))
      .rejects.toThrow('Event not found.');
    const rows = await pool.query('SELECT id FROM event_rsvps WHERE space_id=$1', [spaceId]);
    expect(rows.rows).toHaveLength(0);
  });

  it('returns aggregate RSVP counts to members but attendee details only to moderators', async () => {
    await rsvps.respond(memberId, spaceId, { response: 'going', guestCount: 1, note: 'Vegetarian' });

    const memberSummary = await rsvps.summary(memberId, spaceId);
    expect(memberSummary).toMatchObject({ going: 1, additional_guests: 1 });
    expect(memberSummary).not.toHaveProperty('attendees');

    const ownerSummary = await rsvps.summary(ownerId, spaceId);
    expect(ownerSummary).toMatchObject({ going: 1, additional_guests: 1 });
    expect(ownerSummary.attendees).toHaveLength(1);
    expect(ownerSummary.attendees[0]).toMatchObject({ user_id: memberId, note: 'Vegetarian' });
  });

  it('upserts a member RSVP instead of creating duplicate responses and audits each change', async () => {
    await rsvps.respond(memberId, spaceId, { response: 'interested' });
    await rsvps.respond(memberId, spaceId, { response: 'going', guestCount: 2 });

    const rows = await pool.query(
      'SELECT response,guest_count FROM event_rsvps WHERE space_id=$1 AND user_id=$2',
      [spaceId, memberId],
    );
    expect(rows.rows).toEqual([{ response: 'going', guest_count: 2 }]);

    const audit = await pool.query(
      "SELECT action FROM space_audit_events WHERE space_id=$1 AND actor_id=$2 AND action='event.rsvp_updated'",
      [spaceId, memberId],
    );
    expect(audit.rows).toHaveLength(2);
  });

  it('removes only the member RSVP and records the removal audit event', async () => {
    await rsvps.respond(memberId, spaceId, { response: 'going' });

    await expect(rsvps.remove(memberId, spaceId)).resolves.toEqual({ removed: true });

    const rows = await pool.query('SELECT id FROM event_rsvps WHERE space_id=$1 AND user_id=$2', [spaceId, memberId]);
    expect(rows.rows).toHaveLength(0);
    const audit = await pool.query(
      "SELECT id FROM space_audit_events WHERE space_id=$1 AND actor_id=$2 AND action='event.rsvp_removed'",
      [spaceId, memberId],
    );
    expect(audit.rows).toHaveLength(1);
  });

  it('rejects RSVP changes after the event has ended', async () => {
    await pool.query("UPDATE event_details SET starts_at=now()-interval '2 minutes', ends_at=now()-interval '1 minute' WHERE space_id=$1", [spaceId]);

    await expect(rsvps.respond(memberId, spaceId, { response: 'going' }))
      .rejects.toThrow('This event has already ended.');
    const rows = await pool.query('SELECT id FROM event_rsvps WHERE space_id=$1', [spaceId]);
    expect(rows.rows).toHaveLength(0);
  });
});
