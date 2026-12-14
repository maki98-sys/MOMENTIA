import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { CoupleJournalService } from './couple-journal.service';
import { DatabaseService } from '../database/database.service';

const empty={rows:[],rowCount:0};
const enabled={rows:[{enabled:true}],rowCount:1};
const couple={rows:[{id:'space'}],rowCount:1};
const cipher=Buffer.alloc(16,7).toString('base64');
const nonce=Buffer.alloc(12,9).toString('base64');

function harness(results:any[]) {
 const clientQuery=jest.fn();
 for(const result of results) clientQuery.mockResolvedValueOnce(result);
 const transaction=jest.fn(async(work:any)=>work({query:clientQuery}));
 return {
  service:new CoupleJournalService({transaction} as unknown as DatabaseService),
  clientQuery,transaction,
 };
}

describe('CoupleJournalService',()=>{
 const service=new CoupleJournalService({} as DatabaseService);

 it('rejects non-base64 encrypted payloads',async()=>{
  await expect(service.create('space','user',{ciphertext:'plain text',nonce})).rejects.toBeInstanceOf(BadRequestException);
 });

 it('rejects malformed nonce lengths',async()=>{
  await expect(service.create('space','user',{ciphertext:cipher,nonce:Buffer.alloc(4).toString('base64')})).rejects.toBeInstanceOf(BadRequestException);
 });

 it.each([
  ['missing object',null],
  ['array payload',[]],
  ['unknown field',{ciphertext:cipher,nonce,extra:'no'}],
  ['unsupported encryption version',{ciphertext:cipher,nonce,encryptionVersion:2}],
  ['zero key version',{ciphertext:cipher,nonce,keyVersion:0}],
  ['non-integer key version',{ciphertext:cipher,nonce,keyVersion:1.5}],
  ['key version above maximum',{ciphertext:cipher,nonce,keyVersion:1000001}],
  ['empty ciphertext',{ciphertext:'',nonce}],
  ['malformed nonce encoding',{ciphertext:cipher,nonce:'%%%'}],
 ])('rejects invalid entry payload: %s',async(_label,input)=>{
  await expect(service.create('space','user',input)).rejects.toBeInstanceOf(BadRequestException);
 });

 it('rejects a couple journal when the active plan excludes the feature',async()=>{
  const h=harness([empty,{rows:[{enabled:false}],rowCount:1}]);
  await expect(h.service.list('space','user')).rejects.toBeInstanceOf(ConflictException);
  expect(h.clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects a space that is not an active two-member couple space',async()=>{
  const h=harness([empty,enabled,empty]);
  await expect(h.service.list('space','user')).rejects.toBeInstanceOf(NotFoundException);
  expect(h.clientQuery.mock.calls[2][0]).toContain("s.type='COUPLE'");
  expect(h.clientQuery.mock.calls[2][0]).toContain('user_blocks');
 });

 it('lists encrypted entries as base64 and clamps the requested limit',async()=>{
  const row={id:'entry',author_id:'user',ciphertext:Buffer.from('secret'),nonce:Buffer.alloc(12),encryption_version:1,key_version:1};
  const h=harness([empty,enabled,couple,{rows:[row],rowCount:1}]);
  await expect(h.service.list('space','user',1000)).resolves.toEqual([
   {...row,ciphertext:row.ciphertext.toString('base64'),nonce:row.nonce.toString('base64')},
  ]);
  expect(h.clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_space_key_envelopes');
  expect(h.clientQuery.mock.calls[3][0]).toContain('envelope.user_id=$2');
  expect(h.clientQuery.mock.calls[3][0]).toContain('NOT EXISTS (');
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_space_device_key_envelopes modern');
  expect(h.clientQuery.mock.calls[3][1]).toEqual(['space','user',null,100]);
 });

 it('clamps a non-positive journal page size to one',async()=>{
  const h=harness([empty,enabled,couple,{rows:[],rowCount:0}]);
  await expect(h.service.list('space','user',-10)).resolves.toEqual([]);
  expect(h.clientQuery.mock.calls[3][1]).toEqual(['space','user',null,1]);
 });

 it('requires both partners to have the requested key envelope before creating an entry',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{total:1}],rowCount:1}]);
  await expect(h.service.create('space','user',{ciphertext:cipher,nonce}))
   .rejects.toBeInstanceOf(ConflictException);
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_space_key_envelopes');
 });

 it('audits encrypted journal entry creation',async()=>{
  const h=harness([
   empty,enabled,couple,{rows:[{total:2}],rowCount:1},{rows:[{total:2,safety_numbers:1}],rowCount:1},
   {rows:[],rowCount:1},{rows:[{id:'entry',author_id:'user',key_version:1}],rowCount:1},empty,
  ]);
  await expect(h.service.create('space','user',{ciphertext:cipher,nonce}))
   .resolves.toMatchObject({id:'entry'});
  expect(h.clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(h.clientQuery.mock.calls[2][0]).toContain("me.status='active'");
  expect(h.clientQuery.mock.calls[2][0]).toContain('user_blocks');
  expect(h.clientQuery.mock.calls[7][0]).toContain('couple.journal_entry.created');
  expect(h.clientQuery.mock.calls[5][0]).toContain('deleted_at IS NULL');
  expect(h.clientQuery.mock.calls[5][1]).toEqual(['space',1]);
 });

 it('updates an entry owned by the caller and writes an audit event',async()=>{
  const h=harness([
   empty,enabled,couple,{rows:[{total:2}],rowCount:1},{rows:[{total:2,safety_numbers:1}],rowCount:1},
   {rows:[{id:'entry',author_id:'user',key_version:2}],rowCount:1},empty,
  ]);
  await expect(h.service.update('space','entry','user',{
   ciphertext:cipher,nonce,keyVersion:2,
  })).resolves.toMatchObject({id:'entry',key_version:2});
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_space_device_key_envelopes');
  expect(h.clientQuery.mock.calls[3][0]).toContain('d.revoked_at IS NULL');
  expect(h.clientQuery.mock.calls[5][0]).toContain('author_id=$3');
  expect(h.clientQuery.mock.calls[6][0]).toContain('couple.journal_entry.updated');
 });

 it('blocks new entries until every existing entry has been migrated to the active key version',async()=>{
  const h=harness([
   empty,enabled,couple,{rows:[{total:2}],rowCount:1},{rows:[{total:2,safety_numbers:1}],rowCount:1},
   {rows:[{pending:1}],rowCount:1},
  ]);
  await expect(h.service.create('space','user',{ciphertext:cipher,nonce,keyVersion:2}))
   .rejects.toBeInstanceOf(ConflictException);
  expect(h.clientQuery.mock.calls[5][0]).toContain('key_version<>$2');
  expect(h.clientQuery.mock.calls[5][0]).toContain('deleted_at IS NULL');
  expect(h.clientQuery.mock.calls[5][1]).toEqual(['space',2]);
 });

 it('rejects updating an entry when both partners have not received the key version',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{total:0}],rowCount:1}]);
  await expect(h.service.update('space','entry','user',{ciphertext:cipher,nonce}))
   .rejects.toBeInstanceOf(ConflictException);
 });

 it('rejects updates to entries not owned by the caller',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{total:2}],rowCount:1},{rows:[{total:2,safety_numbers:1}],rowCount:1},empty]);
  await expect(h.service.update('space','entry','user',{ciphertext:cipher,nonce}))
   .rejects.toBeInstanceOf(NotFoundException);
 });

 it('audits encrypted journal entry deletion',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{id:'entry'}],rowCount:1},empty]);
  await expect(h.service.remove('space','entry','user')).resolves.toEqual({deleted:true,id:'entry'});
  expect(h.clientQuery.mock.calls[4][0]).toContain('couple.journal_entry.deleted');
 });

 it('does not delete an entry that is missing or belongs to another author',async()=>{
  const h=harness([empty,enabled,couple,empty]);
  await expect(h.service.remove('space','entry','user')).rejects.toBeInstanceOf(NotFoundException);
  expect(h.clientQuery).toHaveBeenCalledTimes(4);
 });

 it.each([
  ['unknown field',{keyVersion:1,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:cipher,nonce,extra:true}],
  ['invalid key version',{keyVersion:0,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:cipher,nonce}],
  ['unsupported algorithm',{keyVersion:1,algorithm:'RSA',encryptedKey:cipher,nonce}],
  ['invalid encrypted key',{keyVersion:1,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:'bad key',nonce}],
  ['invalid nonce',{keyVersion:1,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:cipher,nonce:Buffer.alloc(5).toString('base64')}],
 ])('rejects invalid key envelope: %s',async(_label,input)=>{
  await expect(service.putKeyEnvelope('space','user',input)).rejects.toBeInstanceOf(BadRequestException);
 });

 it('stores a partner key envelope and audits the operation',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{id:'envelope',space_id:'space',user_id:'user',key_version:1,algorithm:'X25519-HKDF-SHA256-AES256GCM'}],rowCount:1},empty]);
  await expect(h.service.putKeyEnvelope('space','user',{
   keyVersion:1,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:Buffer.alloc(32,4).toString('base64'),nonce,
  })).resolves.toMatchObject({id:'envelope',key_version:1});
  expect(h.clientQuery.mock.calls[3][0]).toContain('ON CONFLICT(space_id,user_id,key_version)');
  expect(h.clientQuery.mock.calls[4][0]).toContain('couple.journal_key_envelope.updated');
 });

 it('does not overwrite an existing key envelope with different key material',async()=>{
  const h=harness([empty,enabled,couple,empty]);
  await expect(h.service.putKeyEnvelope('space','user',{
   keyVersion:1,algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:Buffer.alloc(32,4).toString('base64'),nonce,
  })).rejects.toBeInstanceOf(ConflictException);
 });

 it('rejects invalid key versions when retrieving an envelope',async()=>{
  await expect(service.getKeyEnvelope('space','user','0')).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.getKeyEnvelope('space','user','1000001')).rejects.toBeInstanceOf(BadRequestException);
 });

 it('returns null when the caller has no key envelope',async()=>{
  const h=harness([empty,enabled,couple,empty]);
  await expect(h.service.getKeyEnvelope('space','user')).resolves.toEqual({envelope:null});
 });

 it('returns the caller key envelope with binary fields encoded as base64',async()=>{
  const row={key_version:2,algorithm:'P256-HKDF-SHA256-AES256GCM',encrypted_key:Buffer.alloc(32,5),nonce:Buffer.alloc(12,6)};
  const h=harness([empty,enabled,couple,{rows:[row],rowCount:1}]);
  await expect(h.service.getKeyEnvelope('space','user','2')).resolves.toEqual({
   envelope:{...row,encrypted_key:row.encrypted_key.toString('base64'),nonce:row.nonce.toString('base64')},
  });
  expect(h.clientQuery.mock.calls[3][1]).toEqual(['space','user',2]);
 });

 it('registers an immutable X25519 public key for the authenticated couple member',async()=>{
  const deviceId='123e4567-e89b-42d3-a456-426614174000';
  const publicKey=Buffer.alloc(32,5).toString('base64url');
  const h=harness([empty,enabled,couple,empty,empty,{rows:[{device_id:deviceId,user_id:'user'}],rowCount:1}]);
  await expect(h.service.registerDeviceKey('space','user',{deviceId,publicKey}))
   .resolves.toMatchObject({device_id:deviceId});
  expect(h.clientQuery.mock.calls[5][0]).toContain('couple_journal_device_keys');
  expect(h.clientQuery.mock.calls[5][0]).toContain('public_key=EXCLUDED.public_key');
 });

 it('rejects malformed couple journal device public keys',async()=>{
  await expect(service.registerDeviceKey('space','user',{deviceId:'not-a-uuid',publicKey:'bad'}))
   .rejects.toBeInstanceOf(BadRequestException);
 });

 it('rejects non-canonical X25519 public-key encodings',async()=>{
  const deviceId='123e4567-e89b-42d3-a456-426614174000';
  const nonCanonical=Buffer.alloc(32).toString('base64url').slice(0,42)+'B';
  await expect(service.registerDeviceKey('space','user',{deviceId,publicKey:nonCanonical}))
   .rejects.toBeInstanceOf(BadRequestException);
 });

 it('returns only active devices belonging to the two active couple members',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{device_id:'device',user_id:'user'}],rowCount:1}]);
  await expect(h.service.listDeviceKeys('space','user')).resolves.toMatchObject({devices:[{device_id:'device'}]});
  expect(h.clientQuery.mock.calls[3][0]).toContain("d.revoked_at IS NULL");
  expect(h.clientQuery.mock.calls[3][0]).toContain("m.state='active'");
 });

 it('revokes only the requesting partner own device and invalidates safety-number confirmations',async()=>{
  const h=harness([
   empty,enabled,couple,
   {rows:[{device_id:'device-own'}],rowCount:1},
   empty,
  ]);
  await expect(h.service.revokeDeviceKey('space','user','device-own')).resolves.toEqual({
   revoked:true,deviceId:'device-own',
  });
  expect(h.clientQuery.mock.calls[3][0]).toContain('space_id=$1 AND user_id=$2 AND device_id=$3');
  expect(h.clientQuery.mock.calls[3][0]).toContain('revoked_at IS NULL');
  expect(h.clientQuery.mock.calls[3][1]).toEqual(['space','user','device-own']);
  expect(h.clientQuery.mock.calls[4][0]).toContain('DELETE FROM couple_journal_key_verifications');
 });

 it('does not allow another partner to initialize a key version on behalf of the owner',async()=>{
  await expect(service.putDeviceKeyEnvelope('space','user',{
   deviceId:'123e4567-e89b-42d3-a456-426614174000',keyOwnerUserId:'other',keyVersion:1,
   algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:Buffer.alloc(80,4).toString('base64'),nonce,
  })).rejects.toBeInstanceOf(BadRequestException);
 });

 it('allows a non-owner with an active source envelope to recover the key onto the partner new device',async()=>{
  const sourceDeviceId='123e4567-e89b-42d3-a456-426614174001';
  const targetDeviceId='123e4567-e89b-42d3-a456-426614174000';
  const fingerprint='a'.repeat(64);
  const h=harness([
   empty,enabled,couple,empty,empty,
   {rows:[{key_owner_user_id:'123e4567-e89b-42d3-a456-426614174002',key_fingerprint:fingerprint}],rowCount:1},
   {rows:[{user_id:'partner'}],rowCount:1},
   {rows:[{ok:1}],rowCount:1},
   empty,
   {rows:[{id:'envelope',device_id:targetDeviceId,user_id:'partner'}],rowCount:1},
  ]);
  await expect(h.service.putDeviceKeyEnvelope('space','user',{
   deviceId:targetDeviceId,sourceDeviceId,keyOwnerUserId:'123e4567-e89b-42d3-a456-426614174002',keyVersion:1,keyFingerprint:fingerprint,
   algorithm:'X25519-HKDF-SHA256-AES256GCM',encryptedKey:Buffer.alloc(80,4).toString('base64'),nonce,
  })).resolves.toMatchObject({device_id:targetDeviceId,user_id:'partner'});
  expect(h.clientQuery.mock.calls[7][0]).toContain('couple_journal_device_keys');
  expect(h.clientQuery.mock.calls[9][1][1]).toBe('partner');
});

