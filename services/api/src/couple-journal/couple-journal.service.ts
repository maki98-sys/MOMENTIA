import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class CoupleJournalService {
 constructor(private readonly db:DatabaseService){}
 private decode(value:unknown,min:number,max:number,label:string):Buffer{
  if(typeof value!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new BadRequestException(label+' must be base64.');
  const b=Buffer.from(value,'base64');
  if(b.toString('base64')!==value||b.length<min||b.length>max) throw new BadRequestException(label+' has an invalid length or encoding.');
  return b;
 }
 private async assertCouple(client:any,spaceId:string,userId:string){
  const entitlement=await client.query(
   `SELECT COALESCE(p.features->>'couple_journal','true')::boolean AS enabled
    FROM subscription_plans p
    LEFT JOIN LATERAL (
      SELECT us.plan_id FROM user_subscriptions us
      WHERE us.user_id=$1 AND us.status IN ('trialing','active','past_due')
        AND (us.current_period_end IS NULL OR us.current_period_end>now())
      ORDER BY CASE us.status WHEN 'active' THEN 0 WHEN 'trialing' THEN 1 ELSE 2 END,
               us.created_at DESC LIMIT 1
    ) s ON s.plan_id=p.id
    WHERE p.id=COALESCE(s.plan_id,(SELECT id FROM subscription_plans WHERE code='free'))`,
   [userId]);
  if(!entitlement.rowCount || entitlement.rows[0].enabled!==true) throw new ConflictException('Couple journal is not included in your current plan.');
  const r=await client.query(
   `SELECT s.id FROM spaces s
    JOIN space_memberships mine ON mine.space_id=s.id AND mine.user_id=$2 AND mine.state='active'
    JOIN users me ON me.id=mine.user_id AND me.status='active'
    WHERE s.id=$1 AND s.type='COUPLE' AND s.status='active'
      AND (SELECT count(*) FROM space_memberships m
           JOIN users member_user ON member_user.id=m.user_id AND member_user.status='active'
           WHERE m.space_id=s.id AND m.state='active')=2
      AND NOT EXISTS (
        SELECT 1 FROM space_memberships other
        JOIN users other_user ON other_user.id=other.user_id AND other_user.status='active'
        JOIN user_blocks b ON
          (b.blocker_id=$2 AND b.blocked_id=other.user_id)
          OR (b.blocker_id=other.user_id AND b.blocked_id=$2)
        WHERE other.space_id=s.id AND other.state='active' AND other.user_id<>$2
      )
    FOR UPDATE OF s`,[spaceId,userId]);
  if(!r.rowCount) throw new NotFoundException('Couple space not found.');
 }
 private async assertJournalKeyVerified(client:any,spaceId:string,keyVersion:number){
  const verification=await client.query(
   `SELECT count(DISTINCT user_id)::int total,count(DISTINCT safety_number)::int safety_numbers
    FROM couple_journal_key_verifications
    WHERE space_id=$1 AND key_version=$2`,[spaceId,keyVersion]);
  if(Number(verification.rows[0]?.total)!==2||Number(verification.rows[0]?.safety_numbers)!==1) {
   throw new ConflictException('Both partners must compare and confirm the same journal safety number before accessing entries.');
  }
 }

 async list(spaceId:string,userId:string,limit=30,deviceId?:string){
  const n=Math.min(Math.max(Number(limit)||30,1),100);
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const r=await client.query(
    `SELECT e.id,e.author_id,e.ciphertext,e.nonce,e.encryption_version,e.key_version,e.created_at,e.updated_at
     FROM couple_journal_entries e
     WHERE e.space_id=$1 AND e.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM couple_journal_key_verifications mine
         WHERE mine.space_id=e.space_id AND mine.user_id=$2 AND mine.key_version=e.key_version
           AND (SELECT count(DISTINCT peer.user_id) FROM couple_journal_key_verifications peer
                WHERE peer.space_id=e.space_id AND peer.key_version=e.key_version
                  AND peer.safety_number=mine.safety_number)=2
       )
       AND (
         EXISTS (SELECT 1 FROM couple_space_key_envelopes envelope
                 WHERE envelope.space_id=e.space_id AND envelope.user_id=$2
                   AND envelope.key_version=e.key_version
                   AND NOT EXISTS (
                     SELECT 1 FROM couple_space_device_key_envelopes modern
                     WHERE modern.space_id=e.space_id AND modern.key_version=e.key_version
                   ))
         OR EXISTS (SELECT 1 FROM couple_space_device_key_envelopes envelope
                    JOIN couple_journal_device_keys device
                      ON device.space_id=envelope.space_id AND device.user_id=envelope.user_id
                     AND device.device_id=envelope.device_id AND device.revoked_at IS NULL
                    WHERE envelope.space_id=e.space_id AND envelope.user_id=$2
                      AND envelope.device_id=$3 AND envelope.key_version=e.key_version)
       )
     ORDER BY e.created_at DESC LIMIT $4`,[spaceId,userId,deviceId??null,n]);
   return r.rows.map(x=>({...x,ciphertext:Buffer.from(x.ciphertext).toString('base64'),nonce:Buffer.from(x.nonce).toString('base64')}));
  });
 }
 async create(spaceId:string,userId:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Encrypted journal payload is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['entryId','ciphertext','nonce','encryptionVersion','keyVersion'].includes(k))) throw new BadRequestException('Unsupported journal fields.');
  const ciphertext=this.decode(v.ciphertext,1,65536,'ciphertext');
  const nonce=this.decode(v.nonce,12,24,'nonce');
  if(v.encryptionVersion!==undefined&&v.encryptionVersion!==1) throw new BadRequestException('Unsupported encryption version.');
  const keyVersion=v.keyVersion===undefined?1:Number(v.keyVersion);
  if(!Number.isSafeInteger(keyVersion)||keyVersion<1||keyVersion>1000000) throw new BadRequestException('Invalid journal key version.');
  const id=v.entryId===undefined?randomUUID():String(v.entryId);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Invalid journal entry identifier.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const envelopes=await client.query(
    `SELECT count(DISTINCT available.user_id)::int total
     FROM (
       SELECT e.user_id FROM couple_space_key_envelopes e
       WHERE e.space_id=$1 AND e.key_version=$2
       UNION
       SELECT e.user_id FROM couple_space_device_key_envelopes e
       JOIN couple_journal_device_keys d
         ON d.space_id=e.space_id AND d.user_id=e.user_id AND d.device_id=e.device_id AND d.revoked_at IS NULL
       WHERE e.space_id=$1 AND e.key_version=$2
     ) available
     JOIN space_memberships m ON m.space_id=$1 AND m.user_id=available.user_id AND m.state='active'`,[spaceId,keyVersion]);
   if(Number(envelopes.rows[0].total)!==2) throw new ConflictException('Both partners must have the same journal key version before creating entries.');
   await this.assertJournalKeyVerified(client,spaceId,keyVersion);
   const staleEntries=await client.query(
    `SELECT count(*)::int pending FROM couple_journal_entries
     WHERE space_id=$1 AND deleted_at IS NULL AND key_version<>$2`,[spaceId,keyVersion]);
   if(Number(staleEntries.rows[0]?.pending??0)>0) {
    throw new ConflictException('All existing journal entries must be re-encrypted by their authors before creating new entries with the rotated key.');
   }
   const r=await client.query(
    `INSERT INTO couple_journal_entries(id,space_id,author_id,ciphertext,nonce,encryption_version,key_version)
     VALUES($1,$2,$3,$4,$5,1,$6)
     RETURNING id,author_id,key_version,created_at,updated_at`,[id,spaceId,userId,ciphertext,nonce,keyVersion]);
   await client.query(
    `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
     VALUES($1,$2,'couple.journal_entry.created','couple_journal_entry',$3,$4::jsonb)`,
    [spaceId,userId,id,JSON.stringify({keyVersion})]);
   return r.rows[0];
  });
 }
 async update(spaceId:string,entryId:string,userId:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Encrypted journal payload is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['ciphertext','nonce','encryptionVersion','keyVersion'].includes(k))) throw new BadRequestException('Unsupported journal fields.');
  const ciphertext=this.decode(v.ciphertext,1,65536,'ciphertext');
  const nonce=this.decode(v.nonce,12,24,'nonce');
  if(v.encryptionVersion!==undefined&&v.encryptionVersion!==1) throw new BadRequestException('Unsupported encryption version.');
  const keyVersion=v.keyVersion===undefined?1:Number(v.keyVersion);
  if(!Number.isSafeInteger(keyVersion)||keyVersion<1||keyVersion>1000000) throw new BadRequestException('Invalid journal key version.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const envelopes=await client.query(
    `SELECT count(DISTINCT available.user_id)::int total
     FROM (
       SELECT e.user_id FROM couple_space_key_envelopes e
       WHERE e.space_id=$1 AND e.key_version=$2
       UNION
       SELECT e.user_id FROM couple_space_device_key_envelopes e
       JOIN couple_journal_device_keys d
         ON d.space_id=e.space_id AND d.user_id=e.user_id AND d.device_id=e.device_id AND d.revoked_at IS NULL
       WHERE e.space_id=$1 AND e.key_version=$2
     ) available
     JOIN space_memberships m ON m.space_id=$1 AND m.user_id=available.user_id AND m.state='active'`,[spaceId,keyVersion]);
   if(Number(envelopes.rows[0].total)!==2) throw new ConflictException('Both partners must have the same journal key version before updating entries.');
   await this.assertJournalKeyVerified(client,spaceId,keyVersion);
   const result=await client.query(
    `UPDATE couple_journal_entries
     SET ciphertext=$4,nonce=$5,encryption_version=1,key_version=$6,updated_at=now()
     WHERE id=$1 AND space_id=$2 AND author_id=$3 AND deleted_at IS NULL
     RETURNING id,author_id,key_version,created_at,updated_at`,
    [entryId,spaceId,userId,ciphertext,nonce,keyVersion]);
   if(!result.rowCount) throw new NotFoundException('Journal entry not found.');
   await client.query(
    `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
     VALUES($1,$2,'couple.journal_entry.updated','couple_journal_entry',$3,$4::jsonb)`,
    [spaceId,userId,entryId,JSON.stringify({keyVersion})]);
   return result.rows[0];
  });
 }

 async remove(spaceId:string,entryId:string,userId:string){
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const r=await client.query(
    `UPDATE couple_journal_entries SET deleted_at=now(),updated_at=now()
     WHERE id=$1 AND space_id=$2 AND author_id=$3 AND deleted_at IS NULL
     RETURNING id`,[entryId,spaceId,userId]);
   if(!r.rowCount) throw new NotFoundException('Journal entry not found.');
   await client.query(
    `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
     VALUES($1,$2,'couple.journal_entry.deleted','couple_journal_entry',$3,'{}'::jsonb)`,
    [spaceId,userId,entryId]);
   return {deleted:true,id:r.rows[0].id};
  });
 }
 async putKeyEnvelope(spaceId:string,userId:string,input:unknown) {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Key envelope is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['keyVersion','algorithm','encryptedKey','nonce'].includes(k))) throw new BadRequestException('Unsupported key envelope fields.');
  const keyVersion=Number(v.keyVersion);
  if(!Number.isSafeInteger(keyVersion)||keyVersion<1||keyVersion>1000000) throw new BadRequestException('Invalid key version.');
  if(!['X25519-HKDF-SHA256-AES256GCM','P256-HKDF-SHA256-AES256GCM'].includes(String(v.algorithm))) throw new BadRequestException('Unsupported key envelope algorithm.');
  const encryptedKey=this.decode(v.encryptedKey,32,4096,'encryptedKey');
  const nonce=this.decode(v.nonce,12,24,'nonce');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `INSERT INTO couple_space_key_envelopes(space_id,user_id,key_version,algorithm,encrypted_key,nonce)
     VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(space_id,user_id,key_version) DO UPDATE SET updated_at=now()
       WHERE couple_space_key_envelopes.algorithm=EXCLUDED.algorithm
         AND couple_space_key_envelopes.encrypted_key=EXCLUDED.encrypted_key
         AND couple_space_key_envelopes.nonce=EXCLUDED.nonce
     RETURNING id,space_id,user_id,key_version,algorithm,created_at,updated_at`,
    [spaceId,userId,keyVersion,v.algorithm,encryptedKey,nonce]);
   if(!result.rowCount) throw new ConflictException('A journal key envelope already exists for this version. Use a new key version to rotate keys.');
   await client.query(
    `INSERT INTO space_audit_events(space_id,actor_id,action,resource_type,resource_id,metadata)
     VALUES($1,$2,'couple.journal_key_envelope.updated','couple_key',$3,$4::jsonb)`,
    [spaceId,userId,result.rows[0].id,JSON.stringify({keyVersion,algorithm:v.algorithm})]);
   return result.rows[0];
  });
 }

 async getKeyEnvelope(spaceId:string,userId:string,keyVersion?:string) {
  const version=keyVersion===undefined?undefined:Number(keyVersion);
  if(version!==undefined&&(!Number.isSafeInteger(version)||version<1||version>1000000)) throw new BadRequestException('Invalid key version.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `SELECT key_version,algorithm,encrypted_key,nonce,created_at,updated_at
     FROM couple_space_key_envelopes
     WHERE space_id=$1 AND user_id=$2 AND ($3::integer IS NULL OR key_version=$3)
     ORDER BY key_version DESC LIMIT 1`,[spaceId,userId,version??null]);
   if(!result.rowCount) return {envelope:null};
   const row=result.rows[0];
   return {envelope:{...row,key_fingerprint:row.key_fingerprint??null,encrypted_key:Buffer.from(row.encrypted_key).toString('base64'),nonce:Buffer.from(row.nonce).toString('base64')}};
  });
 }


 async registerDeviceKey(spaceId:string,userId:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Device public key is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['deviceId','publicKey'].includes(k))) throw new BadRequestException('Unsupported device key fields.');
  const deviceId=String(v.deviceId??'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) throw new BadRequestException('Invalid device identifier.');
  if(typeof v.publicKey!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.publicKey)) throw new BadRequestException('Invalid X25519 public key.');
  const publicKey=Buffer.from(v.publicKey.replace(/-/g,'+').replace(/_/g,'/')+'=', 'base64');
  if(publicKey.length!==32||publicKey.toString('base64url')!==v.publicKey) {
   throw new BadRequestException('Invalid or non-canonical X25519 public key encoding.');
  }
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const existingDevice=await client.query(
    `SELECT 1 FROM couple_journal_device_keys WHERE space_id=$1 AND user_id=$2 AND device_id=$3 AND revoked_at IS NULL`,
    [spaceId,userId,deviceId]);
   if(!existingDevice.rowCount) await client.query('DELETE FROM couple_journal_key_verifications WHERE space_id=$1',[spaceId]);
   const result=await client.query(
    `INSERT INTO couple_journal_device_keys(space_id,user_id,device_id,public_key)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(space_id,user_id,device_id) DO UPDATE SET last_seen_at=now()
       WHERE couple_journal_device_keys.public_key=EXCLUDED.public_key
         AND couple_journal_device_keys.revoked_at IS NULL
     RETURNING device_id,user_id,encode(public_key,'base64') public_key,created_at,last_seen_at`,
    [spaceId,userId,deviceId,publicKey]);
   if(!result.rowCount) throw new ConflictException('This device identity is already registered with a different key. Create a new device identity.');
   return result.rows[0];
  });
 }

 async listDeviceKeys(spaceId:string,userId:string,keyVersion?:string){
  const version=keyVersion===undefined?undefined:Number(keyVersion);
  if(version!==undefined&&(!Number.isSafeInteger(version)||version<1||version>1000000)) throw new BadRequestException('Invalid key version.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `SELECT d.device_id,d.user_id,encode(d.public_key,'base64') public_key,d.created_at,d.last_seen_at,
            EXISTS (SELECT 1 FROM couple_space_device_key_envelopes e
                    WHERE e.space_id=d.space_id AND e.user_id=d.user_id AND e.device_id=d.device_id
                      AND ($2::integer IS NULL OR e.key_version=$2)) has_envelope
     FROM couple_journal_device_keys d
     JOIN space_memberships m ON m.space_id=d.space_id AND m.user_id=d.user_id AND m.state='active'
     WHERE d.space_id=$1 AND d.revoked_at IS NULL
     ORDER BY d.created_at ASC`,[spaceId,version??null]);
   return {devices:result.rows};
  });
 }

 async putDeviceKeyEnvelope(spaceId:string,userId:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Device key envelope is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['deviceId','sourceDeviceId','keyOwnerUserId','keyVersion','keyFingerprint','algorithm','encryptedKey','nonce'].includes(k))) throw new BadRequestException('Unsupported device envelope fields.');
  const deviceId=String(v.deviceId??'');
  const sourceDeviceId=v.sourceDeviceId===undefined?undefined:String(v.sourceDeviceId);
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if(!uuid.test(deviceId)||(sourceDeviceId!==undefined&&!uuid.test(sourceDeviceId))) throw new BadRequestException('Invalid device identifier.');
  const keyVersion=Number(v.keyVersion);
  if(!Number.isSafeInteger(keyVersion)||keyVersion<1||keyVersion>1000000) throw new BadRequestException('Invalid key version.');
  const keyOwnerUserId=String(v.keyOwnerUserId??'');
  if(!uuid.test(keyOwnerUserId)) throw new BadRequestException('Invalid key owner identifier.');
  const keyFingerprint=v.keyFingerprint===undefined?undefined:String(v.keyFingerprint);
  if(keyVersion>1 && (!keyFingerprint || !/^[0-9a-f]{64}$/.test(keyFingerprint))) {
   throw new BadRequestException('A SHA-256 key fingerprint is required for rotated journal keys.');
  }
  if(keyFingerprint!==undefined && (!/^[0-9a-f]{64}$/.test(keyFingerprint) || keyVersion<=1)) {
   throw new BadRequestException('Invalid journal key fingerprint.');
  }
  if(v.algorithm!=='X25519-HKDF-SHA256-AES256GCM') throw new BadRequestException('Unsupported device envelope algorithm.');
  const encryptedKey=this.decode(v.encryptedKey,80,4096,'encryptedKey');
  const nonce=this.decode(v.nonce,12,12,'nonce');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",[`couple-journal-key:${spaceId}:${keyVersion}`]);
   if(keyFingerprint) {
    await client.query(
     `INSERT INTO couple_journal_key_versions(space_id,key_version,key_owner_user_id,key_fingerprint)
      VALUES($1,$2,$3,$4) ON CONFLICT(space_id,key_version) DO NOTHING`,
     [spaceId,keyVersion,keyOwnerUserId,keyFingerprint]);
    const versionRecord=await client.query(
     `SELECT key_owner_user_id,key_fingerprint FROM couple_journal_key_versions
      WHERE space_id=$1 AND key_version=$2 FOR UPDATE`,[spaceId,keyVersion]);
    if(!versionRecord.rowCount || versionRecord.rows[0].key_owner_user_id!==keyOwnerUserId
      || versionRecord.rows[0].key_fingerprint!==keyFingerprint) {
     throw new ConflictException('This journal key version is already bound to different key material. Start a new rotation version.');
    }
   }
   const target=await client.query(
    `SELECT d.user_id FROM couple_journal_device_keys d
     JOIN space_memberships m ON m.space_id=d.space_id AND m.user_id=d.user_id AND m.state='active'
     WHERE d.space_id=$1 AND d.device_id=$2 AND d.revoked_at IS NULL`,[spaceId,deviceId]);
   if(!target.rowCount) throw new NotFoundException('Active journal device not found.');
   if(keyOwnerUserId!==userId){
    if(!sourceDeviceId) throw new BadRequestException('A device holding the content key is required to provision another device.');
    const source=await client.query(
     `SELECT 1 FROM couple_space_device_key_envelopes e
      JOIN couple_journal_device_keys d
        ON d.space_id=e.space_id AND d.user_id=e.user_id AND d.device_id=e.device_id AND d.revoked_at IS NULL
      WHERE e.space_id=$1 AND e.user_id=$2 AND e.device_id=$3 AND e.key_version=$4 AND e.key_owner_user_id=$5`,
     [spaceId,userId,sourceDeviceId,keyVersion,keyOwnerUserId]);
    if(!source.rowCount) throw new ConflictException('This device cannot re-wrap a journal key it does not already hold.');
   }
   const ownerCheck=await client.query(
    `SELECT DISTINCT key_owner_user_id FROM couple_space_device_key_envelopes
     WHERE space_id=$1 AND key_version=$2`,[spaceId,keyVersion]);
   if(ownerCheck.rows.some((row:any)=>row.key_owner_user_id!==keyOwnerUserId)) throw new ConflictException('This key version has already been initialized by the other partner.');
   const result=await client.query(
    `INSERT INTO couple_space_device_key_envelopes(space_id,user_id,key_owner_user_id,device_id,key_version,algorithm,encrypted_key,nonce)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT(space_id,user_id,device_id,key_version) DO UPDATE SET
       key_owner_user_id=EXCLUDED.key_owner_user_id,algorithm=EXCLUDED.algorithm,
       encrypted_key=EXCLUDED.encrypted_key,nonce=EXCLUDED.nonce,updated_at=now()
       WHERE couple_space_device_key_envelopes.key_owner_user_id=EXCLUDED.key_owner_user_id
         AND couple_space_device_key_envelopes.encrypted_key=EXCLUDED.encrypted_key
         AND couple_space_device_key_envelopes.nonce=EXCLUDED.nonce
     RETURNING id,space_id,user_id,key_owner_user_id,device_id,key_version,algorithm,created_at,updated_at`,
    [spaceId,target.rows[0].user_id,keyOwnerUserId,deviceId,keyVersion,v.algorithm,encryptedKey,nonce]);
   if(!result.rowCount) throw new ConflictException('A different key owner already exists for this device and key version.');
   return result.rows[0];
  });
 }

 async getDeviceKeyEnvelope(spaceId:string,userId:string,deviceId:string,keyVersion?:string){
  const version=keyVersion===undefined?undefined:Number(keyVersion);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) throw new BadRequestException('Invalid device identifier.');
  if(version!==undefined&&(!Number.isSafeInteger(version)||version<1||version>1000000)) throw new BadRequestException('Invalid key version.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `SELECT e.key_version,e.key_owner_user_id,e.algorithm,e.encrypted_key,e.nonce,e.created_at,e.updated_at,
            (SELECT key_fingerprint FROM couple_journal_key_versions v
             WHERE v.space_id=e.space_id AND v.key_version=e.key_version) key_fingerprint
     FROM couple_space_device_key_envelopes e
     JOIN couple_journal_device_keys d ON d.space_id=e.space_id AND d.user_id=e.user_id AND d.device_id=e.device_id AND d.revoked_at IS NULL
     WHERE e.space_id=$1 AND e.user_id=$2 AND e.device_id=$3
       AND ($4::integer IS NULL OR e.key_version=$4)
     ORDER BY e.key_version DESC LIMIT 1`,[spaceId,userId,deviceId,version??null]);
   if(!result.rowCount) return {envelope:null};
   const row=result.rows[0];
   return {envelope:{...row,encrypted_key:Buffer.from(row.encrypted_key).toString('base64'),nonce:Buffer.from(row.nonce).toString('base64')}};
  });
 }

 async revokeDeviceKey(spaceId:string,userId:string,deviceId:string){
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `UPDATE couple_journal_device_keys SET revoked_at=now()
     WHERE space_id=$1 AND user_id=$2 AND device_id=$3 AND revoked_at IS NULL
     RETURNING device_id`,[spaceId,userId,deviceId]);
   if(!result.rowCount) throw new NotFoundException('Active journal device not found.');
   await client.query('DELETE FROM couple_journal_key_verifications WHERE space_id=$1',[spaceId]);
   return {revoked:true,deviceId};
  });
 }


 async getDeviceKeyStatus(spaceId:string,userId:string){
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `SELECT
       (SELECT key_version FROM couple_space_device_key_envelopes
        WHERE space_id=$1 ORDER BY key_version DESC LIMIT 1) current_key_version,
       (SELECT key_owner_user_id FROM couple_space_device_key_envelopes
        WHERE space_id=$1 ORDER BY key_version DESC LIMIT 1) key_owner_user_id,
       (SELECT count(*)::int FROM couple_space_device_key_envelopes
        WHERE space_id=$1 AND key_version=(
          SELECT max(key_version) FROM couple_space_device_key_envelopes WHERE space_id=$1
        )) envelope_count,
       (SELECT max(key_version) FROM couple_space_key_envelopes WHERE space_id=$1) legacy_key_version,
       (SELECT key_fingerprint FROM couple_journal_key_versions
        WHERE space_id=$1 AND key_version=(
          SELECT max(key_version) FROM couple_space_device_key_envelopes WHERE space_id=$1
        )) current_key_fingerprint`,
    [spaceId]);
   return {
    currentKeyVersion:result.rows[0].current_key_version===null?null:Number(result.rows[0].current_key_version),
    keyOwnerUserId:result.rows[0].key_owner_user_id,
    envelopeCount:Number(result.rows[0].envelope_count??0),
    legacyKeyVersion:result.rows[0].legacy_key_version===null?null:Number(result.rows[0].legacy_key_version),
    keyFingerprint:result.rows[0].current_key_fingerprint??null,
   };
  });
 }

 async putKeyVerification(spaceId:string,userId:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new BadRequestException('Journal safety-number verification is required.');
  const v=input as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['deviceId','keyVersion','safetyNumber'].includes(k))) throw new BadRequestException('Unsupported verification fields.');
  const deviceId=String(v.deviceId??'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) throw new BadRequestException('Invalid device identifier.');
  const keyVersion=Number(v.keyVersion);
  if(!Number.isSafeInteger(keyVersion)||keyVersion<1||keyVersion>1000000) throw new BadRequestException('Invalid key version.');
  if(typeof v.safetyNumber!=='string'||!/^[0-9a-f]{64}$/.test(v.safetyNumber)) throw new BadRequestException('Invalid journal safety number.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const ownEnvelope=await client.query(
    `SELECT 1 FROM couple_space_device_key_envelopes e
     JOIN couple_journal_device_keys d
       ON d.space_id=e.space_id AND d.user_id=e.user_id AND d.device_id=e.device_id AND d.revoked_at IS NULL
     WHERE e.space_id=$1 AND e.user_id=$2 AND e.device_id=$3 AND e.key_version=$4`,
    [spaceId,userId,deviceId,keyVersion]);
   if(!ownEnvelope.rowCount) throw new ConflictException('This device has no envelope for the requested journal key.');
   const result=await client.query(
    `INSERT INTO couple_journal_key_verifications(space_id,user_id,key_version,safety_number)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(space_id,user_id,key_version) DO UPDATE SET verified_at=now()
       WHERE couple_journal_key_verifications.safety_number=EXCLUDED.safety_number
     RETURNING space_id,user_id,key_version,verified_at`,
    [spaceId,userId,keyVersion,v.safetyNumber]);
   if(!result.rowCount) throw new ConflictException('The safety number does not match the value already confirmed by your partner. Check the devices and compare again.');
   return result.rows[0];
  });
 }

 async getKeyVerificationStatus(spaceId:string,userId:string,keyVersion:string,safetyNumber:string){
  const version=Number(keyVersion);
  if(!Number.isSafeInteger(version)||version<1||version>1000000) throw new BadRequestException('Invalid key version.');
  if(!/^[0-9a-f]{64}$/.test(safetyNumber)) throw new BadRequestException('Invalid journal safety number.');
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const result=await client.query(
    `SELECT count(DISTINCT user_id)::int verified_count,
            bool_or(user_id=$2) current_user_verified
     FROM couple_journal_key_verifications
     WHERE space_id=$1 AND key_version=$3 AND safety_number=$4`,
    [spaceId,userId,version,safetyNumber]);
   return {
    verifiedCount:Number(result.rows[0]?.verified_count??0),
    currentUserVerified:result.rows[0]?.current_user_verified===true,
    verified:Number(result.rows[0]?.verified_count??0)===2,
   };
  });
 }

}
