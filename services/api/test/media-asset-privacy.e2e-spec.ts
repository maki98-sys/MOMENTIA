import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { MediaService } from '../src/media/media.service';
import { MediaStorage } from '../src/media/media-storage.service';

describe('Media asset cross-account privacy PostgreSQL E2E', () => {
  let pool: Pool;
  let service: MediaService;
  let ownerId = '';
  let viewerId = '';
  let assetId = '';
  let spaceId = '';
  let albumId = '';
  let postId = '';

  const storage = {} as MediaStorage;

  async function seedPrivateReadyAsset() {
    ownerId = randomUUID();
    viewerId = randomUUID();
    assetId = randomUUID();
    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active')`,
      [ownerId, `media-owner-${ownerId}@momentia.test`, viewerId, `media-viewer-${viewerId}@momentia.test`],
    );
    await pool.query(
      `INSERT INTO media_assets(
         id,owner_id,storage_key_original,storage_provider,original_filename,
         mime_type_detected,size_bytes,checksum_sha256,status
       ) VALUES($1,$2,$3,'local','private.jpg','image/jpeg',128,$4,'ready')`,
      [assetId, ownerId, `pending/${ownerId}/${assetId}`, 'a'.repeat(64)],
    );
  }

  beforeAll(() => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for media privacy E2E tests.');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    service = new MediaService(new DatabaseService(pool), storage);
  });

  afterEach(async () => {
    if (!ownerId) return;
    await pool.query('DELETE FROM storage_usage_events WHERE user_id=$1', [ownerId]);
    await pool.query('DELETE FROM media_storage_deletions WHERE media_asset_id=$1', [assetId]);
    if (spaceId) await pool.query('DELETE FROM spaces WHERE id=$1', [spaceId]);
    if (postId) await pool.query('DELETE FROM posts WHERE id=$1', [postId]);
    await pool.query('DELETE FROM media_assets WHERE id=$1', [assetId]);
    await pool.query(
      'DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])',
      [[ownerId, viewerId]],
    );
    await pool.query(
      'DELETE FROM user_relationships WHERE requester_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])',
      [[ownerId, viewerId]],
    );
    await pool.query('DELETE FROM sync_change_log WHERE user_id=ANY($1::uuid[])', [[ownerId, viewerId]]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[ownerId, viewerId]]);
    ownerId = '';
    viewerId = '';
    assetId = '';
    spaceId = '';
    albumId = '';
    postId = '';
  });

  afterAll(async () => { await pool?.end(); });

  async function seedAlbumAccess(visibility: 'members' | 'admins', viewerRole: 'member' | 'moderator') {
    await seedPrivateReadyAsset();
    spaceId = randomUUID();
    albumId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'Media authorization E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO event_details(space_id,timezone) VALUES($1,'America/Guayaquil')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now()),($1,$3,$4,'active',now())`,
        [spaceId, ownerId, viewerId, viewerRole],
      );
      await client.query(
        `INSERT INTO space_albums(id,space_id,created_by,name,visibility)
         VALUES($1,$2,$3,'Private media album',$4)`,
        [albumId, spaceId, ownerId, visibility],
      );
      await client.query(
        `INSERT INTO space_album_items(album_id,media_asset_id,added_by)
         VALUES($1,$2,$3)`,
        [albumId, assetId, ownerId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  it('allows an active space member to retrieve media from a members-visible album', async () => {
    await seedAlbumAccess('members', 'member');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('denies a regular member access to an admins-only album but allows a moderator', async () => {
    await seedAlbumAccess('admins', 'member');

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });

    await pool.query(
      "UPDATE space_memberships SET role='moderator' WHERE space_id=$1 AND user_id=$2",
      [spaceId, viewerId],
    );
    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
    });
  });

  it('revokes album media access immediately when a member leaves the space', async () => {
    await seedAlbumAccess('members', 'member');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
    });
    await pool.query(
      "UPDATE space_memberships SET state='left',left_at=now(),joined_at=now() WHERE space_id=$1 AND user_id=$2",
      [spaceId, viewerId],
    );
    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('revokes shared album media access when either account blocks the other', async () => {
    await seedAlbumAccess('members', 'member');

    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [ownerId, viewerId],
    );
    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });

    await pool.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2', [ownerId, viewerId]);
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [viewerId, ownerId],
    );
    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });


  it('allows the active owner to resolve their original asset metadata', async () => {
    await seedPrivateReadyAsset();

    await expect(service.getAssetContent(ownerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
      filename: 'private.jpg',
      sizeBytes: 128,
      storageProvider: 'local',
    });
  });

  it('allows the active owner to resolve a generated private variant', async () => {
    await seedPrivateReadyAsset();
    await pool.query(
      `INSERT INTO media_variants(media_asset_id,variant_type,storage_key,mime_type,size_bytes)
       VALUES($1,'thumbnail',$2,'image/webp',24)`,
      [assetId, `variants/${assetId}/thumbnail.webp`],
    );

    await expect(service.getAssetContent(ownerId, assetId, 'thumbnail')).resolves.toMatchObject({
      storageKey: `variants/${assetId}/thumbnail.webp`,
      mimeType: 'image/webp',
      filename: 'thumbnail.webp',
      sizeBytes: 24,
      storageProvider: 'local',
    });
  });

  it('does not expose a private original or generated variant to a different active account', async () => {
    await seedPrivateReadyAsset();
    await pool.query(
      `INSERT INTO media_variants(media_asset_id,variant_type,storage_key,mime_type,size_bytes)
       VALUES($1,'thumbnail',$2,'image/webp',24)`,
      [assetId, `variants/${assetId}/thumbnail.webp`],
    );

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
    await expect(service.getAssetContent(viewerId, assetId, 'thumbnail')).rejects.toMatchObject({ status: 404 });
  });

  it('does not allow a suspended owner to retrieve their previously ready asset', async () => {
    await seedPrivateReadyAsset();
    await pool.query("UPDATE users SET status='suspended' WHERE id=$1", [ownerId]);

    await expect(service.getAssetContent(ownerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('does not allow a suspended viewer to resolve another account media', async () => {
    await seedPrivateReadyAsset();
    await pool.query("UPDATE users SET status='suspended' WHERE id=$1", [viewerId]);

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('allows only the owner to delete an asset and queues the original and every variant', async () => {
    await seedPrivateReadyAsset();
    await pool.query(
      `INSERT INTO media_variants(media_asset_id,variant_type,storage_key,mime_type,size_bytes)
       VALUES($1,'thumbnail',$2,'image/webp',24)`,
      [assetId, `variants/${assetId}/thumbnail.webp`],
    );

    await expect(service.deleteAsset(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
    await expect(service.deleteAsset(ownerId, assetId)).resolves.toEqual({
      deleted: true,
      queuedStorageObjects: 2,
    });

    const asset = await pool.query(
      'SELECT status,deleted_at FROM media_assets WHERE id=$1',
      [assetId],
    );
    expect(asset.rows[0].status).toBe('deleted');
    expect(asset.rows[0].deleted_at).not.toBeNull();

    const queued = await pool.query(
      `SELECT storage_key,storage_provider FROM media_storage_deletions
       WHERE media_asset_id=$1 ORDER BY storage_key`,
      [assetId],
    );
    expect(queued.rows).toEqual([
      { storage_key: `pending/${ownerId}/${assetId}`, storage_provider: 'local' },
      { storage_key: `variants/${assetId}/thumbnail.webp`, storage_provider: 'local' },
    ]);

    await expect(service.getAssetContent(ownerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('makes media deletion idempotent without duplicating cleanup or storage accounting', async () => {
    await seedPrivateReadyAsset();
    await pool.query(
      `INSERT INTO media_variants(media_asset_id,variant_type,storage_key,mime_type,size_bytes)
       VALUES($1,'thumbnail',$2,'image/webp',24)`,
      [assetId, `variants/${assetId}/thumbnail.webp`],
    );

    await expect(service.deleteAsset(ownerId, assetId)).resolves.toMatchObject({
      deleted: true,
      queuedStorageObjects: 2,
    });
    await expect(service.deleteAsset(ownerId, assetId)).resolves.toEqual({
      deleted: true,
      alreadyDeleted: true,
    });

    const cleanup = await pool.query(
      'SELECT count(*)::int total FROM media_storage_deletions WHERE media_asset_id=$1',
      [assetId],
    );
    expect(cleanup.rows[0].total).toBe(2);

    const accounting = await pool.query(
      `SELECT event_type,bytes_delta FROM storage_usage_events
       WHERE user_id=$1 AND media_asset_id=$2 ORDER BY event_type`,
      [ownerId, assetId],
    );
    expect(accounting.rows).toEqual([
      { event_type: 'deleted', bytes_delta: '-152' },
    ]);
  });


  it('preserves shared album media access while its space is archived', async () => {
    await seedAlbumAccess('members', 'member');
    await pool.query("UPDATE spaces SET status='archived' WHERE id=$1", [spaceId]);

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });


  async function seedTimelineAccess(viewerIsMember = true, entryType: 'post' | 'media' = 'post') {
    await seedPrivateReadyAsset();
    spaceId = randomUUID();
    postId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO spaces(id,type,owner_id,name,visibility,status)
         VALUES($1,'EVENT',$2,'Timeline media authorization E2E','private','active')`,
        [spaceId, ownerId],
      );
      await client.query(
        "INSERT INTO event_details(space_id,timezone) VALUES($1,'America/Guayaquil')",
        [spaceId],
      );
      await client.query(
        `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
         VALUES($1,$2,'owner','active',now())`,
        [spaceId, ownerId],
      );
      if (viewerIsMember) {
        await client.query(
          `INSERT INTO space_memberships(space_id,user_id,role,state,joined_at)
           VALUES($1,$2,'member','active',now())`,
          [spaceId, viewerId],
        );
      }
      await client.query(
        `INSERT INTO posts(id,author_id,space_id,media_asset_id,body,audience,status,published_at)
         VALUES($1,$2,$3,$4,'Timeline media authorization E2E','space','published',now())`,
        [postId, ownerId, spaceId, assetId],
      );
      if (entryType === 'post') {
        await client.query(
          `INSERT INTO timeline_entries(space_id,post_id,media_asset_id,occurred_at,source)
           VALUES($1,$2,NULL,now(),'post')`,
          [spaceId, postId],
        );
      } else {
        await client.query(
          `INSERT INTO timeline_entries(space_id,post_id,media_asset_id,occurred_at,source)
           VALUES($1,NULL,$2,now(),'capture')`,
          [spaceId, assetId],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedPostAccess(audience: 'public' | 'followers', relationshipState?: 'pending' | 'accepted') {
    await seedPrivateReadyAsset();
    postId = randomUUID();
    await pool.query(
      `INSERT INTO posts(id,author_id,media_asset_id,body,audience,status,published_at)
       VALUES($1,$2,$3,'Shared media authorization E2E',$4,'published',now())`,
      [postId, ownerId, assetId, audience],
    );
    if (relationshipState) {
      await pool.query(
        'INSERT INTO user_relationships(requester_id,target_id,state) VALUES($1,$2,$3)',
        [viewerId, ownerId, relationshipState],
      );
    }
  }

  it('allows an active space member to retrieve media attached to a timeline entry', async () => {
    await seedTimelineAccess();

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('denies direct capture timeline media to an account that is not an active space member', async () => {
    await seedTimelineAccess(false, 'media');

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('denies direct capture timeline media when the viewer blocks the asset owner', async () => {
    await seedTimelineAccess(true, 'media');
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [viewerId, ownerId],
    );

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('allows an active space member to retrieve media from a direct capture timeline entry', async () => {
    await seedTimelineAccess(true, 'media');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('denies timeline media to an account that is not an active space member', async () => {
    await seedTimelineAccess(false);

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('revokes direct capture timeline media when the viewer leaves the space', async () => {
    await seedTimelineAccess(true, 'media');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });

    await pool.query(
      "UPDATE space_memberships SET state='left',left_at=now(),joined_at=now() WHERE space_id=$1 AND user_id=$2",
      [spaceId, viewerId],
    );

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('denies direct capture timeline media when the asset owner blocks the viewer', async () => {
    await seedTimelineAccess(true, 'media');
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [ownerId, viewerId],
    );

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('preserves timeline media access for active members after a space is archived', async () => {
    await seedTimelineAccess();
    await pool.query("UPDATE spaces SET status='archived' WHERE id=$1", [spaceId]);

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('denies timeline media when either the viewer or post author blocks the other', async () => {
    await seedTimelineAccess();
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [viewerId, ownerId],
    );

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });

    await pool.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2', [viewerId, ownerId]);
    await pool.query(
      'INSERT INTO user_blocks(blocker_id,blocked_id) VALUES($1,$2)',
      [ownerId, viewerId],
    );
    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

  it('allows another active account to retrieve media attached to a public published post', async () => {
    await seedPostAccess('public');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('allows an accepted follower to retrieve media attached to a followers-only post', async () => {
    await seedPostAccess('followers', 'accepted');

    await expect(service.getAssetContent(viewerId, assetId)).resolves.toMatchObject({
      storageKey: `pending/${ownerId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('denies a pending follower access to media attached to a followers-only post', async () => {
    await seedPostAccess('followers', 'pending');

    await expect(service.getAssetContent(viewerId, assetId)).rejects.toMatchObject({ status: 404 });
  });

});
