import { BadRequestException, Injectable, NotFoundException, ConflictException, ServiceUnavailableException, PayloadTooLargeException, HttpException, HttpStatus } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { MediaStorage } from './media-storage.service';
import { DatabaseService } from '../database/database.service';
import { MediaStreamLimiter } from './media-stream-limiter';

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_CONCURRENT_UPLOAD_ASSEMBLIES = Math.min(Math.max(Number(process.env.MEDIA_UPLOAD_ASSEMBLY_MAX_CONCURRENT) || 2, 1), 8);
let activeUploadAssemblies = 0;

const configuredDatabasePoolMax = Number(process.env.DATABASE_POOL_MAX) || 10;
const configuredMediaReadStreams = Number(process.env.MEDIA_READ_STREAM_MAX_CONCURRENT);
const mediaReadStreamLimit = Math.min(
  Number.isInteger(configuredMediaReadStreams) && configuredMediaReadStreams > 0
    ? configuredMediaReadStreams
    : Math.min(3, Math.max(1, configuredDatabasePoolMax - 2)),
  8,
  Math.max(1, configuredDatabasePoolMax - 1),
);
const mediaReadStreamLimiter = new MediaStreamLimiter(mediaReadStreamLimit);

@Injectable()
export class MediaService {
  constructor(private readonly db:DatabaseService, private readonly storage:MediaStorage) {}


  private detectMime(bytes: Buffer): string | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
    if (bytes.length >= 12 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'image/webp';
    if (bytes.length >= 12 && bytes.toString('ascii',4,8)==='ftyp') {
      const brand=bytes.toString('ascii',8,12);
      if (['heic','heix','hevc','hevx','mif1','msf1'].includes(brand)) return brand==='msf1' ? 'image/heif' : 'image/heic';
      if (brand==='qt  ') return 'video/quicktime';
      return 'video/mp4';
    }
    return null;
  }

  private validate(input:unknown) {
    if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Upload data is required.');
    const v=input as Record<string,unknown>;
    if(Object.keys(v).some(k=>!['fileName','mimeType','sizeBytes','checksumSha256','capturedAt','capturedTimezone','gpsConsent'].includes(k))) throw new BadRequestException('Unsupported upload fields.');
    if(typeof v.fileName!=='string'||!v.fileName.trim()||v.fileName.length>255||/[\\/\\0]/.test(v.fileName)) throw new BadRequestException('Invalid file name.');
    if(!['image/jpeg','image/png','image/webp','image/heic','image/heif','video/mp4','video/quicktime'].includes(String(v.mimeType))) throw new BadRequestException('Unsupported declared media type.');
    if(!Number.isSafeInteger(v.sizeBytes)||Number(v.sizeBytes)<1||Number(v.sizeBytes)>MAX_UPLOAD_BYTES) throw new BadRequestException('File size must be between 1 byte and 200 MB.');
    if(typeof v.checksumSha256!=='string'||! /^[a-f0-9]{64}$/i.test(v.checksumSha256)) throw new BadRequestException('A SHA-256 checksum is required.');
    if(v.capturedAt!==undefined&&(typeof v.capturedAt!=='string'||Number.isNaN(Date.parse(v.capturedAt)))) throw new BadRequestException('capturedAt must be a valid ISO date-time.');
    if(v.capturedTimezone!==undefined&&(typeof v.capturedTimezone!=='string'||v.capturedTimezone.length>64)) throw new BadRequestException('Invalid captured timezone.');
    if(v.gpsConsent!==undefined&&typeof v.gpsConsent!=='boolean') throw new BadRequestException('gpsConsent must be boolean.');
    return v;
  }

