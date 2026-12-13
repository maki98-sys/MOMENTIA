import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service';
import { MediaService } from '../src/media/media.service';
import { MediaProcessingService } from '../src/media/media-processing.service';
import { MediaStorage } from '../src/media/media-storage.service';
import { SocialService } from '../src/social/social.service';
import { SpacesService } from '../src/spaces/spaces.service';
import { AlbumsService } from '../src/albums/albums.service';

describe('Media resumable upload PostgreSQL lifecycle', () => {
  let pool: Pool;
  let database: DatabaseService;
  let service: MediaService;
  let processing: MediaProcessingService;
  let social: SocialService;
  let spaces: SpacesService;
  let albums: AlbumsService;
  let createdSpaceIds: string[] = [];
  let userId: string;
  let otherUserId: string;
  let assetId: string;
  let uploadId: string;
  const objects = new Map<string, Buffer>();
  const storage = {
    put: jest.fn(async (key: string, bytes: Buffer) => { objects.set(key, Buffer.from(bytes)); }),
    putFile: jest.fn(async (key: string, filePath: string, expectedSize: number, checksum: string) => {
      const value = await readFile(filePath);
      if (value.length !== expectedSize || sha256(value) !== checksum) throw new Error('Staged object integrity mismatch');
      objects.set(key, Buffer.from(value));
    }),
    read: jest.fn(async (key: string) => {
      const value = objects.get(key);
      if (!value) throw new Error('Object not found');
      return Buffer.from(value);
    }),
    remove: jest.fn(async (key: string) => { objects.delete(key); }),
    locate: jest.fn(),
    openReadStream: jest.fn(async (key: string) => {
      const value = objects.get(key);
      if (!value) throw new Error('Object not found');
      return { stream: Readable.from([Buffer.from(value)]), sizeBytes: value.length };
    }),
  } as unknown as MediaStorage;

  const file = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x01, 0x02]);
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  async function seedUpload(
    expectedChecksum = sha256(file),
    options: { bytes?: Buffer; declaredMime?: string; filename?: string } = {},
  ) {
    const uploadBytes = options.bytes ?? file;
    userId = randomUUID();
    otherUserId = randomUUID();
    assetId = randomUUID();
    uploadId = randomUUID();
    await pool.query(
      `INSERT INTO users(id,email_normalized,status)
       VALUES($1,$2,'active'),($3,$4,'active')`,
      [userId, `media-${userId}@momentia.test`, otherUserId, `media-${otherUserId}@momentia.test`],
    );
    await pool.query(
      `INSERT INTO media_assets(
         id,owner_id,storage_key_original,storage_provider,original_filename,
         mime_type_detected,size_bytes,checksum_sha256,status
       ) VALUES($1,$2,$3,'local',$6,'application/octet-stream',$4,$5,'pending')`,
      [assetId, userId, `pending/${userId}/${assetId}`, uploadBytes.length, expectedChecksum, options.filename ?? 'photo.jpg'],
    );
    await pool.query(
      `INSERT INTO media_uploads(
         id,media_asset_id,uploader_id,state,bytes_received,idempotency_key,
         declared_mime_type,request_fingerprint,expires_at
       ) VALUES($1,$2,$3,'created',0,$4,$5,$6,now()+interval '1 hour')`,
      [uploadId, assetId, userId, `media-e2e-${uploadId}`, options.declaredMime ?? 'image/jpeg', 'a'.repeat(64)],
    );
  }


  async function seedAlbum(visibility: 'members' | 'admins' = 'members') {
    // Album authorization scenarios need their own users and media asset.
    await seedUpload();
    const input = spaces.validateCreateInput({
      type: 'EVENT',
      name: 'Media authorization E2E',
      visibility: 'private',
      timezone: 'America/Guayaquil',
    });
    const created = await spaces.create(userId, input) as unknown as { id: string };
    const spaceId = created.id;
    createdSpaceIds.push(spaceId);
    await pool.query(
      "INSERT INTO space_memberships(space_id,user_id,role,state,joined_at) VALUES($1,$2,'member','active',now())",
      [spaceId, otherUserId],
    );
    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );
    const album = await albums.create(userId, spaceId, {
      name: 'Shared album',
      visibility,
    });
    await albums.addItem(userId, spaceId, String(album.id), { mediaAssetId: assetId });
    return { spaceId, albumId: String(album.id) };
  }

  beforeAll(() => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for media E2E tests.');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    database = new DatabaseService(pool);
    service = new MediaService(database, storage);
    processing = new MediaProcessingService(database);
    social = new SocialService(database);
    spaces = new SpacesService(database);
    albums = new AlbumsService(database);
  });

  beforeEach(() => { objects.clear(); jest.clearAllMocks(); createdSpaceIds = []; });

  afterEach(async () => {
    if (!userId) return;
    await pool.query('DELETE FROM user_blocks WHERE blocker_id=ANY($1::uuid[]) OR blocked_id=ANY($1::uuid[])', [[userId, otherUserId]]);
    await pool.query('DELETE FROM user_relationships WHERE requester_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])', [[userId, otherUserId]]);
    await pool.query('DELETE FROM posts WHERE media_asset_id=$1', [assetId]);
    if (createdSpaceIds.length) await pool.query('DELETE FROM spaces WHERE id=ANY($1::uuid[])', [createdSpaceIds]);
    await pool.query('DELETE FROM storage_usage_events WHERE user_id=ANY($1::uuid[])', [[userId, otherUserId]]);
    await pool.query('DELETE FROM media_assets WHERE owner_id=ANY($1::uuid[])', [[userId, otherUserId]]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[userId, otherUserId]]);
    userId = '';
    otherUserId = '';
  });

  afterAll(async () => { await pool?.end(); });

  it('accepts a complete direct upload only after checksum and detected MIME validation', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-direct-upload-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      const result = await service.receiveUploadFile(userId, uploadId, staged, file.length);
      expect(result).toMatchObject({ state: 'uploaded', asset_status: 'quarantined' });
      expect(Number(result.bytes_received)).toBe(file.length);

      const asset = await pool.query(
        'SELECT status,mime_type_detected FROM media_assets WHERE id=$1',
        [assetId],
      );
      expect(asset.rows[0]).toMatchObject({ status: 'quarantined', mime_type_detected: 'image/jpeg' });

      const jobs = await pool.query(
        'SELECT job_type,status FROM media_processing_jobs WHERE media_asset_id=$1 ORDER BY job_type',
        [assetId],
      );
      expect(jobs.rows.map(row => row.job_type).sort()).toEqual(['inspect', 'virus_scan']);
      expect(storage.putFile).toHaveBeenCalledTimes(1);
      expect(objects.get(`pending/${userId}/${assetId}`)).toEqual(file);

      const usage = await pool.query(
        "SELECT bytes_delta FROM storage_usage_events WHERE user_id=$1 AND media_asset_id=$2 AND event_type='uploaded'",
        [userId, assetId],
      );
      expect(usage.rows).toHaveLength(1);
      expect(Number(usage.rows[0].bytes_delta)).toBe(file.length);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a direct upload with a mismatched whole-file checksum before storage writes', async () => {
    await seedUpload('0'.repeat(64));
    const directory = await mkdtemp(join(tmpdir(), 'momentia-direct-upload-invalid-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await expect(service.receiveUploadFile(userId, uploadId, staged, file.length))
        .rejects.toThrow('SHA-256 checksum mismatch.');
      expect(storage.putFile).not.toHaveBeenCalled();
      const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
      expect(upload.rows[0].state).toBe('created');
      const jobs = await pool.query('SELECT 1 FROM media_processing_jobs WHERE media_asset_id=$1', [assetId]);
      expect(jobs.rowCount).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects another account before storing an upload part', async () => {
    await seedUpload();
    const bytes = Buffer.from('private-part');
    await expect(
      service.receiveUploadPart(otherUserId, uploadId, 0, bytes, sha256(bytes)),
    ).rejects.toMatchObject({ status: 404 });
    expect(storage.put).not.toHaveBeenCalled();
    const parts = await pool.query('SELECT 1 FROM media_upload_parts WHERE upload_id=$1', [uploadId]);
    expect(parts.rowCount).toBe(0);
  });

  it('resumes an interrupted multipart upload from its last durable part without duplicating bytes', async () => {
    await seedUpload();
    const first = file.subarray(0, 4);
    const second = file.subarray(4);

    const firstAttempt = await service.receiveUploadPart(userId, uploadId, 0, first, sha256(first));
    expect(firstAttempt).toMatchObject({ received: true, duplicate: false });
    const repeatedAttempt = await service.receiveUploadPart(userId, uploadId, 0, first, sha256(first));
    expect(repeatedAttempt).toMatchObject({ received: true, duplicate: true });

    const partial = await pool.query(
      'SELECT state,bytes_received FROM media_uploads WHERE id=$1',
      [uploadId],
    );
    expect(partial.rows[0]).toMatchObject({ state: 'uploading', bytes_received: '4' });
    expect(objects.get(`parts/${userId}/${uploadId}/0-${sha256(first)}`)).toEqual(first);

    await expect(service.completeResumableUpload(userId, uploadId))
      .rejects.toThrow('Received parts do not match the declared file size.');
    const interrupted = await pool.query(
      'SELECT state,bytes_received FROM media_uploads WHERE id=$1',
      [uploadId],
    );
    expect(interrupted.rows[0]).toMatchObject({ state: 'uploading', bytes_received: '4' });

    const resumed = await service.receiveUploadPart(userId, uploadId, 1, second, sha256(second));
    expect(resumed).toMatchObject({ received: true, duplicate: false });
    const completed = await service.completeResumableUpload(userId, uploadId);
    expect(completed).toMatchObject({ state: 'uploaded', asset_status: 'quarantined' });
    expect(Number(completed.bytes_received)).toBe(file.length);
    expect(objects.get(`pending/${userId}/${assetId}`)).toEqual(file);

    const remainingParts = await pool.query(
      'SELECT count(*)::int total FROM media_upload_parts WHERE upload_id=$1',
      [uploadId],
    );
    expect(remainingParts.rows[0].total).toBe(0);
    const cleanup = await pool.query(
      `SELECT count(*)::int total FROM media_storage_deletions
       WHERE media_asset_id=$1 AND storage_key LIKE 'parts/%'`,
      [assetId],
    );
    expect(cleanup.rows[0].total).toBe(2);
  });

  it('assembles out-of-order parts only after contiguous sequence and full-file checksum validation', async () => {
    await seedUpload();
    const first = file.subarray(0, 4);
    const second = file.subarray(4);
    await service.receiveUploadPart(userId, uploadId, 1, second, sha256(second));
    await service.receiveUploadPart(userId, uploadId, 0, first, sha256(first));

    const completed = await service.completeResumableUpload(userId, uploadId);
    expect(completed).toMatchObject({ state: 'uploaded', asset_status: 'quarantined' });

    const asset = await pool.query('SELECT status FROM media_assets WHERE id=$1', [assetId]);
    expect(asset.rows[0].status).toBe('quarantined');
    const jobs = await pool.query(
      'SELECT job_type,status FROM media_processing_jobs WHERE media_asset_id=$1 ORDER BY job_type',
      [assetId],
    );
    expect(jobs.rows.map(row => row.job_type).sort()).toEqual(['inspect', 'virus_scan']);
    const parts = await pool.query('SELECT 1 FROM media_upload_parts WHERE upload_id=$1', [uploadId]);
    expect(parts.rowCount).toBe(0);
    const cleanup = await pool.query(
      `SELECT count(*)::int total FROM media_storage_deletions
       WHERE media_asset_id=$1 AND storage_key LIKE 'parts/%'`,
      [assetId],
    );
    expect(cleanup.rows[0].total).toBe(2);
    expect(objects.get(`pending/${userId}/${assetId}`)).toEqual(file);
    expect(storage.putFile).toHaveBeenCalledTimes(1);
  });

  it('rejects a final file checksum mismatch and returns the upload to uploading state', async () => {
    await seedUpload('0'.repeat(64));
    await service.receiveUploadPart(userId, uploadId, 0, file, sha256(file));
    await expect(service.completeResumableUpload(userId, uploadId)).rejects.toThrow('Final file checksum mismatch.');
    const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
    expect(upload.rows[0].state).toBe('uploading');
    const asset = await pool.query('SELECT status FROM media_assets WHERE id=$1', [assetId]);
    expect(asset.rows[0].status).toBe('pending');
    expect(objects.has(`pending/${userId}/${assetId}`)).toBe(false);
  });


  it('dead-letters a storage deletion after the twelfth failed attempt and stops reclaiming it', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/retry-exhaustion`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status
       ) VALUES($1,$2,'local',11,12,'pending')`,
      [assetId, storageKey],
    );

    const workerId = 'media-e2e-worker';
    const [task] = await processing.claimDeletions(workerId, 10);
    expect(task).toMatchObject({ storage_key: storageKey, attempts: 12 });

    await expect(processing.completeDeletion(workerId, String(task.id), {
      attempts: task.attempts,
      success: false,
      errorCode: 'STORAGE_UNAVAILABLE',
    })).resolves.toMatchObject({ status: 'failed' });

    const persisted = await pool.query(
      `SELECT attempts,max_attempts,dead_lettered_at,last_error_code
       FROM media_storage_deletions WHERE id=$1`,
      [task.id],
    );
    expect(persisted.rows[0].attempts).toBe(12);
    expect(persisted.rows[0].max_attempts).toBe(12);
    expect(persisted.rows[0].dead_lettered_at).not.toBeNull();
    expect(persisted.rows[0].last_error_code).toBe('RETRY_EXHAUSTED:STORAGE_UNAVAILABLE');
    await expect(processing.claimDeletions(workerId, 10)).resolves.toHaveLength(0);
  });

  it('dead-letters an exhausted deletion when its worker lease expires', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/expired-final-lease`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status,locked_at,locked_by
       ) VALUES($1,$2,'local',12,12,'processing',now()-interval '10 minutes','stale-media-worker')`,
      [assetId, storageKey],
    );

    await expect(processing.releaseStaleLocks(60)).resolves.toMatchObject({ released: 1 });

    const persisted = await pool.query(
      `SELECT status,attempts,dead_lettered_at,last_error_code
       FROM media_storage_deletions WHERE media_asset_id=$1 AND storage_key=$2`,
      [assetId, storageKey],
    );
    expect(persisted.rows[0]).toMatchObject({
      status: 'failed',
      attempts: 12,
      last_error_code: 'RETRY_EXHAUSTED:WORKER_LEASE_EXPIRED',
    });
    expect(persisted.rows[0].dead_lettered_at).not.toBeNull();
    await expect(processing.claimDeletions('media-e2e-worker', 10)).resolves.toHaveLength(0);
  });

  it('expires an assembling upload and queues original plus part objects before completion can publish', async () => {
    await seedUpload();
    const part = file.subarray(0, 4);
    const partChecksum = sha256(part);
    await service.receiveUploadPart(userId, uploadId, 0, part, partChecksum);
    await pool.query(
      `UPDATE media_uploads SET state='assembling',expires_at=now()-interval '1 minute' WHERE id=$1`,
      [uploadId],
    );

    await expect(processing.cleanupExpiredUploads(100)).resolves.toMatchObject({
      expired: 1,
      removedParts: 1,
    });

    const upload = await pool.query('SELECT state,last_error_code FROM media_uploads WHERE id=$1', [uploadId]);
    expect(upload.rows[0]).toMatchObject({ state: 'cancelled', last_error_code: 'UPLOAD_EXPIRED' });
    const asset = await pool.query('SELECT status FROM media_assets WHERE id=$1', [assetId]);
    expect(asset.rows[0].status).toBe('deleted');
    const parts = await pool.query('SELECT 1 FROM media_upload_parts WHERE upload_id=$1', [uploadId]);
    expect(parts.rowCount).toBe(0);

    const queued = await pool.query(
      `SELECT id,storage_key,storage_provider FROM media_storage_deletions
       WHERE media_asset_id=$1 ORDER BY storage_key`,
      [assetId],
    );
    expect(queued.rows.map(row => row.storage_key).sort()).toEqual([
      `parts/${userId}/${uploadId}/0-${partChecksum}`,
      `pending/${userId}/${assetId}`,
    ].sort());

    // Exercise the same claim -> physical remove -> completion lifecycle used by
    // the media worker, rather than stopping after the cleanup queue is populated.
    const originalKey = `pending/${userId}/${assetId}`;
    objects.set(originalKey, Buffer.from('expired-original'));
    const workerId = 'media-expired-upload-cleanup';
    const claimed = await processing.claimDeletions(workerId, 10);
    expect(claimed).toHaveLength(2);
    for (const deletion of claimed) {
      await storage.remove(String(deletion.storage_key));
      await processing.completeDeletion(workerId, String(deletion.id), {
        attempts: Number(deletion.attempts),
        success: true,
      });
    }

    expect(objects.has(originalKey)).toBe(false);
    expect(objects.has(`parts/${userId}/${uploadId}/0-${partChecksum}`)).toBe(false);
    const completed = await pool.query(
      `SELECT status,attempts,locked_by FROM media_storage_deletions
       WHERE media_asset_id=$1 ORDER BY storage_key`,
      [assetId],
    );
    expect(completed.rows).toHaveLength(2);
    expect(completed.rows.every(row => row.status === 'completed' && row.attempts === 1 && row.locked_by === null)).toBe(true);
    await expect(service.completeResumableUpload(userId, uploadId)).rejects.toMatchObject({ status: 409 });
  });

  it('serializes an in-flight assembly against expiry cleanup without publishing the asset', async () => {
    await seedUpload();
    const part = Buffer.from(file);
    await service.receiveUploadPart(userId, uploadId, 0, part, sha256(part));
    await pool.query(
      `UPDATE media_uploads SET expires_at=now()-interval '1 minute' WHERE id=$1`,
      [uploadId],
    );

    let markReadStarted!: () => void;
    let releaseRead!: () => void;
    const readStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
    const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
    (storage.openReadStream as jest.Mock).mockImplementationOnce(async (key: string) => {
      markReadStarted();
      await readGate;
      const value = objects.get(key);
      if (!value) throw new Error('Object not found');
      return { stream: Readable.from([Buffer.from(value)]), sizeBytes: value.length };
    });

    const assembly = service.completeResumableUpload(userId, uploadId);
    await readStarted;
    await expect(processing.cleanupExpiredUploads(100)).resolves.toMatchObject({
      expired: 1,
      removedParts: 1,
    });
    releaseRead();

    await expect(assembly).rejects.toMatchObject({ status: 409 });
    const upload = await pool.query('SELECT state,last_error_code FROM media_uploads WHERE id=$1', [uploadId]);
    expect(upload.rows[0]).toMatchObject({ state: 'cancelled', last_error_code: 'UPLOAD_EXPIRED' });
    const asset = await pool.query('SELECT status FROM media_assets WHERE id=$1', [assetId]);
    expect(asset.rows[0].status).toBe('deleted');
    expect(objects.has(`pending/${userId}/${assetId}`)).toBe(false);
    const jobs = await pool.query('SELECT 1 FROM media_processing_jobs WHERE media_asset_id=$1', [assetId]);
    expect(jobs.rowCount).toBe(0);
  });

  it('cancels an incomplete upload, queues fragment cleanup and refuses further parts', async () => {
    await seedUpload();
    const part = file.subarray(0, 4);
    await service.receiveUploadPart(userId, uploadId, 0, part, sha256(part));
    await expect(service.cancelUpload(userId, uploadId)).resolves.toMatchObject({
      cancelled: true,
      alreadyCancelled: false,
    });
    await expect(
      service.receiveUploadPart(userId, uploadId, 1, file.subarray(4), sha256(file.subarray(4))),
    ).rejects.toMatchObject({ status: 409 });
    const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
    expect(upload.rows[0].state).toBe('cancelled');
    const cleanup = await pool.query(
      `SELECT count(*)::int total FROM media_storage_deletions
       WHERE media_asset_id=$1 AND storage_key LIKE 'parts/%'`,
      [assetId],
    );
    expect(cleanup.rows[0].total).toBe(1);
  });

  it('processes a direct image upload through clean scan, variants and final publication', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-pipeline-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const workerId = 'media-pipeline-e2e';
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
      const variant = {
        variantType: 'thumbnail',
        storageKey: `variants/${assetId}/thumbnail-e2e.webp`,
        mimeType: 'image/webp',
        sizeBytes: 512,
        width: 320,
        height: 240,
        checksumSha256: 'b'.repeat(64),
      };
      await processing.complete(workerId, String(variantJob.id), {
        attempts: Number(variantJob.attempts),
        success: true,
        variants: [variant],
        result: { variantCount: 1 },
      });

      const [finalizeJob] = await processing.claim(workerId, 10);
      expect(finalizeJob.job_type).toBe('finalize');
      await processing.complete(workerId, String(finalizeJob.id), {
        attempts: Number(finalizeJob.attempts),
        success: true,
      });

      const asset = await pool.query(
        'SELECT status,moderation_scan_status,processing_completed_at FROM media_assets WHERE id=$1',
        [assetId],
      );
      expect(asset.rows[0].status).toBe('ready');
      expect(asset.rows[0].moderation_scan_status).toBe('clean');
      expect(asset.rows[0].processing_completed_at).not.toBeNull();

      const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
      expect(upload.rows[0].state).toBe('completed');
      const variants = await pool.query(
        'SELECT variant_type,mime_type,storage_key FROM media_variants WHERE media_asset_id=$1',
        [assetId],
      );
      expect(variants.rows).toEqual([{
        variant_type: 'thumbnail',
        mime_type: 'image/webp',
        storage_key: variant.storageKey,
      }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps a moderation-rejected upload quarantined and prevents variants or publication', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-rejected-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const workerId = 'media-rejected-pipeline-e2e';
      const initialJobs = await processing.claim(workerId, 10);
      expect(initialJobs.map(job => job.job_type).sort()).toEqual(['inspect', 'virus_scan']);

      for (const job of initialJobs) {
        await processing.complete(workerId, String(job.id), {
          attempts: Number(job.attempts),
          success: true,
          ...(job.job_type === 'virus_scan' ? { scanVerdict: 'rejected' } : {}),
        });
      }

      const asset = await pool.query(
        'SELECT status,moderation_scan_status,processing_completed_at FROM media_assets WHERE id=$1',
        [assetId],
      );
      expect(asset.rows[0]).toMatchObject({
        status: 'quarantined',
        moderation_scan_status: 'rejected',
        processing_completed_at: null,
      });

      const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
      expect(upload.rows[0].state).toBe('uploaded');

      const variants = await pool.query(
        'SELECT 1 FROM media_variants WHERE media_asset_id=$1',
        [assetId],
      );
      expect(variants.rowCount).toBe(0);

      const jobs = await pool.query(
        'SELECT job_type,status FROM media_processing_jobs WHERE media_asset_id=$1 ORDER BY job_type',
        [assetId],
      );
      expect(jobs.rows).toEqual([
        { job_type: 'inspect', status: 'completed' },
        { job_type: 'virus_scan', status: 'completed' },
      ]);
      await expect(processing.claim(workerId, 10)).resolves.toHaveLength(0);

      await expect(service.getUpload(userId, uploadId)).resolves.toMatchObject({
        state: 'uploaded',
        asset_status: 'quarantined',
        moderation_scan_status: 'rejected',
      });
      await expect(service.listMine(userId, 100)).resolves.toEqual([
        expect.objectContaining({
          id: uploadId,
          asset_status: 'quarantined',
          moderation_scan_status: 'rejected',
        }),
      ]);
      await expect(service.getAssetContent(userId, assetId)).rejects.toMatchObject({ status: 404 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('processes an MP4 upload through clean scan, video poster registration and publication', async () => {
    const video = Buffer.from([
      0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
    ]);
    await seedUpload(sha256(video), {
      bytes: video,
      declaredMime: 'video/mp4',
      filename: 'clip.mp4',
    });
    const directory = await mkdtemp(join(tmpdir(), 'momentia-video-pipeline-e2e-'));
    const staged = join(directory, 'clip.mp4');
    await writeFile(staged, video);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, video.length);
      const workerId = 'media-video-pipeline-e2e';
      const initialJobs = await processing.claim(workerId, 10);
      expect(initialJobs.map(job => job.job_type).sort()).toEqual(['inspect', 'virus_scan']);
      for (const job of initialJobs) {
        await processing.complete(workerId, String(job.id), {
          attempts: Number(job.attempts),
          success: true,
          ...(job.job_type === 'virus_scan' ? { scanVerdict: 'clean' } : {}),
        });
      }

      const [posterJob] = await processing.claim(workerId, 10);
      expect(posterJob.job_type).toBe('video_poster');
      const poster = {
        variantType: 'video_poster',
        storageKey: `variants/${assetId}/video-poster-e2e.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 2048,
        width: 320,
        height: 240,
        checksumSha256: 'c'.repeat(64),
      };
      await processing.complete(workerId, String(posterJob.id), {
        attempts: Number(posterJob.attempts),
        success: true,
        variants: [poster],
        result: { variantCount: 1 },
      });

      const [finalizeJob] = await processing.claim(workerId, 10);
      expect(finalizeJob.job_type).toBe('finalize');
      await processing.complete(workerId, String(finalizeJob.id), {
        attempts: Number(finalizeJob.attempts),
        success: true,
      });

      const asset = await pool.query(
        'SELECT status,mime_type_detected,moderation_scan_status,processing_completed_at FROM media_assets WHERE id=$1',
        [assetId],
      );
      expect(asset.rows[0].status).toBe('ready');
      expect(asset.rows[0].mime_type_detected).toBe('video/mp4');
      expect(asset.rows[0].moderation_scan_status).toBe('clean');
      expect(asset.rows[0].processing_completed_at).not.toBeNull();

      const upload = await pool.query('SELECT state FROM media_uploads WHERE id=$1', [uploadId]);
      expect(upload.rows[0].state).toBe('completed');
      const variants = await pool.query(
        'SELECT variant_type,mime_type,storage_key FROM media_variants WHERE media_asset_id=$1',
        [assetId],
      );
      expect(variants.rows).toEqual([{
        variant_type: 'video_poster',
        mime_type: 'image/jpeg',
        storage_key: poster.storageKey,
      }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retries a failed processing job and rejects completion from the stale attempt', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-retry-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const firstWorker = 'media-retry-worker-a';
      const secondWorker = 'media-retry-worker-b';
      const [firstAttempt] = await processing.claim(firstWorker, 1);
      expect(firstAttempt).toMatchObject({ job_type: 'inspect', attempts: 1 });

      await expect(processing.complete(firstWorker, String(firstAttempt.id), {
        attempts: Number(firstAttempt.attempts),
        success: false,
        errorCode: 'TEMPORARY_PROCESSING_ERROR',
      })).resolves.toMatchObject({ status: 'failed', retryable: true });

      await pool.query(
        "UPDATE media_processing_jobs SET available_at=now()-interval '1 second' WHERE id=$1",
        [firstAttempt.id],
      );
      const [secondAttempt] = await processing.claim(secondWorker, 1);
      expect(secondAttempt).toMatchObject({
        id: firstAttempt.id,
        job_type: 'inspect',
        attempts: 2,
      });

      await expect(processing.complete(firstWorker, String(firstAttempt.id), {
        attempts: Number(firstAttempt.attempts),
        success: true,
      })).rejects.toMatchObject({ status: 404 });

      const persisted = await pool.query(
        'SELECT status,attempts,locked_by FROM media_processing_jobs WHERE id=$1',
        [firstAttempt.id],
      );
      expect(persisted.rows[0]).toMatchObject({
        status: 'processing',
        attempts: 2,
        locked_by: secondWorker,
      });

      await expect(processing.complete(secondWorker, String(secondAttempt.id), {
        attempts: Number(secondAttempt.attempts),
        success: true,
      })).resolves.toMatchObject({ status: 'completed' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });


  it('allows only the owner to resolve a ready private asset without a published sharing surface', async () => {
    await seedUpload();
    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );

    await expect(service.getAssetContent(userId, assetId, 'original')).resolves.toMatchObject({
      storageKey: `pending/${userId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
  });

  it('does not expose an asset while it remains quarantined, including to its owner', async () => {
    await seedUpload();
    await expect(service.getAssetContent(userId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
  });

  it('keeps quarantined media out of a shared album until ready and revokes it after membership removal', async () => {
    await seedUpload();
    await pool.query("UPDATE media_assets SET status='quarantined' WHERE id=$1", [assetId]);
    const input = spaces.validateCreateInput({
      type: 'EVENT',
      name: 'Quarantined media album E2E',
      visibility: 'private',
      timezone: 'America/Guayaquil',
    });
    const created = await spaces.create(userId, input) as unknown as { id: string };
    const spaceId = created.id;
    createdSpaceIds.push(spaceId);
    await pool.query(
      "INSERT INTO space_memberships(space_id,user_id,role,state,joined_at) VALUES($1,$2,'member','active',now())",
      [spaceId, otherUserId],
    );
    const album = await albums.create(userId, spaceId, {
      name: 'Processing queue',
      visibility: 'members',
    });
    const albumId = String(album.id);

    await expect(albums.addItem(userId, spaceId, albumId, { mediaAssetId: assetId }))
      .rejects.toMatchObject({ status: 404 });
    await expect(albums.listItems(userId, spaceId, albumId)).resolves.toMatchObject({ items: [] });
    await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({ items: [] });

    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );
    await expect(albums.addItem(userId, spaceId, albumId, { mediaAssetId: assetId }))
      .resolves.toMatchObject({ media_asset_id: assetId });
    await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: assetId })],
    });

    await pool.query(
      "UPDATE space_memberships SET state='removed',left_at=now() WHERE space_id=$1 AND user_id=$2",
      [spaceId, otherUserId],
    );
    await expect(albums.listItems(otherUserId, spaceId, albumId))
      .rejects.toMatchObject({ status: 404 });
  });

  it('allows a viewer to resolve media attached to a published public post', async () => {
    await seedUpload();
    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );
    await social.create(userId, {
      body: 'Public media authorization fixture',
      mediaAssetId: assetId,
      audience: 'public',
    });

    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      storageKey: `pending/${userId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('allows an accepted follower to resolve media attached to a followers-only post', async () => {
    await seedUpload();
    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );
    await pool.query(
      "INSERT INTO user_relationships(requester_id,target_id,state) VALUES($1,$2,'accepted')",
      [otherUserId, userId],
    );
    await social.create(userId, {
      body: 'Followers media authorization fixture',
      mediaAssetId: assetId,
      audience: 'followers',
    });

    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      storageKey: `pending/${userId}/${assetId}`,
      mimeType: 'image/jpeg',
    });
  });

  it('revokes media access immediately when either account blocks the other', async () => {
    await seedUpload();
    await pool.query(
      "UPDATE media_assets SET status='ready',mime_type_detected='image/jpeg',moderation_scan_status='clean' WHERE id=$1",
      [assetId],
    );
    await social.create(userId, {
      body: 'Blocked media authorization fixture',
      mediaAssetId: assetId,
      audience: 'public',
    });
    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      mimeType: 'image/jpeg',
    });

    await social.block(otherUserId, userId);

    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
  });


  it('allows an active space member to resolve album media and revokes access after membership removal', async () => {
    const { spaceId, albumId } = await seedAlbum('members');
    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      mimeType: 'image/jpeg',
    });
    await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: assetId })],
    });

    await pool.query(
      "UPDATE space_memberships SET state='removed',left_at=now() WHERE space_id=$1 AND user_id=$2",
      [spaceId, otherUserId],
    );

    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
    await expect(albums.listItems(otherUserId, spaceId, albumId))
      .rejects.toMatchObject({ status: 404 });
  });

  it('enforces admins-only album visibility when resolving media content', async () => {
    const { spaceId, albumId } = await seedAlbum('admins');
    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
    await expect(albums.listItems(otherUserId, spaceId, albumId))
      .rejects.toMatchObject({ status: 404 });

    await pool.query(
      "UPDATE space_memberships SET role='admin' WHERE space_id=$1 AND user_id=$2",
      [spaceId, otherUserId],
    );
    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      mimeType: 'image/jpeg',
    });
    await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: assetId })],
    });
  });

  it('revokes album media access when its containing space is closed', async () => {
    const { spaceId } = await seedAlbum('members');
    await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
      mimeType: 'image/jpeg',
    });

    await spaces.changeLifecycle(userId, spaceId, 'close');

    await expect(service.getAssetContent(otherUserId, assetId, 'original'))
      .rejects.toMatchObject({ status: 404 });
  });

  it('keeps rejected media quarantined and does not enqueue variant generation', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-rejected-scan-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const workerId = 'media-rejected-scan-e2e';
      const jobs = await processing.claim(workerId, 10);
      const scanJob = jobs.find(job => job.job_type === 'virus_scan');
      expect(scanJob).toBeDefined();
      await processing.complete(workerId, String(scanJob!.id), {
        attempts: Number(scanJob!.attempts), success: true, scanVerdict: 'rejected',
      });
      const asset = await pool.query('SELECT status,moderation_scan_status FROM media_assets WHERE id=$1', [assetId]);
      expect(asset.rows[0]).toEqual({ status: 'quarantined', moderation_scan_status: 'rejected' });
      const variants = await pool.query(
        "SELECT count(*)::int total FROM media_processing_jobs WHERE media_asset_id=$1 AND job_type IN ('image_variants','video_poster','finalize')",
        [assetId],
      );
      expect(variants.rows[0].total).toBe(0);
      await expect(service.getAssetContent(userId, assetId, 'original')).rejects.toMatchObject({ status: 404 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps media private and retries when the virus scanner is unavailable', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-unavailable-scan-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const workerId = 'media-unavailable-scan-e2e';
      const jobs = await processing.claim(workerId, 10);
      const scanJob = jobs.find(job => job.job_type === 'virus_scan');
      expect(scanJob).toBeDefined();
      await expect(processing.complete(workerId, String(scanJob!.id), {
        attempts: Number(scanJob!.attempts), success: true, scanVerdict: 'unavailable',
      })).resolves.toMatchObject({ status: 'failed', retryable: true, nextStage: 'blocked' });
      const asset = await pool.query('SELECT status,moderation_scan_status FROM media_assets WHERE id=$1', [assetId]);
      expect(asset.rows[0]).toEqual({ status: 'quarantined', moderation_scan_status: 'unavailable' });
      const job = await pool.query('SELECT status,last_error_code FROM media_processing_jobs WHERE id=$1', [scanJob!.id]);
      expect(job.rows[0]).toEqual({ status: 'failed', last_error_code: 'SCANNER_UNAVAILABLE' });
      const variants = await pool.query(
        "SELECT count(*)::int total FROM media_processing_jobs WHERE media_asset_id=$1 AND job_type IN ('image_variants','video_poster','finalize')",
        [assetId],
      );
      expect(variants.rows[0].total).toBe(0);
      await expect(service.getAssetContent(userId, assetId, 'original')).rejects.toMatchObject({ status: 404 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });



  it('rejects a stale storage deletion attempt after the lease is reclaimed by another worker', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/stale-deletion-attempt`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status
       ) VALUES($1,$2,'local',0,12,'pending')`,
      [assetId, storageKey],
    );

    const firstWorker = 'media-delete-worker-a';
    const secondWorker = 'media-delete-worker-b';
    const [firstAttempt] = await processing.claimDeletions(firstWorker, 1);
    expect(firstAttempt).toMatchObject({ storage_key: storageKey, attempts: 1 });

    await pool.query(
      "UPDATE media_storage_deletions SET locked_at=now()-interval '10 minutes' WHERE id=$1",
      [firstAttempt.id],
    );
    await expect(processing.releaseStaleLocks(60)).resolves.toMatchObject({ released: 1 });

    const [secondAttempt] = await processing.claimDeletions(secondWorker, 1);
    expect(secondAttempt).toMatchObject({ id: firstAttempt.id, attempts: 2 });

    await expect(processing.completeDeletion(firstWorker, String(firstAttempt.id), {
      attempts: Number(firstAttempt.attempts),
      success: true,
    })).rejects.toMatchObject({ status: 404 });

    await expect(processing.completeDeletion(secondWorker, String(secondAttempt.id), {
      attempts: Number(secondAttempt.attempts),
      success: true,
    })).resolves.toMatchObject({ status: 'completed' });

    const persisted = await pool.query(
      'SELECT status,attempts,locked_by FROM media_storage_deletions WHERE id=$1',
      [firstAttempt.id],
    );
    expect(persisted.rows[0]).toEqual({ status: 'completed', attempts: 2, locked_by: null });
  });


  it('retries a transient storage deletion failure and completes on the next attempt', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/transient-delete-failure`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status
       ) VALUES($1,$2,'local',0,12,'pending')`,
      [assetId, storageKey],
    );

    const workerId = 'media-delete-recovery-worker';
    const [firstAttempt] = await processing.claimDeletions(workerId, 1);
    expect(firstAttempt).toMatchObject({ storage_key: storageKey, attempts: 1 });

    await expect(processing.completeDeletion(workerId, String(firstAttempt.id), {
      attempts: Number(firstAttempt.attempts),
      success: false,
      errorCode: 'STORAGE_UNAVAILABLE',
    })).resolves.toMatchObject({ status: 'failed', dead_lettered_at: null });

    let persisted = await pool.query(
      'SELECT status,attempts,last_error_code,available_at FROM media_storage_deletions WHERE id=$1',
      [firstAttempt.id],
    );
    expect(persisted.rows[0].status).toBe('failed');
    expect(persisted.rows[0].attempts).toBe(1);
    expect(persisted.rows[0].last_error_code).toBe('STORAGE_UNAVAILABLE');
    expect(new Date(persisted.rows[0].available_at).getTime()).toBeGreaterThan(Date.now());

    await pool.query('UPDATE media_storage_deletions SET available_at=now() WHERE id=$1', [firstAttempt.id]);
    const [secondAttempt] = await processing.claimDeletions(workerId, 1);
    expect(secondAttempt).toMatchObject({ id: firstAttempt.id, attempts: 2 });

    await expect(processing.completeDeletion(workerId, String(secondAttempt.id), {
      attempts: Number(secondAttempt.attempts),
      success: true,
    })).resolves.toMatchObject({ status: 'completed' });

    persisted = await pool.query(
      'SELECT status,attempts,last_error_code,dead_lettered_at,locked_by FROM media_storage_deletions WHERE id=$1',
      [firstAttempt.id],
    );
    expect(persisted.rows[0]).toEqual({
      status: 'completed',
      attempts: 2,
      last_error_code: null,
      dead_lettered_at: null,
      locked_by: null,
    });
  });


  it('dead-letters storage deletion after max attempts and never reclaims it', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/terminal-delete-failure`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status
       ) VALUES($1,$2,'local',0,2,'pending')`,
      [assetId, storageKey],
    );

    const workerId = 'media-delete-dead-letter-worker';
    const [firstAttempt] = await processing.claimDeletions(workerId, 1);
    expect(firstAttempt).toMatchObject({ storage_key: storageKey, attempts: 1 });

    await expect(processing.completeDeletion(workerId, String(firstAttempt.id), {
      attempts: Number(firstAttempt.attempts),
      success: false,
      errorCode: 'STORAGE_UNAVAILABLE',
    })).resolves.toMatchObject({ status: 'failed', dead_lettered_at: null });

    await pool.query('UPDATE media_storage_deletions SET available_at=now() WHERE id=$1', [firstAttempt.id]);
    const [secondAttempt] = await processing.claimDeletions(workerId, 1);
    expect(secondAttempt).toMatchObject({ id: firstAttempt.id, attempts: 2 });

    await expect(processing.completeDeletion(workerId, String(secondAttempt.id), {
      attempts: Number(secondAttempt.attempts),
      success: false,
      errorCode: 'PERMISSION_DENIED',
    })).resolves.toMatchObject({ status: 'failed' });

    const persisted = await pool.query(
      'SELECT status,attempts,last_error_code,dead_lettered_at,locked_by FROM media_storage_deletions WHERE id=$1',
      [firstAttempt.id],
    );
    expect(persisted.rows[0].status).toBe('failed');
    expect(persisted.rows[0].attempts).toBe(2);
    expect(persisted.rows[0].last_error_code).toBe('RETRY_EXHAUSTED:PERMISSION_DENIED');
    expect(persisted.rows[0].dead_lettered_at).not.toBeNull();
    expect(persisted.rows[0].locked_by).toBeNull();

    await pool.query('UPDATE media_storage_deletions SET available_at=now() WHERE id=$1', [firstAttempt.id]);
    await expect(processing.claimDeletions(workerId, 10)).resolves.toEqual([]);
  });


  it('dead-letters a storage deletion when its final worker lease expires', async () => {
    await seedUpload();
    const storageKey = `pending/${userId}/expired-final-delete-lease`;
    await pool.query(
      `INSERT INTO media_storage_deletions(
         media_asset_id,storage_key,storage_provider,attempts,max_attempts,status,locked_at,locked_by
       ) VALUES($1,$2,'local',2,2,'processing',now()-interval '10 minutes','media-delete-expired-final-lease')`,
      [assetId, storageKey],
    );

    await expect(processing.releaseStaleLocks(60)).resolves.toMatchObject({ released: 1 });

    const persisted = await pool.query(
      'SELECT status,attempts,last_error_code,dead_lettered_at,locked_by FROM media_storage_deletions WHERE storage_key=$1',
      [storageKey],
    );
    expect(persisted.rows[0].status).toBe('failed');
    expect(persisted.rows[0].attempts).toBe(2);
    expect(persisted.rows[0].last_error_code).toBe('RETRY_EXHAUSTED:WORKER_LEASE_EXPIRED');
    expect(persisted.rows[0].dead_lettered_at).not.toBeNull();
    expect(persisted.rows[0].locked_by).toBeNull();

    await pool.query('UPDATE media_storage_deletions SET available_at=now() WHERE storage_key=$1', [storageKey]);
    await expect(processing.claimDeletions('media-delete-after-expiry', 10)).resolves.toEqual([]);
  });


  it('publishes a worker-processed image into an event album for a second active member', async () => {
    await seedUpload();
    const directory = await mkdtemp(join(tmpdir(), 'momentia-media-shared-pipeline-e2e-'));
    const staged = join(directory, 'photo.bin');
    await writeFile(staged, file);
    try {
      await service.receiveUploadFile(userId, uploadId, staged, file.length);
      const workerId = 'media-shared-pipeline-e2e';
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
          storageKey: `variants/${assetId}/shared-album-thumbnail.webp`,
          mimeType: 'image/webp',
          sizeBytes: 512,
          width: 320,
          height: 240,
          checksumSha256: 'c'.repeat(64),
        }],
        result: { variantCount: 1 },
      });

      const [finalizeJob] = await processing.claim(workerId, 10);
      expect(finalizeJob.job_type).toBe('finalize');
      await processing.complete(workerId, String(finalizeJob.id), {
        attempts: Number(finalizeJob.attempts),
        success: true,
      });

      const readyAsset = await pool.query(
        'SELECT status,moderation_scan_status FROM media_assets WHERE id=$1',
        [assetId],
      );
      expect(readyAsset.rows[0]).toEqual({ status: 'ready', moderation_scan_status: 'clean' });

      const input = spaces.validateCreateInput({
        type: 'EVENT',
        name: 'Processed shared event',
        visibility: 'private',
        timezone: 'America/Guayaquil',
      });
      const created = await spaces.create(userId, input) as unknown as { id: string };
      const spaceId = created.id;
      createdSpaceIds.push(spaceId);
      await pool.query(
        "INSERT INTO space_memberships(space_id,user_id,role,state,joined_at) VALUES($1,$2,'member','active',now())",
        [spaceId, otherUserId],
      );
      const album = await albums.create(userId, spaceId, {
        name: 'Processed photos',
        visibility: 'members',
      });
      const albumId = String(album.id);

      await expect(albums.addItem(userId, spaceId, albumId, { mediaAssetId: assetId }))
        .resolves.toMatchObject({ media_asset_id: assetId });
      await expect(albums.listItems(userId, spaceId, albumId)).resolves.toMatchObject({
        items: [expect.objectContaining({ media_asset_id: assetId })],
      });
      await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({
        items: [expect.objectContaining({ media_asset_id: assetId })],
      });
      await expect(service.getAssetContent(otherUserId, assetId, 'original')).resolves.toMatchObject({
        mimeType: 'image/jpeg',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });


  it('returns a durable, owner-scoped received-parts manifest for mobile resume', async () => {
    await seedUpload();
    const first = file.subarray(0, 4);
    const checksum = sha256(first);
    await service.receiveUploadPart(userId, uploadId, 0, first, checksum);

    const status = await service.getUpload(userId, uploadId);
    expect(status).toMatchObject({
      id: uploadId,
      state: 'uploading',
      media_asset_id: assetId,
      received_parts: [{
        partNumber: 0,
        sizeBytes: first.length,
        checksumSha256: checksum,
      }],
    });

    await expect(service.getUpload(otherUserId, uploadId)).rejects.toMatchObject({ status: 404 });
  });


  it('reuses the same upload for a retried mobile draft idempotency key', async () => {
    await seedUpload();
    const idempotencyKey = 'mobile-draft-' + randomUUID();
    const input = {
      fileName: 'momentia-restart.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: file.length,
      checksumSha256: sha256(file),
      gpsConsent: false,
    };

    const first = await service.createUpload(userId, input, idempotencyKey);
    const retry = await service.createUpload(userId, input, idempotencyKey);

    const firstUploadId = first.upload_id ?? first.id;
    const retryUploadId = retry.upload_id ?? retry.id;
    expect(retryUploadId).toBe(firstUploadId);
    expect(retry.id).toBe(firstUploadId);
    expect(retry.upload_id).toBe(firstUploadId);
    expect(retry.media_asset_id).toBe(first.media_asset_id);
    expect(retry.state).toBe(first.state);

    const rows = await pool.query(
      'SELECT count(*)::int total FROM media_uploads WHERE uploader_id=$1 AND idempotency_key=$2',
      [userId, idempotencyKey],
    );
    expect(rows.rows[0].total).toBe(1);

    await expect(service.createUpload(userId, {
      ...input,
      checksumSha256: '0'.repeat(64),
    }, idempotencyKey)).rejects.toMatchObject({ status: 409 });
  });

  it('allows a guest member to contribute owned ready media to member albums but not administer or view admin albums', async () => {
    const { spaceId, albumId } = await seedAlbum('members');
    await pool.query(
      "UPDATE space_memberships SET role='guest' WHERE space_id=$1 AND user_id=$2",
      [spaceId, otherUserId],
    );

    const guestAssetId = randomUUID();
    await pool.query(
      `INSERT INTO media_assets(
         id,owner_id,storage_key_original,storage_provider,original_filename,
         mime_type_detected,size_bytes,checksum_sha256,status,moderation_scan_status
       ) VALUES($1,$2,$3,'local','guest-photo.jpg','image/jpeg',8,$4,'ready','clean')`,
      [guestAssetId, otherUserId, `ready/${otherUserId}/${guestAssetId}`, sha256(file)],
    );

    await expect(albums.listItems(otherUserId, spaceId, albumId)).resolves.toMatchObject({
      items: [expect.objectContaining({ media_asset_id: assetId })],
    });
    await expect(albums.addItem(otherUserId, spaceId, albumId, {
      mediaAssetId: guestAssetId,
      caption: 'Foto compartida por invitado',
    })).resolves.toMatchObject({ media_asset_id: guestAssetId, added_by: otherUserId });

    const adminAlbum = await albums.create(userId, spaceId, {
      name: 'Administrators only',
      visibility: 'admins',
    });
    await expect(albums.listItems(otherUserId, spaceId, String(adminAlbum.id)))
      .rejects.toThrow('Album not found.');
    await expect(albums.addItem(otherUserId, spaceId, String(adminAlbum.id), {
      mediaAssetId: guestAssetId,
    })).rejects.toThrow('Album not found.');
    await expect(albums.create(otherUserId, spaceId, {
      name: 'Guest-created album',
      visibility: 'members',
    })).rejects.toThrow('Space not found.');
  });

});
