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
 async list(spaceId:string,userId:string,limit=30){
  const n=Math.min(Math.max(Number(limit)||30,1),100);
  return this.db.transaction(async client=>{
   await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
   await this.assertCouple(client,spaceId,userId);
   const r=await client.query(
    `SELECT e.id,e.author_id,e.ciphertext,e.nonce,e.encryption_version,e.key_version,e.created_at,e.updated_at
     FROM couple_journal_entries e
     WHERE e.space_id=$1 AND e.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM couple_space_key_envelopes envelope
         WHERE envelope.space_id=e.space_id AND envelope.user_id=$2
           AND envelope.key_version=e.key_version
       )
     ORDER BY e.created_at DESC LIMIT $3`,[spaceId,userId,n]);
   return r.rows.map(x=>({...x,ciphertext:Buffer.from(x.ciphertext).toString('base64'),nonce:Buffer.from(x.nonce).toString('base64')}));
  });
 }
 async create(spaceId:string,userId:string,input:unknown){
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
    `SELECT count(DISTINCT e.user_id)::int total
     FROM couple_space_key_envelopes e
     JOIN space_memberships m ON m.space_id=e.space_id AND m.user_id=e.user_id AND m.state='active'
     WHERE e.space_id=$1 AND e.key_version=$2`,[spaceId,keyVersion]);
   if(Number(envelopes.rows[0].total)!==2) throw new ConflictException('Both partners must have the same journal key version before creating entries.');
   const id=randomUUID();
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
    `SELECT count(DISTINCT e.user_id)::int total
     FROM couple_space_key_envelopes e
     JOIN space_memberships m ON m.space_id=e.space_id AND m.user_id=e.user_id AND m.state='active'
     WHERE e.space_id=$1 AND e.key_version=$2`,[spaceId,keyVersion]);
   if(Number(envelopes.rows[0].total)!==2) throw new ConflictException('Both partners must have the same journal key version before updating entries.');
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
   return {envelope:{...row,encrypted_key:Buffer.from(row.encrypted_key).toString('base64'),nonce:Buffer.from(row.nonce).toString('base64')}};
  });
 }

}
