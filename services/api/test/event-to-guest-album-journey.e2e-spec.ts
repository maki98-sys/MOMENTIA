import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { AlbumsService } from '../src/albums/albums.service';
import { TimelineService } from '../src/timeline/timeline.service';
import { EventInvitationsService } from '../src/spaces/event-invitations.service';
import { SpacesService } from '../src/spaces/spaces.service';

describe('Event creation to guest album contribution (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for event-to-guest-album E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const database = new DatabaseService(pool);
  const spaces = new SpacesService(database);
  const albums = new AlbumsService(database);
  const invitations = new EventInvitationsService(database);
  const timeline = new TimelineService(database);

  afterAll(async () => {
    await pool.end();
  });

  it('creates the default album, redeems a guest invitation, and publishes the guest photo to the shared timeline', async () => {
    const ownerId = randomUUID();
    const guestId = randomUUID();
    const outsiderId = randomUUID();
    const mediaAssetId = randomUUID();
    let spaceId: string | null = null;

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active'),($5,$6,'active')`,
      [ownerId, `event-owner-${ownerId}@momentia.test`, guestId, `event-guest-${guestId}@momentia.test`, outsiderId, `event-outsider-${outsiderId}@momentia.test`],
    );

    try {
      const created = await spaces.create(ownerId, {
        type: 'EVENT',
        name: 'End-to-end shared memories',
        visibility: 'private',
        timezone: 'UTC',
      });
      spaceId = String(created.id);

      const initialAlbums = await albums.list(ownerId, spaceId);
      expect(initialAlbums).toHaveLength(1);
      expect(initialAlbums[0]).toMatchObject({
        name: 'Momentos del evento',
        visibility: 'members',
        sort_mode: 'captured_at',
      });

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

      await pool.query(
        `INSERT INTO media_assets(
          id,owner_id,storage_key_original,mime_type_detected,size_bytes,checksum_sha256,status
        ) VALUES($1,$2,$3,'image/jpeg',1024,$4,'ready')`,
        [mediaAssetId, guestId, `event-journey/${mediaAssetId}.jpg`, 'd'.repeat(64)],
      );

      const albumId = String(initialAlbums[0].id);
      const contribution = await albums.addItem(guestId, spaceId, albumId, {
        mediaAssetId,
        caption: 'Primera foto compartida',
      });
      expect(contribution).toMatchObject({
        album_id: albumId,
        media_asset_id: mediaAssetId,
        added_by: guestId,
        caption: 'Primera foto compartida',
      });

      await expect(albums.listItems(guestId, spaceId, albumId)).resolves.toMatchObject({
        items: [expect.objectContaining({ media_asset_id: mediaAssetId })],
      });
      await expect(timeline.list(guestId, spaceId)).resolves.toContainEqual(
        expect.objectContaining({ media_asset_id: mediaAssetId }),
      );

      const guestLibrary = await albums.listDigitalAlbum(guestId);
      expect(guestLibrary.items).toEqual(expect.arrayContaining([
        expect.objectContaining({
          media_asset_id: mediaAssetId,
          event_id: spaceId,
          event_type: 'EVENT',
          direction: 'received',
        }),
      ]));
      const ownerLibrary = await albums.listDigitalAlbum(ownerId);
      expect(ownerLibrary.items).toEqual(expect.arrayContaining([
        expect.objectContaining({
          media_asset_id: mediaAssetId,
          event_id: spaceId,
          event_type: 'EVENT',
          direction: 'sent',
        }),
      ]));
      const outsiderLibrary = await albums.listDigitalAlbum(outsiderId);
      expect(outsiderLibrary.items).toHaveLength(0);
      expect(outsiderLibrary.events).toHaveLength(0);
    } finally {
      if (spaceId) await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
      await pool.query('DELETE FROM media_assets WHERE id=$1', [mediaAssetId]);
      await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, guestId, outsiderId]]);
    }
  });
});
