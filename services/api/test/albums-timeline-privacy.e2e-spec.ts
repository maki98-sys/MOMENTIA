import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { AlbumsService } from '../src/albums/albums.service';
import { TimelineService } from '../src/timeline/timeline.service';
import { EventInvitationsService } from '../src/spaces/event-invitations.service';

describe('Collaborative albums and timeline privacy (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for albums/timeline E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const db = new DatabaseService(pool);
  const albums = new AlbumsService(db);
  const timeline = new TimelineService(db);
  const invitations = new EventInvitationsService(db);
  let ownerId: string;
  let moderatorId: string;
  let memberId: string;
  let peerId: string;
  let guestId: string;
  let spaceId: string;
  let sharedMediaId: string;
  let privateMediaId: string;
  let guestMediaId: string;
  let albumId: string;
  let privateAlbumId: string;

  beforeEach(async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      ownerId = randomUUID();
      moderatorId = randomUUID();
      memberId = randomUUID();
      peerId = randomUUID();
      guestId = randomUUID();
      spaceId = randomUUID();
      sharedMediaId = randomUUID();
      privateMediaId = randomUUID();
      guestMediaId = randomUUID();

      await client.query(
        `INSERT INTO users(id,email_normalized,status)
         VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active'),($7,$8,'active'),($9,$10,'active')`,
        [
          ownerId, `album-owner-${ownerId}@momentia.test`,
          moderatorId, `album-moderator-${moderatorId}@momentia.test`,
          memberId, `album-member-${memberId}@momentia.test`,
          peerId, `album-peer-${peerId}@momentia.test`,
          guestId, `album-guest-${guestId}@momentia.test`,
        ],
      );
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'Album privacy E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO event_details(space_id,starts_at,ends_at,timezone) VALUES($1,now()+interval '1 day',now()+interval '2 days','UTC')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,'moderator','active',now()),
               ($1,$4,'member','active',now()),($1,$5,'member','active',now())`,
        [spaceId, ownerId, moderatorId, memberId, peerId],
      );
      await client.query(
        `INSERT INTO media_assets(id,owner_id,storage_key_original,mime_type_detected,size_bytes,checksum_sha256,status)
         VALUES($1,$2,$3,'image/jpeg',1024,$4,'ready'),($5,$6,$7,'image/jpeg',2048,$8,'ready'),
               ($9,$10,$11,'image/jpeg',512,$12,'ready')`,
        [
          sharedMediaId, memberId, `albums/shared/${sharedMediaId}.jpg`, 'a'.repeat(64),
          privateMediaId, ownerId, `albums/private/${privateMediaId}.jpg`, 'b'.repeat(64),
          guestMediaId, guestId, `albums/guest/${guestMediaId}.jpg`, 'c'.repeat(64),
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const shared = await albums.create(ownerId, spaceId, { name: 'Shared album' });
    albumId = String(shared.id);
    const privateAlbum = await albums.create(ownerId, spaceId, { name: 'Private album', visibility: 'admins' });
    privateAlbumId = String(privateAlbum.id);
  });

  afterEach(async () => {
    await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
    await pool.query('DELETE FROM media_assets WHERE id=ANY($1::uuid[])', [[sharedMediaId, privateMediaId, guestMediaId]]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, moderatorId, memberId, peerId, guestId]]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('redeems a guest event invite and allows contribution only of the guest own ready media', async () => {
    // Exercise the actual guest journey: owner creates the invitation, guest redeems it,
    // then contributes a ready photo to the member-visible album.
    const invite = await invitations.createLink(ownerId, spaceId, {
      role: 'guest',
      maxUses: 1,
      expiresInHours: 24,
    });
    await expect(invitations.redeemLink(guestId, { token: invite.token })).resolves.toMatchObject({
      spaceId,
      role: 'guest',
      uses: 1,
      maxUses: 1,
    });

    const item = await albums.addItem(guestId, spaceId, albumId, {
      mediaAssetId: guestMediaId,
      caption: 'Guest contribution',
    });
    expect(item).toMatchObject({
      album_id: albumId,
      media_asset_id: guestMediaId,
      added_by: guestId,
      caption: 'Guest contribution',
    });
    const retriedItem = await albums.addItem(guestId, spaceId, albumId, {
      mediaAssetId: guestMediaId,
      caption: 'Guest contribution',
    });
    expect(retriedItem.id).toBe(item.id);
    const activeItems = await pool.query(
      "SELECT id FROM space_album_items WHERE album_id=$1 AND media_asset_id=$2 AND status='active'",
      [albumId, guestMediaId],
    );
    expect(activeItems.rows).toHaveLength(1);

    await expect(albums.listItems(guestId, spaceId, albumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: guestMediaId })],
    });
    await expect(timeline.list(guestId, spaceId)).resolves.toContainEqual(
      expect.objectContaining({ media_asset_id: guestMediaId }),
    );

    await expect(albums.addItem(guestId, spaceId, albumId, {
      mediaAssetId: sharedMediaId,
    })).rejects.toThrow('Ready media asset not found.');

    await expect(albums.addItem(guestId, spaceId, privateAlbumId, {
      mediaAssetId: guestMediaId,
    })).rejects.toThrow('Album not found.');
    await expect(albums.listItems(guestId, spaceId, privateAlbumId))
      .rejects.toThrow('Album not found.');
  });

  it('hides admin-only albums and their legacy timeline entries from regular members', async () => {
    const item = await albums.addItem(memberId, spaceId, albumId, { mediaAssetId: sharedMediaId, caption: 'Shared memory' });
    const before = await timeline.list(memberId, spaceId);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ media_asset_id: sharedMediaId });

    await albums.updateAlbum(ownerId, spaceId, albumId, { visibility: 'admins' });
    await expect(albums.listItems(memberId, spaceId, albumId)).rejects.toThrow('Album not found.');
    await expect(albums.updateAlbum(memberId, spaceId, albumId, { name: 'Unauthorized' }))
      .rejects.toThrow('Album not found.');
    await expect(albums.list(memberId, spaceId)).resolves.toEqual([]);
    await expect(timeline.list(memberId, spaceId)).resolves.toEqual([]);
    await expect(timeline.list(moderatorId, spaceId)).resolves.toHaveLength(1);

    const audit = await pool.query(
      "SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2 ORDER BY occurred_at",
      [spaceId, albumId],
    );
    expect(audit.rows).toContainEqual({ action: 'album.updated' });
    expect(item).toMatchObject({ album_id: albumId, media_asset_id: sharedMediaId });
  });

  it('does not publish newly added admin-only album media into the shared timeline', async () => {
    await albums.addItem(ownerId, spaceId, privateAlbumId, { mediaAssetId: privateMediaId });
    const timelineRows = await pool.query(
      'SELECT id FROM timeline_entries WHERE space_id=$1 AND media_asset_id=$2',
      [spaceId, privateMediaId],
    );
    expect(timelineRows.rows).toHaveLength(0);

    await expect(albums.listItems(memberId, spaceId, privateAlbumId)).rejects.toThrow('Album not found.');
    await expect(albums.listItems(moderatorId, spaceId, privateAlbumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: privateMediaId })],
    });
    await expect(timeline.list(memberId, spaceId)).resolves.toEqual([]);
  });

  it('restricts album item edits/removals to the contributor or a moderator and audits moderator changes', async () => {
    const item = await albums.addItem(memberId, spaceId, albumId, {
      mediaAssetId: sharedMediaId,
      caption: 'Original caption',
    });
    await expect(albums.updateItem(peerId, spaceId, albumId, String(item.id), { caption: 'Hijacked' }))
      .rejects.toThrow('Album item not found.');
    await expect(albums.removeItem(peerId, spaceId, albumId, String(item.id)))
      .rejects.toThrow('Album item not found.');

    await expect(albums.updateItem(moderatorId, spaceId, albumId, String(item.id), { caption: 'Reviewed' }))
      .resolves.toMatchObject({ caption: 'Reviewed' });
    await expect(albums.removeItem(moderatorId, spaceId, albumId, String(item.id)))
      .resolves.toEqual({ removed: true });

    const audit = await pool.query(
      'SELECT action FROM space_audit_events WHERE space_id=$1 AND resource_id=$2 ORDER BY occurred_at',
      [spaceId, item.id],
    );
    expect(audit.rows.map((row: { action: string }) => row.action)).toEqual([
      'album.item_added',
      'album.item_updated',
      'album.item_removed',
    ]);
  });
});
