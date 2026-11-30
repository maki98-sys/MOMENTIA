import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

const MAX_MEDIA_VARIANT_PIXELS = 40_000_000;
const MAX_MEDIA_VARIANT_DIMENSION = 16_384;
const MAX_MEDIA_VARIANT_BYTES = 200 * 1024 * 1024;

@Injectable()
export class MediaProcessingService {
  constructor(private readonly db: DatabaseService) {}

  async claim(workerId: string, limit = 10) {
    if (!/^[a-zA-Z0-9._:-]{3,100}$/.test(workerId)) throw new BadRequestException('Invalid worker id.');
    const batch = Math.min(Math.max(Number(limit) || 10, 1), 50);
    return this.db.transaction(async client => {
      const jobs = await client.query(
        `WITH picked AS (
           SELECT id FROM media_processing_jobs
           WHERE status IN ('pending','failed') AND available_at<=now()
             AND attempts<max_attempts
           ORDER BY available_at,created_at
           LIMIT $1 FOR UPDATE SKIP LOCKED
         )
         UPDATE media_processing_jobs j
         SET status='processing',attempts=j.attempts+1,locked_at=now(),locked_by=$2,updated_at=now()
         FROM picked p WHERE j.id=p.id
         RETURNING j.id,j.media_asset_id,j.job_type,j.attempts,j.max_attempts`,
        [batch,workerId],
      );
      if (!jobs.rowCount) return [];
      const ids = jobs.rows.map(job => job.id);
      const details = await client.query(
        `SELECT j.id,j.media_asset_id,j.job_type,j.attempts,j.max_attempts,
                a.storage_key_original,a.storage_provider,a.mime_type_detected,a.size_bytes,a.checksum_sha256
         FROM media_processing_jobs j
         JOIN media_assets a ON a.id=j.media_asset_id
         WHERE j.id=ANY($1::uuid[]) ORDER BY j.created_at,j.id`,[ids],
      );
      return details.rows;
    });
  }

