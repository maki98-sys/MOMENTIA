import { createHash } from 'crypto';
import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MediaStorage } from './media-storage.service';

type InventoryObject = { key: string; size: number };

@Injectable()
export class MediaInventoryService {
  constructor(private readonly db: DatabaseService, private readonly storage: MediaStorage) {}

  async listMissingObjects(moderatorId: string, cursor?:string, limit = 100) {
    const moderators=(process.env.MOMENTIA_MODERATOR_USER_IDS||'').split(',').map(value=>value.trim()).filter(Boolean);
    if(!moderators.includes(moderatorId)) throw new ForbiddenException('Platform moderator permission is required.');
    let afterKey:string|null=null;
    if(cursor!==undefined) {
      if(typeof cursor!=='string'||cursor.length>1024||!/^[A-Za-z0-9_-]+$/.test(cursor)) {
        throw new BadRequestException('Invalid media reference cursor.');
      }
      try {
        afterKey=Buffer.from(cursor,'base64url').toString('utf8');
        if(!afterKey||Buffer.from(afterKey,'utf8').toString('base64url')!==cursor||afterKey.includes(String.fromCharCode(0))) {
          throw new Error('Invalid cursor encoding');
        }
      } catch {
        throw new BadRequestException('Invalid media reference cursor.');
      }
    }
    const batch=Math.min(Math.max(Number(limit)||100,1),200);
    const provider=process.env.MEDIA_STORAGE_PROVIDER==='s3'?'s3':'local';
    const references=await this.db.query<{storage_key:string}>(
      `SELECT storage_key FROM (
         SELECT storage_key_original AS storage_key,storage_provider FROM media_assets
         UNION
         SELECT storage_key,storage_provider FROM media_variants
         UNION
         SELECT storage_key,storage_provider FROM media_upload_parts
       ) known_storage
       WHERE storage_key IS NOT NULL AND storage_key<>'' AND storage_provider=$1
         AND ($2::text IS NULL OR storage_key>$2)
       ORDER BY storage_key
       LIMIT $3`,
      [provider,afterKey,batch+1],
    );
    const hasMore=references.rows.length>batch;
    const page=references.rows.slice(0,batch);
    const missing:Array<{fingerprint:string}>=[];
    for(const reference of page) {
      if(!await this.storage.objectExists(reference.storage_key,provider)) {
        missing.push({fingerprint:createHash('sha256').update(reference.storage_key).digest('hex').slice(0,16)});
      }
    }
    return {
      checkedCount:page.length,
      missingCount:missing.length,
      missingReferences:missing,
      nextCursor:hasMore&&page.length?Buffer.from(page[page.length-1].storage_key,'utf8').toString('base64url'):null,
    };
  }

  async listOrphanObjects(moderatorId: string, prefix = '', cursor?: string, limit = 100) {
    const moderators=(process.env.MOMENTIA_MODERATOR_USER_IDS||'').split(',').map(value=>value.trim()).filter(Boolean);
    if(!moderators.includes(moderatorId)) throw new ForbiddenException('Platform moderator permission is required.');
    if(typeof prefix!=='string'||prefix.length>300||prefix.startsWith('/')||prefix.includes('..')||prefix.includes('\\')||prefix.includes(String.fromCharCode(0))) {
      throw new BadRequestException('Invalid media inventory prefix.');
    }
    if(cursor!==undefined&&(typeof cursor!=='string'||cursor.length>2048)) throw new BadRequestException('Invalid media inventory cursor.');
    const batch=Math.min(Math.max(Number(limit)||100,1),500);
    const provider=process.env.MEDIA_STORAGE_PROVIDER==='s3'?'s3':'local';
    const page=await this.storage.listObjects(prefix,cursor,batch,provider);
    const objects=page.objects.filter((item): item is InventoryObject =>
      typeof item.key==='string'&&item.key.length>0&&Number.isSafeInteger(item.size)&&item.size>=0);
    if(!objects.length) return { scannedCount:0, orphanCount:0, orphanObjects:[], nextCursor:page.nextToken??null };

    const keys=objects.map(item=>item.key);
    const known=await this.db.query<{ storage_key: string }>(
      `SELECT storage_key FROM (
         SELECT storage_key_original AS storage_key,storage_provider FROM media_assets
         UNION
         SELECT storage_key,storage_provider FROM media_variants
         UNION
         SELECT storage_key,storage_provider FROM media_upload_parts
       ) known_storage
       WHERE storage_key=ANY($1::text[]) AND storage_provider=$2`,
      [keys,provider],
    );
    const knownKeys=new Set(known.rows.map(row=>row.storage_key));
    const orphans=objects.filter(item=>!knownKeys.has(item.key));
    return {
      scannedCount:objects.length,
      orphanCount:orphans.length,
      // Never return physical keys or provider identifiers from an operations endpoint.
      orphanObjects:orphans.map(item=>({
        fingerprint:createHash('sha256').update(item.key).digest('hex').slice(0,16),
        sizeBytes:item.size,
      })),
      nextCursor:page.nextToken??null,
    };
  }
}
