import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { AlbumsService } from '../src/albums/albums.service';
import { TimelineService } from '../src/timeline/timeline.service';
import { EventInvitationsService } from '../src/spaces/event-invitations.service';
import { SpacesService } from '../src/spaces/spaces.service';
import { MediaService } from '../src/media/media.service';
import { MediaProcessingService } from '../src/media/media-processing.service';
import { MediaStorage } from '../src/media/media-storage.service';

describe('Event creation to guest album contribution (PostgreSQL)', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for event-to-guest-album E2E tests.');

  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const database = new DatabaseService(pool);
  const spaces = new SpacesService(database);
  const albums = new AlbumsService(database);
  const invitations = new EventInvitationsService(database);
  const timeline = new TimelineService(database);
  const objects = new Map<string, Buffer>();
  const storage = {
    put: async (key: string, bytes: Buffer) => { objects.set(key, Buffer.from(bytes)); },
    putFile: async (key: string, filePath: string, expectedSize: number, checksum: string) => {
      const bytes = await readFile(filePath);
      if (bytes.length !== expectedSize || createHash('sha256').update(bytes).digest('hex') !== checksum) throw new Error('Staged object integrity mismatch');
      objects.set(key, Buffer.from(bytes));
    },
    read: async (key: string) => { const bytes = objects.get(key); if (!bytes) throw new Error('Object not found'); return Buffer.from(bytes); },
    remove: async (key: string) => { objects.delete(key); },
    locate: async () => undefined,
    openReadStream: async (key: string) => { const bytes = objects.get(key); if (!bytes) throw new Error('Object not found'); return { stream: Readable.from([Buffer.from(bytes)]), sizeBytes: bytes.length }; },
  } as unknown as MediaStorage;
  const media = new MediaService(database, storage);
  const processing = new MediaProcessingService(database);

  afterAll(async () => {
    await pool.end();
  });

  it('creates the default album, redeems a guest invitation, and publishes the guest photo to the shared timeline', async () => {
    const ownerId = randomUUID();
    const guestId = randomUUID();
    const mediaAssetId = randomUUID();
    let spaceId: string | null = null;
    let uploadedAssetId: string | null = null;

    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active')`,
      [ownerId, `event-owner-${ownerId}@momentia.test`, guestId, `event-guest-${guestId}@momentia.test`],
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

      const photo = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x01, 0x02]);
      const checksum = createHash('sha256').update(photo).digest('hex');
      const upload = await media.createUpload(guestId, {
        fileName: 'guest-memory.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: photo.length,
        checksumSha256: checksum,
        capturedTimezone: 'America/Guayaquil',
      }, 'event-journey-' + mediaAssetId);
      const uploadId = String(upload.upload_id);
      uploadedAssetId = String(upload.media_asset_id);
      const directory = await mkdtemp(join(tmpdir(), 'momentia-event-journey-'));
      const staged = join(directory, 'guest-memory.jpg');
      try {
        await writeFile(staged, photo);
        await media.receiveUploadFile(guestId, uploadId, staged, photo.length);
        const workerId = 'event-journey-worker';
        const initialJobs = await processing.claim(workerId, 10);
        expect(initialJobs.map(job => job.job_type).sort()).toEqual(['inspect', 'virus_scan']);
        for (const job of initialJobs) {
          await processing.complete(workerId, String(job.id), {
            attempts: Number(job.attempts),
            success: true,
            ...(job.job_type === 'virus_scan' ? { scanVerdict: 'clean' } : {}),
          });
        }
        const [variantJob] = await processing.claim(workerId, 10);
        expect(variantJob.job_type).toBe('image_variants');
        await processing.complete(workerId, String(variantJob.id), {
          attempts: Number(variantJob.attempts),
          success: true,
          variants: [{
            variantType: 'thumbnail',
            storageKey: 'variants/' + uploadedAssetId + '/event-journey-thumbnail.webp',
            mimeType: 'image/webp',
            sizeBytes: 512,
            width: 320,
            height: 240,
            checksumSha256: 'b'.repeat(64),
          }],
          result: { variantCount: 1 },
        });
        const [finalizeJob] = await processing.claim(workerId, 10);
        expect(finalizeJob.job_type).toBe('finalize');
        await processing.complete(workerId, String(finalizeJob.id), {
          attempts: Number(finalizeJob.attempts),
          success: true,
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
      const readyAsset = await pool.query(
        "SELECT status,moderation_scan_status FROM media_assets WHERE id=$1",
        [upload.media_asset_id],
      );
      expect(readyAsset.rows[0]).toEqual({ status: 'ready', moderation_scan_status: 'clean' });
      const completedUpload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
      expect(completedUpload.rows[0].state).toBe('completed');

      const albumId = String(initialAlbums[0].id);
      const contribution = await albums.addItem(guestId, spaceId, albumId, {
        mediaAssetId: String(upload.media_asset_id),
        caption: 'Primera foto compartida',
      });
      expect(contribution).toMatchObject({
        album_id: albumId,
        media_asset_id: String(upload.media_asset_id),
        added_by: guestId,
        caption: 'Primera foto compartida',
      });

      // A mobile retry after timeout/restart must not duplicate the album item
      // or create a second timeline entry for the same media asset.
      const retriedContribution = await albums.addItem(guestId, spaceId, albumId, {
        mediaAssetId: String(upload.media_asset_id),
        caption: 'Primera foto compartida',
      });
      expect(retriedContribution.id).toBe(contribution.id);

      const guestAlbumPage = await albums.listItems(guestId, spaceId, albumId);
      expect(guestAlbumPage.items).toHaveLength(1);
      expect(guestAlbumPage.items[0]).toMatchObject({
        id: contribution.id,
        media_asset_id: String(upload.media_asset_id),
      });
      const guestTimeline = await timeline.list(guestId, spaceId);
      expect(guestTimeline).toHaveLength(1);
      expect(guestTimeline).toContainEqual(expect.objectContaining({ media_asset_id: uploadedAssetId }));

      const ownerAlbumPage = await albums.listItems(ownerId, spaceId, albumId);
      expect(ownerAlbumPage.items).toHaveLength(1);
      expect(ownerAlbumPage.items[0]).toMatchObject({ media_asset_id: uploadedAssetId });
      const ownerTimeline = await timeline.list(ownerId, spaceId);
      expect(ownerTimeline).toHaveLength(1);
      expect(ownerTimeline).toContainEqual(expect.objectContaining({ media_asset_id: uploadedAssetId }));
    } finally {
      if (spaceId) await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
      if (uploadedAssetId) await pool.query('DELETE FROM media_assets WHERE id=$1', [uploadedAssetId]);
      await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, guestId]]);
    }
  });
});