  async complete(workerId: string, jobId: string, input: unknown) {
    if (!/^[a-zA-Z0-9._:-]{3,100}$/.test(workerId)) throw new BadRequestException('Invalid worker id.');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
      throw new BadRequestException('Invalid job id.');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Job result is required.');
    const value=input as Record<string,unknown>;
    if (Object.keys(value).some(key=>!['attempts','success','errorCode','result','scanVerdict','variants'].includes(key)) ||
        typeof value.attempts!=='number' || !Number.isSafeInteger(value.attempts) || value.attempts<1 || typeof value.success!=='boolean') {
      throw new BadRequestException('Invalid job result.');
    }
    if (value.errorCode!==undefined && (typeof value.errorCode!=='string'||value.errorCode.length>120)) throw new BadRequestException('Invalid error code.');
    if (value.result!==undefined && (!value.result || typeof value.result!=='object' || Array.isArray(value.result) || Buffer.byteLength(JSON.stringify(value.result))>12000)) throw new BadRequestException('Invalid result metadata.');
    if (value.scanVerdict!==undefined && !['clean','rejected','unavailable'].includes(String(value.scanVerdict))) throw new BadRequestException('Invalid scan verdict.');
    return this.db.transaction(async client=>{
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const locked=await client.query(
        `SELECT j.id,j.media_asset_id,j.job_type,j.attempts,j.max_attempts,a.mime_type_detected,a.storage_provider,a.status asset_status,a.owner_id
         FROM media_processing_jobs j JOIN media_assets a ON a.id=j.media_asset_id
         WHERE j.id=$1 AND j.status='processing' AND j.locked_by=$2 AND j.attempts=$3
         FOR UPDATE OF j,a`,[jobId,workerId,value.attempts]);
      if(!locked.rowCount) throw new NotFoundException('Processing job not found or not owned by this worker.');
      const job=locked.rows[0];
      if(job.asset_status==='deleted'||job.asset_status==='failed') {
        await client.query(`UPDATE media_processing_jobs SET status='cancelled',locked_at=NULL,locked_by=NULL,updated_at=now() WHERE id=$1`,[jobId]);
        return {jobId,status:'cancelled',reason:job.asset_status==='deleted'?'MEDIA_DELETED':'MEDIA_FAILED'};
      }
      if(!value.success) {
        const terminal=Number(job.attempts)>=Number(job.max_attempts);
        await client.query(
          `UPDATE media_processing_jobs SET status=$2,last_error_code=$3,
             available_at=now()+make_interval(secs=>LEAST(1800,15*(2^LEAST(attempts,7))::integer)),
             locked_at=NULL,locked_by=NULL,updated_at=now()
           WHERE id=$1`,
          [jobId,terminal?'failed':'failed',value.errorCode??'PROCESSING_FAILED']);
        if(terminal) await client.query(
          `UPDATE media_assets SET status='failed' WHERE id=$1 AND status IN ('pending','processing','quarantined')`,
          [job.media_asset_id]);
        return {jobId,status:'failed',retryable:!terminal};
      }
      if(job.job_type==='virus_scan') {
        const verdict=String(value.scanVerdict??'unavailable');
        if(verdict==='unavailable') {
          // A scanner outage is not a clean verdict. Keep the asset private and
          // retry the scan with bounded backoff instead of completing the job.
          await client.query(
            `UPDATE media_assets SET moderation_scan_status='unavailable',
               status=CASE WHEN status IN ('pending','processing') THEN 'quarantined' ELSE status END
             WHERE id=$1`,[job.media_asset_id]);
          const terminal=Number(job.attempts)>=Number(job.max_attempts);
          await client.query(
            `UPDATE media_processing_jobs SET status='failed',last_error_code='SCANNER_UNAVAILABLE',
               available_at=now()+make_interval(secs=>LEAST(1800,15*(2^LEAST(attempts,7))::integer)),
               locked_at=NULL,locked_by=NULL,updated_at=now()
             WHERE id=$1`,[jobId]);
          return {jobId,status:'failed',retryable:!terminal,mediaAssetId:job.media_asset_id,nextStage:'blocked'};
        }
        await client.query(
          `UPDATE media_assets SET moderation_scan_status=$2,
             status=CASE WHEN $2='rejected' THEN 'quarantined' ELSE status END
           WHERE id=$1`,[job.media_asset_id,verdict]);
        if(verdict==='clean') {
          await client.query(
            `INSERT INTO media_processing_jobs(media_asset_id,job_type)
             VALUES($1,$2)
             ON CONFLICT(media_asset_id,job_type) DO NOTHING`,
            [job.media_asset_id,job.mime_type_detected.startsWith('video/')?'video_poster':'image_variants']);
        }
      } else if(job.job_type==='image_variants'||job.job_type==='video_poster') {
        if(!Array.isArray(value.variants)||value.variants.length<1||value.variants.length>8) {
          throw new BadRequestException('A successful variant job must return between 1 and 8 variants.');
        }
        const validatedVariants: Array<Record<string,unknown>>=[];
        for(const item of value.variants) {
          if(!item||typeof item!=='object'||Array.isArray(item)) throw new BadRequestException('Invalid media variant.');
          const v=item as Record<string,unknown>;
          if(!['thumbnail','preview','display','video_poster'].includes(String(v.variantType)) ||
             typeof v.storageKey!=='string'||!v.storageKey.startsWith(`variants/${job.media_asset_id}/`)||v.storageKey.includes('..')||v.storageKey.length>500||
             typeof v.mimeType!=='string'||!['image/jpeg','image/png','image/webp'].includes(v.mimeType)||
             !Number.isSafeInteger(v.sizeBytes)||Number(v.sizeBytes)<1||!Number.isSafeInteger(v.width)||!Number.isSafeInteger(v.height)||
             Number(v.width)<1||Number(v.height)<1||Number(v.width)>MAX_MEDIA_VARIANT_DIMENSION||Number(v.height)>MAX_MEDIA_VARIANT_DIMENSION||Number(v.width)*Number(v.height)>MAX_MEDIA_VARIANT_PIXELS||Number(v.sizeBytes)>MAX_MEDIA_VARIANT_BYTES||typeof v.checksumSha256!=='string'||! /^[a-f0-9]{64}$/i.test(v.checksumSha256)) {
            throw new BadRequestException('Invalid generated media variant metadata.');
          }
          if(validatedVariants.some(existing=>existing.variantType===v.variantType)) {
            throw new BadRequestException('Duplicate generated media variant type.');
          }
          validatedVariants.push(v);
        }

        // Serialize all media quota mutations for this owner. Upload creation
        // uses the same per-owner lock, so concurrent uploads cannot race this
        // derived-media reservation.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[String(job.owner_id)+':storage-quota']);
        const entitlement=await client.query(
          `SELECT p.storage_quota_bytes,
             (COALESCE((SELECT sum(a.size_bytes) FROM media_assets a
                        WHERE a.owner_id=$1 AND a.status<>'deleted'),0)
              +COALESCE((SELECT sum(v.size_bytes) FROM media_variants v
                         JOIN media_assets a ON a.id=v.media_asset_id
                         WHERE a.owner_id=$1 AND a.status<>'deleted'),0))::bigint used_bytes
           FROM subscription_plans p
           LEFT JOIN LATERAL (
             SELECT us.plan_id FROM user_subscriptions us
             WHERE us.user_id=$1 AND us.status IN ('trialing','active','past_due')
               AND (us.current_period_end IS NULL OR us.current_period_end>now())
             ORDER BY CASE us.status WHEN 'active' THEN 0 WHEN 'trialing' THEN 1 ELSE 2 END,
                      us.created_at DESC LIMIT 1
           ) s ON true
           WHERE p.id=COALESCE(s.plan_id,(SELECT id FROM subscription_plans WHERE code='free'))`,
          [job.owner_id]);
        if(!entitlement.rowCount) throw new BadRequestException('Storage plans are not configured.');
        const priorVariants=await client.query(
          'SELECT COALESCE(sum(size_bytes),0)::bigint used_bytes FROM media_variants WHERE media_asset_id=$1',
          [job.media_asset_id]);
        const currentBytes=BigInt(entitlement.rows[0].used_bytes)-BigInt(priorVariants.rows[0].used_bytes);
        const nextBytes=validatedVariants.reduce((total,v)=>total+BigInt(Number(v.sizeBytes)),currentBytes);
        if(nextBytes>BigInt(entitlement.rows[0].storage_quota_bytes)) {
          // The worker has already written these objects. Queue their deletion
          // and fail this asset instead of leaving unaccounted physical bytes.
          await client.query(
            `INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
             SELECT x.media_asset_id,x.storage_key,x.storage_provider
             FROM jsonb_to_recordset($1::jsonb)
               AS x(media_asset_id uuid,storage_key text,storage_provider text)
             ON CONFLICT(media_asset_id,storage_key) DO NOTHING`,
            [JSON.stringify(validatedVariants.map(v=>({
              media_asset_id:job.media_asset_id,storage_key:v.storageKey,
              storage_provider:String(job.storage_provider??'local'),
            })))]);
          await client.query(
            `UPDATE media_assets SET status='failed'
             WHERE id=$1 AND status IN ('pending','processing','quarantined')`,
            [job.media_asset_id]);
          await client.query(
            `UPDATE media_processing_jobs SET status='failed',last_error_code='STORAGE_QUOTA_EXCEEDED',
               locked_at=NULL,locked_by=NULL,updated_at=now() WHERE id=$1`,
            [jobId]);
          return {jobId,status:'failed',retryable:false,reason:'STORAGE_QUOTA_EXCEEDED',mediaAssetId:job.media_asset_id};
        }

        for(const v of validatedVariants) {
          await client.query(
            `INSERT INTO media_variants(media_asset_id,variant_type,storage_key,mime_type,size_bytes,width,height,checksum_sha256,storage_provider)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT(media_asset_id,variant_type) DO UPDATE SET
               storage_key=EXCLUDED.storage_key,mime_type=EXCLUDED.mime_type,size_bytes=EXCLUDED.size_bytes,
               width=EXCLUDED.width,height=EXCLUDED.height,checksum_sha256=EXCLUDED.checksum_sha256,
               storage_provider=EXCLUDED.storage_provider`,
            [job.media_asset_id,v.variantType,v.storageKey,v.mimeType,v.sizeBytes,v.width,v.height,String(v.checksumSha256).toLowerCase(),String(job.storage_provider??'local')]);
        }
        await client.query(
          `INSERT INTO media_processing_jobs(media_asset_id,job_type)
           VALUES($1,'finalize') ON CONFLICT(media_asset_id,job_type) DO NOTHING`,
          [job.media_asset_id]);
      } else if(job.job_type==='finalize') {
        const ready=await client.query(
          `SELECT status,moderation_scan_status FROM media_assets WHERE id=$1 FOR UPDATE`,[job.media_asset_id]);
        if(ready.rows[0].moderation_scan_status!=='clean') throw new BadRequestException('Media cannot be published before a clean moderation scan.');
        const variantCount=await client.query(
          `SELECT count(*)::int total FROM media_variants WHERE media_asset_id=$1`,[job.media_asset_id]);
        if(!Number(variantCount.rows[0].total)) throw new BadRequestException('Media cannot be finalized without generated variants.');
        await client.query(
          `UPDATE media_assets SET status='ready',processing_completed_at=now() WHERE id=$1`,
          [job.media_asset_id]);
        await client.query(
          `UPDATE media_uploads SET state='completed',updated_at=now()
           WHERE media_asset_id=$1 AND state IN ('uploaded','processing')`,[job.media_asset_id]);
      }
      await client.query(
        `UPDATE media_processing_jobs SET status='completed',result=$2::jsonb,
           locked_at=NULL,locked_by=NULL,last_error_code=NULL,updated_at=now() WHERE id=$1`,
        [jobId,JSON.stringify(value.result??{})]);
      return {jobId,status:'completed',mediaAssetId:job.media_asset_id,nextStage:job.job_type==='virus_scan'?(value.scanVerdict==='clean'?'variants':'blocked'):job.job_type==='finalize'?'ready':'continue'};
    });
  }