  async createUpload(userId:string,input:unknown,idempotencyKey:string) {
    const v=this.validate(input);
    if(!idempotencyKey||idempotencyKey.length>128) throw new BadRequestException('A valid Idempotency-Key header is required.');
    const requestFingerprint=createHash('sha256').update(JSON.stringify({
      fileName:v.fileName,mimeType:v.mimeType,sizeBytes:v.sizeBytes,
      checksumSha256:String(v.checksumSha256).toLowerCase(),
      capturedAt:v.capturedAt??null,capturedTimezone:v.capturedTimezone??null,
      gpsConsent:v.gpsConsent===true,
    })).digest('hex');
    return this.db.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[userId+':'+idempotencyKey]);
      const prior=await client.query(
        `SELECT u.id,u.id upload_id,u.state,u.created_at,u.request_fingerprint,
                a.id media_asset_id,a.status
         FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
         WHERE u.uploader_id=$1 AND u.idempotency_key=$2`,[userId,idempotencyKey]);
      if(prior.rowCount) {
        if(prior.rows[0].request_fingerprint &&
           String(prior.rows[0].request_fingerprint)!==requestFingerprint) {
          throw new ConflictException('Idempotency-Key was already used with a different upload request.');
        }
        return prior.rows[0];
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[userId+':storage-quota']);
      const entitlement=await client.query(
        `SELECT p.storage_quota_bytes,p.max_upload_bytes,
                COALESCE(usage.used_bytes,0)::bigint used_bytes
         FROM subscription_plans p
         LEFT JOIN LATERAL (
           SELECT us.plan_id FROM user_subscriptions us
           WHERE us.user_id=$1 AND us.status IN ('trialing','active','past_due')
             AND (us.current_period_end IS NULL OR us.current_period_end>now())
           ORDER BY CASE us.status WHEN 'active' THEN 0 WHEN 'trialing' THEN 1 ELSE 2 END,
                    us.created_at DESC LIMIT 1
         ) s ON s.plan_id=p.id
         LEFT JOIN LATERAL (
           SELECT (
             COALESCE((SELECT sum(a.size_bytes) FROM media_assets a
                       WHERE a.owner_id=$1 AND a.status<>'deleted'),0)
             + COALESCE((SELECT sum(v.size_bytes)
                         FROM media_variants v JOIN media_assets a ON a.id=v.media_asset_id
                         WHERE a.owner_id=$1 AND a.status<>'deleted'),0)
           )::bigint used_bytes
         ) usage ON true
         WHERE p.id=COALESCE(s.plan_id,(SELECT id FROM subscription_plans WHERE code='free'))`,
        [userId],
      );
      if(!entitlement.rowCount) throw new ServiceUnavailableException('Storage plans are not configured.');
      const limits=entitlement.rows[0];
      if(Number(v.sizeBytes)>Number(limits.max_upload_bytes)) throw new PayloadTooLargeException('This file exceeds the maximum upload size for your plan.');
      if(BigInt(limits.used_bytes)+BigInt(Number(v.sizeBytes))>BigInt(limits.storage_quota_bytes)) {
        throw new PayloadTooLargeException('Your storage quota has been reached. Upgrade your plan or delete existing media.');
      }
      const assetId=randomUUID();
      const storageKey='pending/'+userId+'/'+assetId;
      const storageProvider=process.env.MEDIA_STORAGE_PROVIDER??'local';
      const asset=await client.query(
        `INSERT INTO media_assets(id,owner_id,storage_key_original,storage_provider,original_filename,mime_type_detected,size_bytes,checksum_sha256,status)
         VALUES($1,$2,$3,$7,$4,'application/octet-stream',$5,$6,'pending')
         RETURNING id,status,size_bytes,created_at`,
        [assetId,userId,storageKey,v.fileName,v.sizeBytes,String(v.checksumSha256).toLowerCase(),storageProvider]);
      await client.query(
        `INSERT INTO media_metadata(media_asset_id,captured_at,captured_timezone,gps_consent_at)
         VALUES($1,$2,$3,CASE WHEN $4::boolean THEN now() ELSE NULL END)`,
        [assetId,v.capturedAt??null,v.capturedTimezone??null,v.gpsConsent===true]);
      const upload=await client.query(
        `INSERT INTO media_uploads(media_asset_id,uploader_id,state,idempotency_key,declared_mime_type,request_fingerprint)
         VALUES($1,$2,'created',$3,$4,$5)
         RETURNING id,state,created_at`,[assetId,userId,idempotencyKey,v.mimeType,requestFingerprint]);
      return {...upload.rows[0],upload_id:upload.rows[0].id,media_asset_id:asset.rows[0].id,asset_status:asset.rows[0].status,size_bytes:asset.rows[0].size_bytes};
    });
  }

  async receiveUploadPartFile(userId:string,uploadId:string,partNumber:number,filePath:string,expectedBytes:number,checksumHeader:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) throw new BadRequestException('Invalid upload id.');
    if(!Number.isInteger(partNumber)||partNumber<0||partNumber>10000) throw new BadRequestException('Invalid part number.');
    const info=await stat(filePath).catch(()=>null);
    if(!info?.isFile()||info.size<1||info.size>8*1024*1024||info.size!==expectedBytes) {
      throw new PayloadTooLargeException('Each upload part must be between 1 byte and 8 MB.');
    }
    const digest=createHash('sha256');
    for await(const chunk of createReadStream(filePath)) digest.update(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));
    const checksum=digest.digest('hex');
    if(!/^[a-f0-9]{64}$/i.test(checksumHeader)||checksum!==checksumHeader.toLowerCase()) {
      throw new BadRequestException('Part checksum mismatch.');
    }
    const upload=await this.db.query(
      `SELECT u.id,u.state,u.uploader_id,a.size_bytes,a.storage_provider FROM media_uploads u
       JOIN media_assets a ON a.id=u.media_asset_id WHERE u.id=$1 AND u.uploader_id=$2`,[uploadId,userId]);
    if(!upload.rowCount) throw new NotFoundException('Upload not found.');
    if(!['created','uploading'].includes(String(upload.rows[0].state))) throw new ConflictException('Upload is not accepting parts.');
    const key='parts/'+userId+'/'+uploadId+'/'+partNumber+'-'+checksum;
    const existing=await this.db.query(
      `SELECT byte_size,checksum_sha256,storage_key,storage_provider FROM media_upload_parts WHERE upload_id=$1 AND part_number=$2`,[uploadId,partNumber]);
    if(existing.rowCount) {
      if(Number(existing.rows[0].byte_size)!==info.size||String(existing.rows[0].checksum_sha256)!==checksum) {
        throw new ConflictException('Part number already contains different data.');
      }
      return {uploadId,partNumber,received:true,duplicate:true};
    }
    const storageProvider=String(upload.rows[0].storage_provider);
    await this.storage.putFile(key,filePath,info.size,checksum,storageProvider);
    let keepStoredPart=false;
    let transactionCommitted=false;
    try {
      const inserted=await this.db.transaction(async client=>{
        const locked=await client.query(
          `SELECT u.state,a.size_bytes FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
           WHERE u.id=$1 AND u.uploader_id=$2 FOR UPDATE OF u`,[uploadId,userId]);
        if(!locked.rowCount||!['created','uploading'].includes(String(locked.rows[0].state))) {
          throw new ConflictException('Upload is no longer accepting parts.');
        }
        const accumulated=await client.query(
          `SELECT COALESCE(sum(byte_size),0)::bigint total FROM media_upload_parts WHERE upload_id=$1`,[uploadId]);
        if(BigInt(accumulated.rows[0].total)+BigInt(info.size)>BigInt(locked.rows[0].size_bytes)) {
          throw new PayloadTooLargeException('Upload parts exceed the declared file size.');
        }
        const saved=await client.query(
          `INSERT INTO media_upload_parts(upload_id,part_number,byte_size,checksum_sha256,storage_key,storage_provider)
           VALUES($1,$2,$3,$4,$5,$6)
           ON CONFLICT(upload_id,part_number) DO NOTHING
           RETURNING part_number`,[uploadId,partNumber,info.size,checksum,key,storageProvider]);
        if(!saved.rowCount) {
          const winner=await client.query(
            `SELECT byte_size,checksum_sha256,storage_key FROM media_upload_parts
             WHERE upload_id=$1 AND part_number=$2`,[uploadId,partNumber]);
          if(!winner.rowCount||Number(winner.rows[0].byte_size)!==info.size||String(winner.rows[0].checksum_sha256)!==checksum) {
            throw new ConflictException('Part number already contains different data.');
          }
          keepStoredPart=String(winner.rows[0].storage_key)===key;
        } else keepStoredPart=true;
        await client.query(
          `UPDATE media_uploads SET state='uploading',
             bytes_received=(SELECT COALESCE(sum(byte_size),0) FROM media_upload_parts WHERE upload_id=$1),
             updated_at=now() WHERE id=$1`,[uploadId]);
        return !saved.rowCount;
      });
      transactionCommitted=true;
      if(!keepStoredPart) await this.storage.remove(key,storageProvider).catch(()=>undefined);
      return {uploadId,partNumber,received:true,duplicate:inserted};
    } catch(error) {
      if(!transactionCommitted||!keepStoredPart) await this.storage.remove(key,storageProvider).catch(()=>undefined);
      throw error;
    }
  }

  async receiveUploadPart(userId:string,uploadId:string,partNumber:number,bytes:Buffer,checksumHeader:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) throw new BadRequestException('Invalid upload id.');
    if(!Number.isInteger(partNumber)||partNumber<0||partNumber>10000) throw new BadRequestException('Invalid part number.');
    if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>8*1024*1024) throw new PayloadTooLargeException('Each upload part must be between 1 byte and 8 MB.');
    const checksum=createHash('sha256').update(bytes).digest('hex');
    if(!/^[a-f0-9]{64}$/i.test(checksumHeader)||checksum!==checksumHeader.toLowerCase()) throw new BadRequestException('Part checksum mismatch.');
    const upload=await this.db.query(
      `SELECT u.id,u.state,u.uploader_id,a.size_bytes,a.storage_provider FROM media_uploads u
       JOIN media_assets a ON a.id=u.media_asset_id WHERE u.id=$1 AND u.uploader_id=$2`,[uploadId,userId]);
    if(!upload.rowCount) throw new NotFoundException('Upload not found.');
    if(!['created','uploading'].includes(String(upload.rows[0].state))) throw new ConflictException('Upload is not accepting parts.');
    const key='parts/'+userId+'/'+uploadId+'/'+partNumber+'-'+checksum;
    const existing=await this.db.query(
      `SELECT byte_size,checksum_sha256,storage_key,storage_provider FROM media_upload_parts WHERE upload_id=$1 AND part_number=$2`,[uploadId,partNumber]);
    if(existing.rowCount) {
      if(Number(existing.rows[0].byte_size)!==bytes.length||String(existing.rows[0].checksum_sha256)!==checksum) throw new ConflictException('Part number already contains different data.');
      return {uploadId,partNumber,received:true,duplicate:true};
    }
    const storageProvider=String(upload.rows[0].storage_provider);
    await this.storage.put(key,bytes,storageProvider);
    let keepStoredPart=false;
    let transactionCommitted=false;
    try {
      const inserted=await this.db.transaction(async client=>{
        const locked=await client.query(
          `SELECT u.state,a.size_bytes FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id WHERE u.id=$1 AND u.uploader_id=$2 FOR UPDATE OF u`,[uploadId,userId]);
        if(!locked.rowCount||!['created','uploading'].includes(String(locked.rows[0].state))) throw new ConflictException('Upload is no longer accepting parts.');
        const accumulated=await client.query(
          `SELECT COALESCE(sum(byte_size),0)::bigint total FROM media_upload_parts WHERE upload_id=$1`,[uploadId]);
        if(BigInt(accumulated.rows[0].total)+BigInt(bytes.length)>BigInt(locked.rows[0].size_bytes)) {
          throw new PayloadTooLargeException('Upload parts exceed the declared file size.');
        }
        const saved=await client.query(
          `INSERT INTO media_upload_parts(upload_id,part_number,byte_size,checksum_sha256,storage_key,storage_provider)
           VALUES($1,$2,$3,$4,$5,$6)
           ON CONFLICT(upload_id,part_number) DO NOTHING
           RETURNING part_number`,[uploadId,partNumber,bytes.length,checksum,key,storageProvider]);
        if(!saved.rowCount) {
          const winner=await client.query(
            `SELECT byte_size,checksum_sha256,storage_key FROM media_upload_parts
             WHERE upload_id=$1 AND part_number=$2`,[uploadId,partNumber]);
          if(!winner.rowCount||Number(winner.rows[0].byte_size)!==bytes.length||String(winner.rows[0].checksum_sha256)!==checksum) {
            throw new ConflictException('Part number already contains different data.');
          }
          keepStoredPart=String(winner.rows[0].storage_key)===key;
        } else keepStoredPart=true;
        await client.query(
          `UPDATE media_uploads SET state='uploading',
             bytes_received=(SELECT COALESCE(sum(byte_size),0) FROM media_upload_parts WHERE upload_id=$1),
             updated_at=now() WHERE id=$1`,[uploadId]);
        return !saved.rowCount;
      });
      transactionCommitted=true;
      if(!keepStoredPart) await this.storage.remove(key,storageProvider).catch(()=>undefined);
      return {uploadId,partNumber,received:true,duplicate:inserted};
    } catch(error) {
      if(!transactionCommitted || !keepStoredPart) await this.storage.remove(key,storageProvider).catch(()=>undefined);
      throw error;
    }
  }

  private async enqueueUploadPartCleanup(uploadId:string) {
    await this.db.transaction(async client=>{
      await client.query(
        `INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
         SELECT u.media_asset_id,p.storage_key,p.storage_provider
         FROM media_upload_parts p JOIN media_uploads u ON u.id=p.upload_id
         WHERE p.upload_id=$1
         ON CONFLICT(media_asset_id,storage_key) DO NOTHING`,[uploadId]);
      await client.query(`DELETE FROM media_upload_parts WHERE upload_id=$1`,[uploadId]);
    });
  }

  async completeResumableUpload(userId:string,uploadId:string) {
    if(activeUploadAssemblies>=MAX_CONCURRENT_UPLOAD_ASSEMBLIES) {
      throw new HttpException('Resumable upload assembly is at capacity. Retry shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    activeUploadAssemblies++;
    try {
      return await this.completeResumableUploadInternal(userId,uploadId);
    } finally {
      activeUploadAssemblies=Math.max(0,activeUploadAssemblies-1);
    }
  }

  private async completeResumableUploadInternal(userId:string,uploadId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) {
      throw new BadRequestException('Invalid upload id.');
    }
    const prepared=await this.db.transaction(async client=>{
      const upload=await client.query(
        `SELECT u.state,u.uploader_id,a.size_bytes,a.checksum_sha256,a.storage_provider
         FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
         WHERE u.id=$1 AND u.uploader_id=$2 FOR UPDATE OF u`,[uploadId,userId]);
      if(!upload.rowCount) throw new NotFoundException('Upload not found.');
      if(['uploaded','processing','completed'].includes(String(upload.rows[0].state))) return {alreadyComplete:true,upload:upload.rows[0],parts:[]};
      if(upload.rows[0].state==='assembling') throw new ConflictException('Upload assembly is already in progress.');
      if(!['created','uploading'].includes(String(upload.rows[0].state))) throw new ConflictException('Upload is not available for assembly.');
      await client.query(`UPDATE media_uploads SET state='assembling',updated_at=now() WHERE id=$1`,[uploadId]);
      const parts=await client.query(
        `SELECT part_number,byte_size,checksum_sha256,storage_key,storage_provider FROM media_upload_parts
         WHERE upload_id=$1 ORDER BY part_number ASC`,[uploadId]);
      return {alreadyComplete:false,upload:upload.rows[0],parts:parts.rows};
    });
    if(prepared.alreadyComplete) {
      await this.enqueueUploadPartCleanup(uploadId);
      return this.getUpload(userId,uploadId);
    }
    let stagingDirectory:string|undefined;
    try {
      const parts=prepared.parts;
      if(!parts.length) throw new ConflictException('No upload parts have been received.');
      for(let i=0;i<parts.length;i++) if(Number(parts[i].part_number)!==i) throw new ConflictException('Upload parts are incomplete.');
      const totalExpected=Number(prepared.upload.size_bytes);
      if(!Number.isSafeInteger(totalExpected)||totalExpected<1||totalExpected>MAX_UPLOAD_BYTES) {
        throw new PayloadTooLargeException('Declared upload size is outside the platform limit.');
      }
      stagingDirectory=await mkdtemp(join(tmpdir(),'momentia-assembly-'));
      const stagedFile=join(stagingDirectory,'assembled-media.bin');
      const fullDigest=createHash('sha256');
      let total=0;
      for(let i=0;i<parts.length;i++) {
        const part=parts[i];
        const expectedPartBytes=Number(part.byte_size);
        const opened=await this.storage.openReadStream(String(part.storage_key),expectedPartBytes,String(part.storage_provider));
        if(opened.sizeBytes!==expectedPartBytes) throw new ConflictException('A stored upload part failed integrity verification.');
        const partDigest=createHash('sha256');
        let partBytes=0;
        const verifier=new Transform({
          transform(chunk:Buffer|string,_encoding,callback) {
            const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
            partBytes+=bytes.length;
            total+=bytes.length;
            if(total>totalExpected||total>MAX_UPLOAD_BYTES) {
              callback(new PayloadTooLargeException('Upload parts exceed the declared file size.'));
              return;
            }
            partDigest.update(bytes);
            fullDigest.update(bytes);
            callback(null,bytes);
          },
        });
        await pipeline(
          opened.stream,
          verifier,
          createWriteStream(stagedFile,{flags:i===0?'wx':'a',mode:0o600}),
        );
        if(partBytes!==expectedPartBytes||partDigest.digest('hex')!==String(part.checksum_sha256)) {
          throw new ConflictException('A stored upload part failed integrity verification.');
        }
      }
      if(total!==totalExpected) throw new ConflictException('Received parts do not match the declared file size.');
      if(fullDigest.digest('hex')!==String(prepared.upload.checksum_sha256).toLowerCase()) {
        throw new BadRequestException('Final file checksum mismatch.');
      }
      const result=await this.receiveUploadFile(userId,uploadId,stagedFile,total,true);
      await this.enqueueUploadPartCleanup(uploadId);
      return result;
    } catch(error) {
      await this.db.query(
        `UPDATE media_uploads SET state='uploading',updated_at=now()
         WHERE id=$1 AND uploader_id=$2 AND state='assembling'`,[uploadId,userId],
      ).catch(()=>undefined);
      throw error;
    } finally {
      if(stagingDirectory) await rm(stagingDirectory,{recursive:true,force:true}).catch(()=>undefined);
    }
  }

  async assertUploadOwner(userId:string,uploadId:string):Promise<void> {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) {
      throw new BadRequestException('Invalid upload id.');
    }
    const owned=await this.db.query(
      'SELECT 1 FROM media_uploads WHERE id=$1 AND uploader_id=$2',
      [uploadId,userId],
    );
    if(!owned.rowCount) throw new NotFoundException('Upload not found.');
  }

  async receiveUploadFile(userId:string,uploadId:string,filePath:string,expectedBytes:number,assembling=false) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) {
      throw new BadRequestException('Invalid upload id.');
    }
    const info=await stat(filePath).catch(()=>null);
    if (!info?.isFile() || info.size<1 || info.size>MAX_UPLOAD_BYTES || info.size!==expectedBytes) {
      throw new BadRequestException('Invalid staged upload size.');
    }
    const found=await this.db.query(
      `SELECT u.id,u.state,u.uploader_id,a.id media_asset_id,a.size_bytes,a.checksum_sha256,
              a.storage_key_original,a.storage_provider,u.declared_mime_type
       FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
       WHERE u.id=$1 AND u.uploader_id=$2`,
      [uploadId,userId]);
    if (!found.rowCount) throw new NotFoundException('Upload not found.');
    const row=found.rows[0];
    if (['uploaded','processing','completed'].includes(String(row.state))) return this.getUpload(userId,uploadId);
    if (!['created','uploading',...(assembling?['assembling']:[])].includes(String(row.state))) {
      throw new ConflictException('Upload is not accepting content.');
    }
    if (Number(row.size_bytes)!==info.size) throw new BadRequestException('Uploaded byte count does not match the declared size.');
    const digest=createHash('sha256');
    const prefix:Buffer[]=[];
    let prefixBytes=0;
    for await (const chunk of createReadStream(filePath)) {
      const part=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      digest.update(part);
      if(prefixBytes<16) {
        const take=part.subarray(0,16-prefixBytes);
        prefix.push(take);
        prefixBytes+=take.length;
      }
    }
    const checksum=digest.digest('hex');
    if(checksum!==String(row.checksum_sha256).trim().toLowerCase()) {
      throw new BadRequestException('SHA-256 checksum mismatch.');
    }
    const detectedMime=this.detectMime(Buffer.concat(prefix,prefixBytes));
    if(!detectedMime||detectedMime!==row.declared_mime_type) {
      throw new BadRequestException('File content does not match the declared media type.');
    }
    await this.db.transaction(async client=>{
      const locked=await client.query(
        `SELECT state FROM media_uploads WHERE id=$1 AND uploader_id=$2 FOR UPDATE`,
        [uploadId,userId],
      );
      if(!locked.rowCount) throw new NotFoundException('Upload not found.');
      const currentState=String(locked.rows[0].state);
      if(['uploaded','processing','completed'].includes(currentState)) return;
      if(!['created','uploading',...(assembling?['assembling']:[])].includes(currentState)) {
        throw new ConflictException('Upload state changed while receiving content.');
      }
      await this.storage.putFile(String(row.storage_key_original),filePath,info.size,checksum,String(row.storage_provider));
      await client.query(
        `UPDATE media_uploads SET state='uploaded',bytes_received=$1,updated_at=now()
         WHERE id=$2 AND uploader_id=$3`,
        [info.size,uploadId,userId]);
      await client.query(
        `UPDATE media_assets SET status='quarantined',mime_type_detected=$1 WHERE id=$2 AND owner_id=$3`,
        [row.declared_mime_type,row.media_asset_id,userId]);
      await client.query(
        `INSERT INTO storage_usage_events(user_id,media_asset_id,event_type,bytes_delta,idempotency_key)
         VALUES($1,$2,'uploaded',$3,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
        [userId,row.media_asset_id,info.size,'media-upload:'+uploadId]);
      await client.query(
        `INSERT INTO media_processing_jobs(media_asset_id,job_type)
         VALUES($1,'inspect'),($1,'virus_scan')
         ON CONFLICT(media_asset_id,job_type) DO NOTHING`,
        [row.media_asset_id]);
    });
    return this.getUpload(userId,uploadId);
  }

  async receiveUpload(userId:string,uploadId:string,bytes:Buffer,assembling=false) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) throw new BadRequestException('Invalid upload id.');
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_UPLOAD_BYTES) throw new BadRequestException('Invalid upload body size.');
    const found=await this.db.query(
      `SELECT u.id,u.state,u.bytes_received,u.uploader_id,a.id media_asset_id,a.size_bytes,a.checksum_sha256,a.storage_key_original,a.storage_provider,u.declared_mime_type
       FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id WHERE u.id=$1 AND u.uploader_id=$2`,
      [uploadId,userId]);
    if (!found.rowCount) throw new NotFoundException('Upload not found.');
    const row=found.rows[0];
    if (row.state === 'uploaded' || row.state === 'processing' || row.state === 'completed') return this.getUpload(userId,uploadId);
    if (!['created','uploading',...(assembling?['assembling']:[])].includes(String(row.state))) throw new ConflictException('Upload is not accepting content.');
    if (Number(row.size_bytes) !== bytes.length) throw new BadRequestException('Uploaded byte count does not match the declared size.');
    const checksum=createHash('sha256').update(bytes).digest('hex');
    if (checksum !== String(row.checksum_sha256).trim().toLowerCase()) throw new BadRequestException('SHA-256 checksum mismatch.');
    const detectedMime = this.detectMime(bytes);
    if (!detectedMime || detectedMime !== row.declared_mime_type) {
      throw new BadRequestException('File content does not match the declared media type.');
    }
    await this.db.transaction(async client=>{
      const locked=await client.query(
        `SELECT state FROM media_uploads WHERE id=$1 AND uploader_id=$2 FOR UPDATE`,
        [uploadId,userId],
      );
      if(!locked.rowCount) throw new NotFoundException('Upload not found.');
      const currentState=String(locked.rows[0].state);
      if(['uploaded','processing','completed'].includes(currentState)) return;
      if(!['created','uploading',...(assembling?['assembling']:[])].includes(currentState)) {
        throw new ConflictException('Upload state changed while receiving content.');
      }
      await this.storage.put(String(row.storage_key_original),bytes,String(row.storage_provider));
      await client.query(
        `UPDATE media_uploads SET state='uploaded',bytes_received=$1,updated_at=now()
         WHERE id=$2 AND uploader_id=$3`,
        [bytes.length,uploadId,userId]);
      await client.query(
        `UPDATE media_assets SET status='quarantined',mime_type_detected=$1 WHERE id=$2 AND owner_id=$3`,
        [row.declared_mime_type,row.media_asset_id,userId]);
      await client.query(
        `INSERT INTO storage_usage_events(user_id,media_asset_id,event_type,bytes_delta,idempotency_key)
         VALUES($1,$2,'uploaded',$3,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
        [userId,row.media_asset_id,bytes.length,'media-upload:'+uploadId]);
      await client.query(
        `INSERT INTO media_processing_jobs(media_asset_id,job_type)
         VALUES($1,'inspect'),($1,'virus_scan')
         ON CONFLICT(media_asset_id,job_type) DO NOTHING`,
        [row.media_asset_id]);
    });
    return this.getUpload(userId,uploadId);
  }

  async cancelUpload(userId:string,uploadId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) {
      throw new BadRequestException('Invalid upload id.');
    }
    return this.db.transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const result=await client.query(
        `SELECT u.id,u.state,u.media_asset_id,a.status asset_status,a.storage_provider
         FROM media_uploads u
         JOIN media_assets a ON a.id=u.media_asset_id
         WHERE u.id=$1 AND u.uploader_id=$2
         FOR UPDATE OF u,a`,
        [uploadId,userId],
      );
      if(!result.rowCount) throw new NotFoundException('Upload not found.');
      const upload=result.rows[0];
      if(upload.state==='cancelled') return {cancelled:true,alreadyCancelled:true};
      if(!['created','uploading'].includes(String(upload.state))) {
        throw new ConflictException('Only an upload that has not been received can be cancelled.');
      }
      await client.query(
        `INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
         SELECT $1,p.storage_key,p.storage_provider FROM media_upload_parts p WHERE p.upload_id=$2
         ON CONFLICT(media_asset_id,storage_key) DO NOTHING`,
        [upload.media_asset_id,uploadId],
      );
      await client.query(`DELETE FROM media_upload_parts WHERE upload_id=$1`,[uploadId]);
      await client.query(
        `UPDATE media_uploads SET state='cancelled',updated_at=now()
         WHERE id=$1 AND uploader_id=$2`,
        [uploadId,userId],
      );
      await client.query(
        `UPDATE media_assets SET status='deleted',deleted_at=now()
         WHERE id=$1 AND owner_id=$2 AND status='pending'`,
        [upload.media_asset_id,userId],
      );
      return {cancelled:true,alreadyCancelled:false};
    });
  }

  async getUpload(userId:string,uploadId:string) {
    const r=await this.db.query(
      `SELECT u.id,u.state,u.bytes_received,u.last_error_code,u.created_at,u.updated_at,
              a.id media_asset_id,a.status asset_status,a.moderation_scan_status,a.size_bytes,a.mime_type_detected,a.checksum_sha256,
              COALESCE(parts.received_parts,'[]'::jsonb) received_parts
       FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object(
           'partNumber',p.part_number,'sizeBytes',p.byte_size,'checksumSha256',p.checksum_sha256
         ) ORDER BY p.part_number) received_parts
         FROM media_upload_parts p WHERE p.upload_id=u.id
       ) parts ON true
       WHERE u.id=$1 AND u.uploader_id=$2`,[uploadId,userId]);
    if(!r.rowCount) throw new NotFoundException('Upload not found.');
    return r.rows[0];
  }

  async listMine(userId:string,limit=30) {
    const n=Math.min(Math.max(Number(limit)||30,1),100);
    const r=await this.db.query(
      `SELECT u.id,u.state,u.bytes_received,u.created_at,u.updated_at,
              a.id media_asset_id,a.status asset_status,a.moderation_scan_status,a.size_bytes,
              a.original_filename,a.mime_type_detected,a.checksum_sha256
       FROM media_uploads u JOIN media_assets a ON a.id=u.media_asset_id
       WHERE u.uploader_id=$1 ORDER BY u.created_at DESC LIMIT $2`,[userId,n]);
    return r.rows;
  }


  private async findViewableAssetWithClient(
    client: { query: (sql: string, values?: unknown[]) => Promise<any> },
    userId: string,
    assetId: string,
    options?: { variantType?: string; includeVariants?: boolean },
  ): Promise<Record<string, any>> {
      const result=await client.query(
      `SELECT a.id,a.status,a.owner_id,a.storage_key_original,a.storage_provider,a.mime_type_detected,
              a.original_filename,a.size_bytes,a.width,a.height,a.created_at,
              a.processing_completed_at,a.moderation_scan_status
       FROM media_assets a
       JOIN users asset_owner ON asset_owner.id=a.owner_id AND asset_owner.status='active'
       JOIN users media_viewer ON media_viewer.id=$2 AND media_viewer.status='active'
       WHERE a.id=$1 AND a.status='ready'
         AND (
           a.owner_id=$2
           OR (
             NOT EXISTS (SELECT 1 FROM user_blocks b
               WHERE (b.blocker_id=$2 AND b.blocked_id=a.owner_id)
                  OR (b.blocker_id=a.owner_id AND b.blocked_id=$2))
             AND (
               EXISTS (
                 SELECT 1 FROM posts p JOIN users post_author ON post_author.id=p.author_id AND post_author.status='active'
                 WHERE p.media_asset_id=a.id AND p.status='published'
                   AND NOT EXISTS (SELECT 1 FROM user_blocks b
                     WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id)
                        OR (b.blocker_id=p.author_id AND b.blocked_id=$2))
                   AND (p.author_id=$2 OR p.audience='public'
                     OR (p.audience='followers' AND EXISTS (
                       SELECT 1 FROM user_relationships ur
                       WHERE ur.requester_id=$2 AND ur.target_id=p.author_id AND ur.state='accepted'))
                     OR (p.audience='space' AND EXISTS (SELECT 1 FROM spaces post_space WHERE post_space.id=p.space_id AND post_space.status IN ('active','archived'))
                       AND EXISTS (
                       SELECT 1 FROM space_memberships sm
                       WHERE sm.space_id=p.space_id AND sm.user_id=$2 AND sm.state='active')))
               )
               OR EXISTS (
                 SELECT 1 FROM space_album_items i
                 JOIN users album_adder ON album_adder.id=i.added_by AND album_adder.status='active'
                 JOIN space_albums al ON al.id=i.album_id
                 JOIN spaces album_space ON album_space.id=al.space_id AND album_space.status IN ('active','archived')
                 JOIN space_memberships sm ON sm.space_id=al.space_id AND sm.user_id=$2 AND sm.state='active'
                 WHERE i.media_asset_id=a.id AND i.status='active'
                   AND (al.visibility='members' OR sm.role IN ('owner','admin','moderator'))
                   AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
                     (b.blocker_id=$2 AND b.blocked_id=i.added_by)
                     OR (b.blocker_id=i.added_by AND b.blocked_id=$2))
               )
               OR EXISTS (
                 SELECT 1 FROM timeline_entries te
                 JOIN posts timeline_post ON timeline_post.id=te.post_id
                   AND timeline_post.space_id=te.space_id
                   AND timeline_post.media_asset_id=a.id
                   AND timeline_post.status='published' AND timeline_post.audience='space'
                 JOIN users timeline_author ON timeline_author.id=timeline_post.author_id AND timeline_author.status='active'
                 JOIN spaces timeline_space ON timeline_space.id=te.space_id AND timeline_space.status IN ('active','archived')
                 JOIN space_memberships sm ON sm.space_id=te.space_id AND sm.user_id=$2 AND sm.state='active'
                 WHERE te.post_id IS NOT NULL AND te.media_asset_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
                     (b.blocker_id=$2 AND b.blocked_id=timeline_post.author_id)
                     OR (b.blocker_id=timeline_post.author_id AND b.blocked_id=$2))
               )
               OR EXISTS (
                 SELECT 1 FROM timeline_entries te
                 JOIN spaces timeline_space ON timeline_space.id=te.space_id AND timeline_space.status IN ('active','archived')
                 JOIN space_memberships sm ON sm.space_id=te.space_id AND sm.user_id=$2 AND sm.state='active'
                 WHERE te.media_asset_id=a.id AND te.post_id IS NULL
               )
             )
           )
         )
       LIMIT 1`,[assetId,userId]);
      if(!result.rowCount) throw new NotFoundException('Media asset not found.');
      const asset=result.rows[0] as Record<string,unknown>;
      if(options?.variantType && options.variantType!=='original') {
        const variant=await client.query(
          `SELECT storage_key,mime_type,size_bytes,storage_provider FROM media_variants
           WHERE media_asset_id=$1 AND variant_type=$2`,[assetId,options.variantType]);
        if(!variant.rowCount) throw new NotFoundException('Media variant not found.');
        return {...asset,requested_variant:variant.rows[0]};
      }
      if(options?.includeVariants) {
        const variants=await client.query(
          `SELECT variant_type,mime_type,size_bytes,width,height,created_at
           FROM media_variants WHERE media_asset_id=$1 ORDER BY variant_type`,[assetId]);
        return {...asset,variants:variants.rows};
      }
      return asset;
  }

  private async findViewableAsset(userId:string,assetId:string,options?:{variantType?:string;includeVariants?:boolean}): Promise<Record<string, any>> {
    return this.db.transaction(async client => {
      // Transaction-scoped lock protects metadata-only authorization reads.
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
      return this.findViewableAssetWithClient(client,userId,assetId,options);
    });
  }

  async getAssetContent(userId:string,assetId:string,variantType?:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) throw new BadRequestException('Invalid media asset id.');
    if(variantType!==undefined&&!['original','thumbnail','preview','display','video_poster'].includes(variantType)) throw new BadRequestException('Unsupported media variant.');
    const asset=await this.findViewableAsset(userId,assetId,{variantType});
    let storageKey=String(asset.storage_key_original);
    let mimeType=String(asset.mime_type_detected);
    let filename=String(asset.original_filename??'media');
    let sizeBytes=Number(asset.size_bytes);
    let storageProvider=String(asset.storage_provider);
    if(variantType&&variantType!=='original') {
      const variant=(asset as any).requested_variant;
      storageKey=String(variant.storage_key);
      mimeType=String(variant.mime_type);
      sizeBytes=Number(variant.size_bytes);
      storageProvider=String(variant.storage_provider);
      filename=variantType+'.'+(mimeType==='image/webp'?'webp':'jpg');
    }
    return {storageKey,mimeType,filename,sizeBytes,storageProvider};
  }

  async openAssetContent(userId:string,assetId:string,variantType?:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) throw new BadRequestException('Invalid media asset id.');
    if(variantType!==undefined&&!['original','thumbnail','preview','display','video_poster'].includes(variantType)) throw new BadRequestException('Unsupported media variant.');
    const releasePermit=mediaReadStreamLimiter.acquire();
    let releaseLease:(()=>Promise<void>)|undefined;
    let released=false;
    const releaseAuthorizationLock=async()=>{
      if(released) return;
      released=true;
      try {
        await releaseLease?.();
      } finally {
        releasePermit();
      }
    };
    try {
      const lease=await this.db.acquireAuthorizationReadLock();
      releaseLease=lease.release;
      // Keep the session-level lock and its dedicated pool connection until the
      // HTTP stream ends, closes, or errors; revocations wait for active reads.
      const asset=await this.findViewableAssetWithClient(lease.client,userId,assetId,{variantType});
      let storageKey=String(asset.storage_key_original);
      let mimeType=String(asset.mime_type_detected);
      let filename=String(asset.original_filename??'media');
      let sizeBytes=Number(asset.size_bytes);
      let storageProvider=String(asset.storage_provider);
      if(variantType&&variantType!=='original') {
        const variant=(asset as any).requested_variant;
        storageKey=String(variant.storage_key);
        mimeType=String(variant.mime_type);
        sizeBytes=Number(variant.size_bytes);
        storageProvider=String(variant.storage_provider);
        filename=variantType+'.'+(mimeType==='image/webp'?'webp':'jpg');
      }
      const stored=await this.storage.openReadStream(storageKey,sizeBytes,storageProvider);
      return {
        stream:stored.stream,mimeType,filename,sizeBytes:stored.sizeBytes,
        releaseAuthorizationLock,
      };
    } catch(error) {
      await releaseAuthorizationLock().catch(()=>undefined);
      throw error;
    }
  }

  async getAsset(userId:string,assetId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) throw new BadRequestException('Invalid media asset id.');
    const asset=await this.findViewableAsset(userId,assetId,{includeVariants:true});
    return {
      id:asset.id,
      status:asset.status,
      owner_id:asset.owner_id,
      mime_type_detected:asset.mime_type_detected,
      original_filename:asset.original_filename,
      size_bytes:asset.size_bytes,
      width:asset.width,
      height:asset.height,
      created_at:asset.created_at,
      processing_completed_at:asset.processing_completed_at,
      moderation_scan_status:asset.moderation_scan_status,
      variants:(asset as any).variants,
    };
  }

  async deleteAsset(userId:string,assetId:string) {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) throw new BadRequestException('Invalid media asset id.');
    return this.db.transaction(async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('momentia.sync.authorization', 0))");
      const asset=await client.query(
        `SELECT id,status,size_bytes,storage_key_original,storage_provider FROM media_assets
         WHERE id=$1 AND owner_id=$2 FOR UPDATE`,[assetId,userId]);
      if(!asset.rowCount) throw new NotFoundException('Media asset not found.');
      if(asset.rows[0].status==='deleted') return {deleted:true,alreadyDeleted:true};
      const variants=await client.query(
        `SELECT storage_key,size_bytes,storage_provider FROM media_variants WHERE media_asset_id=$1 FOR UPDATE`,[assetId]);
      const deletionObjects=[{storage_key:asset.rows[0].storage_key_original,storage_provider:asset.rows[0].storage_provider},...variants.rows];
      const deletionValues=deletionObjects.map((_,i)=>`($1,$${i*2+2},$${i*2+3})`).join(',');
      await client.query(
        `INSERT INTO media_storage_deletions(media_asset_id,storage_key,storage_provider)
         VALUES ${deletionValues}
         ON CONFLICT(media_asset_id,storage_key) DO NOTHING`,
        [assetId,...deletionObjects.flatMap(v=>[v.storage_key,v.storage_provider])]);
      await client.query(
        `UPDATE media_processing_jobs SET status='cancelled',locked_at=NULL,locked_by=NULL,updated_at=now()
         WHERE media_asset_id=$1 AND status IN ('pending','processing','failed')`,[assetId]);
      await client.query(
        `UPDATE posts SET status='removed',updated_at=now()
         WHERE media_asset_id=$1 AND author_id=$2 AND status<>'removed'`,[assetId,userId]);
      await client.query(
        `UPDATE space_album_items SET status='removed',removed_at=now()
         WHERE media_asset_id=$1 AND status='active'`,[assetId]);
      await client.query(
        `DELETE FROM timeline_entries WHERE media_asset_id=$1
          OR post_id IN (SELECT id FROM posts WHERE media_asset_id=$1)`,[assetId]);
      await client.query(
        `UPDATE user_profiles SET avatar_media_id=NULL,updated_at=now()
         WHERE user_id=$1 AND avatar_media_id=$2`,[userId,assetId]);
      await client.query(
        `UPDATE media_assets SET status='deleted',deleted_at=now() WHERE id=$1`,[assetId]);
      await client.query(
        `UPDATE media_uploads SET state='cancelled',updated_at=now()
         WHERE media_asset_id=$1 AND state NOT IN ('completed','failed','cancelled')`,[assetId]);
      await client.query(
        `INSERT INTO storage_usage_events(user_id,media_asset_id,event_type,bytes_delta,idempotency_key)
         VALUES($1,$2,'deleted',$3,$4) ON CONFLICT(idempotency_key) DO NOTHING`,
        [userId,assetId,-(Number(asset.rows[0].size_bytes)+variants.rows.reduce((sum,v)=>sum+Number(v.size_bytes),0)),'media-delete:'+assetId]);
      return {deleted:true,queuedStorageObjects:(variants.rowCount ?? 0)+1};
    });
  }

}