it('returns the fingerprint needed to re-provision a historical key version',async()=>{
  const row={
   key_version:2,key_owner_user_id:'owner',algorithm:'X25519-HKDF-SHA256-AES256GCM',
   encrypted_key:Buffer.alloc(80,4),nonce:Buffer.alloc(12,5),key_fingerprint:'a'.repeat(64),
  };
  const h=harness([empty,enabled,couple,{rows:[row],rowCount:1}]);
  await expect(h.service.getDeviceKeyEnvelope('space','user','123e4567-e89b-42d3-a456-426614174000','2'))
   .resolves.toMatchObject({envelope:{
    key_version:2,key_owner_user_id:'owner',key_fingerprint:'a'.repeat(64),
    encrypted_key:row.encrypted_key.toString('base64'),nonce:row.nonce.toString('base64'),
   }});
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_journal_key_versions');
});

it('requires a stable SHA-256 fingerprint for every rotated key version',async()=>{
  const input={
   deviceId:'123e4567-e89b-42d3-a456-426614174000',
   keyOwnerUserId:'123e4567-e89b-42d3-a456-426614174001',
   keyVersion:2,algorithm:'X25519-HKDF-SHA256-AES256GCM',
   encryptedKey:Buffer.alloc(80,4).toString('base64'),nonce,
  };
  await expect(service.putDeviceKeyEnvelope('space','user',{...input,keyVersion:1})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.putDeviceKeyEnvelope('space','user',input)).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.putDeviceKeyEnvelope('space','user',{...input,keyFingerprint:'z'.repeat(64)}))
   .rejects.toBeInstanceOf(BadRequestException);
});