  async cleanupExpiredUploads(limit = 100) {
    const batch = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.db.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const expired = await client.query(
        `WITH candidates AS (
           SELECT u.id,u.media_asset_id,a.storage_key_original,a.storage_provider
           FROM media_uploads u
           JOIN media_assets a ON a.id=u.media_asset_id
           WHERE u.state IN ('created','uploading','assembling') AND u.expires_at<=now()
             AND a.status IN ('pending','quarantined')
           ORDER BY u.expires_at,u.created_at
           LIMIT $1 FOR UPDATE OF u,a SKIP LOCKED
         ),
         cancelled AS (
           UPDATE media_uploads u SET state='cancelled',
             last_error_code='UPLOAD_EXPIRED',updated_at=now()
           FROM candidates c WHERE u.id=c.id
           RETURNING u.id,u.media_asset_id
         ),
         deleted AS (
           UPDATE media_assets a SET status='deleted',deleted_at=now()
           FROM cancelled c WHERE a.id=c.media_asset_id
           RETURNING a.id,a.storage_key_original,a.storage_provider
         )
         INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
         SELECT d.id,d.storage_key_original,d.storage_provider FROM deleted d
         ON CONFLICT(media_asset_id,storage_key) DO NOTHING
         RETURNING id,media_asset_id,storage_key`,
        [batch],
      );
      const expiredAssetIds=expired.rows.map(row=>row.media_asset_id);
      const expiredUploads=expiredAssetIds.length ? await client.query(
        `SELECT id FROM media_uploads WHERE media_asset_id=ANY($1::uuid[]) AND state='cancelled' AND last_error_code='UPLOAD_EXPIRED'`,
        [expiredAssetIds],
      ) : {rows:[]};
      const uploadIds=expiredUploads.rows.map(row=>row.id);
      let removedParts=0;
      if(uploadIds.length) {
        const parts=await client.query(
          `SELECT p.upload_id,p.storage_key,p.storage_provider,u.media_asset_id
           FROM media_upload_parts p JOIN media_uploads u ON u.id=p.upload_id
           WHERE p.upload_id=ANY($1::uuid[])`,[uploadIds]);
        if(parts.rowCount) {
          await client.query(
            `INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
             SELECT x.media_asset_id,x.storage_key,x.storage_provider FROM jsonb_to_recordset($1::jsonb)
             AS x(media_asset_id uuid,storage_key text,storage_provider text)
             ON CONFLICT(media_asset_id,storage_key) DO NOTHING`,
            [JSON.stringify(parts.rows)]);
          await client.query(`DELETE FROM media_upload_parts WHERE upload_id=ANY($1::uuid[])`,[uploadIds]);
          removedParts=parts.rowCount;
        }
      }
      return { expired: expired.rowCount ?? 0, storageDeletions: expired.rows, removedParts };
    });
  }

  async releaseStaleLocks(staleSeconds=300) {
    const seconds=Math.min(Math.max(Number(staleSeconds)||300,60),3600);
    return this.db.transaction(async client=>{
      // Acquire the authorization lock before any media row locks. The media
      // asset status trigger takes the same lock; doing this first avoids
      // row-lock/advisory-lock inversion with complete() and cleanupExpiredUploads().
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const result=await client.query(
        `UPDATE media_processing_jobs SET status='failed',locked_at=NULL,locked_by=NULL,
           last_error_code='WORKER_LEASE_EXPIRED',available_at=now(),updated_at=now()
         WHERE status='processing' AND locked_at<now()-make_interval(secs=>$1)
         RETURNING id,media_asset_id,attempts,max_attempts`,
        [seconds],
      );
      const terminalAssets=result.rows
        .filter(job=>Number(job.attempts)>=Number(job.max_attempts))
        .map(job=>job.media_asset_id);
      if(terminalAssets.length) await client.query(
        `UPDATE media_assets SET status='failed'
         WHERE id=ANY($1::uuid[]) AND status IN ('pending','processing','quarantined')`,
        [terminalAssets],
      );
      const deletions=await client.query(
        `UPDATE media_storage_deletions SET status='failed',locked_at=NULL,locked_by=NULL,
           last_error_code=CASE WHEN attempts>=max_attempts
             THEN 'RETRY_EXHAUSTED:WORKER_LEASE_EXPIRED' ELSE 'WORKER_LEASE_EXPIRED' END,
           dead_lettered_at=CASE WHEN attempts>=max_attempts THEN COALESCE(dead_lettered_at,now()) ELSE NULL END,
           available_at=now()
         WHERE status='processing' AND locked_at<now()-make_interval(secs=>$1)
         RETURNING id`,
        [seconds],
      );
      return {released:(result.rowCount??0)+(deletions.rowCount??0)};
    });
  }

  async listDeadLetterDeletions(moderatorId:string,limit=50) {
    const moderators=(process.env.MOMENTIA_MODERATOR_USER_IDS||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(!moderators.includes(moderatorId)) throw new ForbiddenException('Platform moderator permission is required.');
    const batch=Math.min(Math.max(Number(limit)||50,1),100);
    const result=await this.db.query(
      `SELECT id,media_asset_id,attempts,max_attempts,last_error_code,dead_lettered_at,created_at,
         COUNT(*) OVER()::int AS total_count
       FROM media_storage_deletions
       WHERE dead_lettered_at IS NOT NULL
       ORDER BY dead_lettered_at DESC,id DESC
       LIMIT $1`,[batch]);
    return result.rows;
  }

  async claimDeletions(workerId:string,limit=50,ownerUserId?:string) {
    if(!/^[a-zA-Z0-9._:-]{3,100}$/.test(workerId)) throw new BadRequestException('Invalid worker id.');
    if(ownerUserId!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerUserId)) {
      throw new BadRequestException('Invalid media owner id.');
    }
    const batch=Math.min(Math.max(Number(limit)||50,1),100);
    const result=await this.db.query(
      `WITH picked AS (
         SELECT d.id FROM media_storage_deletions d
         JOIN media_assets a ON a.id=d.media_asset_id
         WHERE d.status IN ('pending','failed') AND d.available_at<=now()
           AND d.attempts<d.max_attempts AND d.dead_lettered_at IS NULL
           AND ($3::uuid IS NULL OR a.owner_id=$3)
         ORDER BY d.available_at,d.created_at LIMIT $1 FOR UPDATE OF d SKIP LOCKED
       )
       UPDATE media_storage_deletions d SET status='processing',attempts=d.attempts+1,locked_at=now(),locked_by=$2
       FROM picked p WHERE d.id=p.id
       RETURNING d.id,d.media_asset_id,d.storage_key,d.storage_provider,d.attempts`,[batch,workerId,ownerUserId??null]);
    return result.rows;
  }

  async completeDeletion(workerId:string,deletionId:string,input:unknown) {
    if(!/^[a-zA-Z0-9._:-]{3,100}$/.test(workerId)) throw new BadRequestException('Invalid worker id.');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deletionId)) throw new BadRequestException('Invalid deletion id.');
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Deletion result is required.');
    const value=input as Record<string,unknown>;
    if(Object.keys(value).some(key=>!['attempts','success','errorCode'].includes(key))||
       typeof value.attempts!=='number'||!Number.isSafeInteger(value.attempts)||value.attempts<1||
       typeof value.success!=='boolean'||
       (value.errorCode!==undefined&&(typeof value.errorCode!=='string'||value.errorCode.length>120))) {
      throw new BadRequestException('Invalid storage deletion result.');
    }
    const result=await this.db.query(
      `UPDATE media_storage_deletions SET status=$4,locked_at=NULL,locked_by=NULL,
         last_error_code=CASE
           WHEN $4='completed' THEN NULL
           WHEN attempts>=max_attempts THEN 'RETRY_EXHAUSTED:'||left($5,96)
           ELSE $5
         END,
         dead_lettered_at=CASE WHEN $4='failed' AND attempts>=max_attempts THEN now() ELSE NULL END,
         available_at=CASE WHEN $4='failed'
           THEN now()+make_interval(secs=>LEAST(3600,30*(2^LEAST(attempts,7))::integer))
           ELSE now() END
       WHERE id=$1 AND status='processing' AND locked_by=$2 AND attempts=$3
       RETURNING id,status,media_asset_id,dead_lettered_at`,
      [deletionId,workerId,value.attempts,value.success?'completed':'failed',value.success?null:String(value.errorCode??'STORAGE_DELETE_FAILED').slice(0,120)]);
    if(!result.rowCount) throw new NotFoundException('Storage deletion task not found or not owned by this worker.');
    return result.rows[0];
  }

}