it('does not replace an existing device envelope with different ciphertext or nonce',async()=>{
  const deviceId='123e4567-e89b-42d3-a456-426614174000';
  const ownerId='123e4567-e89b-42d3-a456-426614174001';
  const fingerprint='a'.repeat(64);
  const h=harness([
   empty,enabled,couple,empty,empty,
   {rows:[{key_owner_user_id:ownerId,key_fingerprint:fingerprint}],rowCount:1},
   {rows:[{user_id:ownerId}],rowCount:1},
   empty,
   {rows:[],rowCount:0},
  ]);
  await expect(h.service.putDeviceKeyEnvelope('space',ownerId,{
   deviceId,keyOwnerUserId:ownerId,keyVersion:1,keyFingerprint:fingerprint,
   algorithm:'X25519-HKDF-SHA256-AES256GCM',
   encryptedKey:Buffer.alloc(80,4).toString('base64'),nonce,
  })).rejects.toBeInstanceOf(ConflictException);
  expect(h.clientQuery.mock.calls[8][0]).toContain('encrypted_key=EXCLUDED.encrypted_key');
  expect(h.clientQuery.mock.calls[8][0]).toContain('nonce=EXCLUDED.nonce');
});

it('reports the current device key version without exposing key material',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{current_key_version:1,key_owner_user_id:'user',envelope_count:2,legacy_key_version:null}],rowCount:1}]);
  await expect(h.service.getDeviceKeyStatus('space','user')).resolves.toEqual({
   currentKeyVersion:1,keyOwnerUserId:'user',envelopeCount:2,legacyKeyVersion:null,keyFingerprint:null,
  });
  expect(h.clientQuery.mock.calls[3][0]).not.toContain('encrypted_key');
  expect(h.clientQuery.mock.calls[3][0]).toContain('couple_journal_key_versions');
 });


 it('requires both partners to confirm the same safety number before reading or writing',async()=>{
  const h=harness([empty,enabled,couple,{rows:[{total:1,safety_numbers:1}],rowCount:1}]);
  await expect(h.service.create('space','user',{ciphertext:cipher,nonce}))
   .rejects.toBeInstanceOf(ConflictException);
 });

 it('stores a safety-number confirmation only for a device holding the content-key envelope',async()=>{
  const deviceId='123e4567-e89b-42d3-a456-426614174000';
  const safetyNumber='a'.repeat(64);
  const h=harness([empty,enabled,couple,{rows:[{ok:1}],rowCount:1},{rows:[{space_id:'space',user_id:'user',key_version:1}],rowCount:1}]);
  await expect(h.service.putKeyVerification('space','user',{deviceId,keyVersion:1,safetyNumber}))
   .resolves.toMatchObject({key_version:1});
  expect(h.clientQuery.mock.calls[4][0]).toContain('couple_journal_key_verifications');
 });

 it('rejects malformed safety numbers and key versions',async()=>{
  await expect(service.putKeyVerification('space','user',{
   deviceId:'123e4567-e89b-42d3-a456-426614174000',keyVersion:1,safetyNumber:'bad',
  })).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.getKeyVerificationStatus('space','user','0','a'.repeat(64)))
   .rejects.toBeInstanceOf(BadRequestException);
 });

});
