import { BadRequestException, ConflictException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { createHash } from 'crypto';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { MediaService } from './media.service';
import { DatabaseService } from '../database/database.service';
import { LocalMediaStorage } from './media-storage.service';

describe('MediaService',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const service=new MediaService({query,transaction} as unknown as DatabaseService, new LocalMediaStorage());
 beforeEach(()=>{query.mockReset();transaction.mockReset();});
 it('requires idempotency key',async()=>{
  await expect(service.createUpload('u',{fileName:'photo.jpg',sizeBytes:100,checksumSha256:'a'.repeat(64)},'')).rejects.toBeInstanceOf(BadRequestException);
 });
 it('rejects unsafe names and oversized files',async()=>{
  await expect(service.createUpload('u',{fileName:'../photo.jpg',sizeBytes:100,checksumSha256:'a'.repeat(64)},'key')).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.createUpload('u',{fileName:'photo.jpg',sizeBytes:50*1024*1024+1,checksumSha256:'a'.repeat(64)},'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('returns HTTP 429 when resumable assembly concurrency is exhausted',async()=>{
  let rejectPending!:(error:Error)=>void;
  const pending=new Promise((_resolve,reject)=>{rejectPending=reject;});
  transaction.mockImplementation(()=>pending);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const first=service.completeResumableUpload('u',uploadId).catch(()=>undefined);
  const second=service.completeResumableUpload('u',uploadId).catch(()=>undefined);
  expect(transaction).toHaveBeenCalledTimes(2);
  await expect(service.completeResumableUpload('u',uploadId)).rejects.toMatchObject({status:429});
  rejectPending(new Error('release test waiters'));
  await Promise.all([first,second]);
 });
 it('resets an interrupted resumable assembly to uploading so the owner can retry',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',uploader_id:'u',size_bytes:10,checksum_sha256:'a'.repeat(64),storage_provider:'local'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:0,rows:[]});
  transaction.mockImplementationOnce(async(operation:(client:unknown)=>Promise<unknown>)=>operation({query:clientQuery}));
  query.mockResolvedValueOnce({rowCount:1,rows:[]});
  await expect(service.completeResumableUpload('u',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(clientQuery.mock.calls[1][0]).toContain("state='assembling'");
  expect(query).toHaveBeenCalledWith(
   expect.stringContaining("SET state='uploading'"),
   [uploadId,'u'],
  );
 });
 it('checks upload ownership before accepting a request body',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  await expect(service.assertUploadOwner('attacker','123e4567-e89b-42d3-a456-426614174000'))
   .rejects.toBeInstanceOf(NotFoundException);
  expect(query).toHaveBeenCalledWith(
   'SELECT 1 FROM media_uploads WHERE id=$1 AND uploader_id=$2',
   ['123e4567-e89b-42d3-a456-426614174000','attacker'],
  );
 });
 it('rejects malformed upload ids before querying storage',async()=>{
  await expect(service.receiveUpload('u','not-a-uuid',Buffer.from('x'))).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();
 });
 it('rejects a missing owned upload',async()=>{
  query.mockResolvedValue({rowCount:0,rows:[]});
  await expect(service.receiveUpload('u','123e4567-e89b-42d3-a456-426614174000',Buffer.from('x'))).rejects.toMatchObject({status:404});
 });
 it('rejects mismatched byte counts before writing a file',async()=>{
  query.mockResolvedValue({rowCount:1,rows:[{id:'123e4567-e89b-42d3-a456-426614174000',state:'created',uploader_id:'u',media_asset_id:'a',size_bytes:2,checksum_sha256:'a'.repeat(64),storage_key_original:'pending/u/a',declared_mime_type:'image/jpeg'}]});
  await expect(service.receiveUpload('u','123e4567-e89b-42d3-a456-426614174000',Buffer.from('x'))).rejects.toBeInstanceOf(BadRequestException);
 });
 it('rejects bytes whose SHA-256 does not match the upload declaration',async()=>{
  query.mockResolvedValue({rowCount:1,rows:[{id:'123e4567-e89b-42d3-a456-426614174000',state:'created',uploader_id:'u',media_asset_id:'a',size_bytes:1,checksum_sha256:'a'.repeat(64),storage_key_original:'pending/u/a',declared_mime_type:'image/jpeg'}]});
  await expect(service.receiveUpload('u','123e4567-e89b-42d3-a456-426614174000',Buffer.from('x'))).rejects.toThrow('SHA-256 checksum mismatch.');
  expect(transaction).not.toHaveBeenCalled();
 });
 it('streams a staged resumable part after validating its checksum and ownership',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-part-stream-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from('part-stream-content');
  const staged=join(root,'part.bin');
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'created',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  transaction.mockImplementation(async(operation:(client:unknown)=>Promise<unknown>)=>{
   const clientQuery=jest.fn()
    .mockResolvedValueOnce({rowCount:1,rows:[{state:'created',size_bytes:100}]})
    .mockResolvedValueOnce({rowCount:1,rows:[{total:0}]})
    .mockResolvedValueOnce({rowCount:1,rows:[{part_number:0}]})
    .mockResolvedValueOnce({rowCount:1,rows:[]});
   return operation({query:clientQuery});
  });
  try {
   const storage=new LocalMediaStorage();
   const putFile=jest.spyOn(storage,'putFile');
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,storage);
   const result=await uploadService.receiveUploadPartFile('u',uploadId,0,staged,bytes.length,createHash('sha256').update(bytes).digest('hex'));
   expect(result).toMatchObject({uploadId,partNumber:0,received:true,duplicate:false});
   const storedKey=String(putFile.mock.calls[0][0]);
   expect(storedKey).toMatch(new RegExp('/0-'+createHash('sha256').update(bytes).digest('hex')+'-[0-9a-f-]+
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged resumable parts with a mismatched checksum before database access',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-part-stream-invalid-'));
  const staged=join(root,'part.bin');
  const bytes=Buffer.from('part-stream-content');
  await writeFile(staged,bytes);
  try {
   await expect(service.receiveUploadPartFile('u','123e4567-e89b-42d3-a456-426614174000',0,staged,bytes.length,'0'.repeat(64)))
    .rejects.toThrow('Part checksum mismatch.');
   expect(query).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   await rm(root,{recursive:true,force:true});
  }
 });
 it('returns an idempotent result when the same upload part is submitted twice',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('same-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/u/'+uploadId+'/0-'+checksum,storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .resolves.toMatchObject({uploadId,partNumber:0,received:true,duplicate:true});
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects a different payload for an already occupied upload part number',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('replacement-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:4,checksum_sha256:'0'.repeat(64),storage_key:'parts/u/'+uploadId+'/0-old',storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('does not let another account upload a part into someone else\'s upload',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('private-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  await expect(service.receiveUploadPart('attacker','123e4567-e89b-42d3-a456-426614174000',0,bytes,checksum))
   .rejects.toBeInstanceOf(NotFoundException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects an upload part with an invalid checksum before database or storage writes',async()=>{
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('part-data');
  await expect(service.receiveUploadPart('owner','123e4567-e89b-42d3-a456-426614174000',0,bytes,'0'.repeat(64)))
   .rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('persists matching bytes and keeps the asset quarantined',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-1',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-1',declared_mime_type:'image/jpeg',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-1',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async (operation:(client:unknown)=>Promise<unknown>) =>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUpload('u',uploadId,bytes);
   const stored=await readFile(join(root,'pending','u','asset-1'));
   expect(stored).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(transaction).toHaveBeenCalledTimes(1);
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('streams a staged upload, verifies checksum and quarantines the asset',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-stream',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-stream',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async(operation:(client:unknown)=>Promise<unknown>)=>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUploadFile('u',uploadId,staged,bytes.length);
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(await readFile(join(root,'pending/u/asset-stream'))).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged upload checksum mismatch before writing to media storage',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-invalid-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream-invalid',
   size_bytes:bytes.length,checksum_sha256:'0'.repeat(64),
   storage_key_original:'pending/u/asset-stream-invalid',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  const storage=new LocalMediaStorage();
  const putFile=jest.spyOn(storage,'putFile');
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,storage);
   await expect(uploadService.receiveUploadFile('u',uploadId,staged,bytes.length)).rejects.toThrow('SHA-256 checksum mismatch.');
   expect(putFile).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('requires a SHA-256 checksum',async()=>{
  await expect(service.createUpload('u',{fileName:'photo.jpg',sizeBytes:100,checksumSha256:'bad'},'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('does not expose shared media owned by suspended accounts',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  await expect((service as any).findViewableAsset('viewer-1','asset-1')).rejects.toBeInstanceOf(NotFoundException);
  expect(query.mock.calls[0][0]).toContain("asset_owner.status='active'");
  expect(query.mock.calls[0][0]).toContain("media_viewer.status='active'");
  expect(query.mock.calls[0][0]).toContain("post_author.status='active'");
  expect(query.mock.calls[0][0]).toContain("album_adder.status='active'");
  expect(query.mock.calls[0][0]).toContain('b.blocked_id=i.added_by');
  expect(query.mock.calls[0][0]).toContain("timeline_post.audience='space'");
  expect(query.mock.calls[0][0]).toContain("timeline_post.status='published'");
  expect(query.mock.calls[0][0]).toContain("album_space.status IN ('active','archived')");
 });

});


describe('MediaService upload metadata, quota and library lifecycle',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const assetId='223e4567-e89b-42d3-a456-426614174000';
 const valid={
  fileName:'moment.jpg',mimeType:'image/jpeg',sizeBytes:10,
  checksumSha256:'a'.repeat(64),capturedAt:'2026-11-29T12:00:00.000Z',
  capturedTimezone:'America/Guayaquil',gpsConsent:true,
 };
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
  return clientQuery;
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['null payload',null],
  ['array payload',[]],
  ['unsupported property',{...valid,unexpected:true}],
  ['blank file name',{...valid,fileName:'  '}],
  ['overlong file name',{...valid,fileName:'x'.repeat(256)}],
  ['unsupported mime type',{...valid,mimeType:'text/plain'}],
  ['unsafe integer size',{...valid,sizeBytes:Number.MAX_SAFE_INTEGER+1}],
  ['invalid capture date',{...valid,capturedAt:'yesterday-ish'}],
  ['oversized timezone',{...valid,capturedTimezone:'x'.repeat(65)}],
  ['non-boolean GPS consent',{...valid,gpsConsent:'yes'}],
 ])('rejects invalid upload metadata (%s)',async(_label,input)=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',input,'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('returns the prior upload when the same idempotency key and fingerprint are replayed',async()=>{
  const prior={upload_id:uploadId,state:'created'};
  const clientQuery=runTransaction([row(),row([prior])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  const input={...valid,capturedAt:undefined,capturedTimezone:undefined,gpsConsent:false};
  const expected=await media.createUpload('owner',input,'idem-1');
  expect(expected).toEqual(prior);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects reusing an idempotency key for a different upload request',async()=>{
  runTransaction([row(),row([{request_fingerprint:'different'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-1')).rejects.toMatchObject({status:409});
 });

 it('creates a pending asset and records metadata when the free storage quota permits it',async()=>{
  const clientQuery=runTransaction([
   row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'100',used_bytes:'20'}]),
   row([{id:assetId,status:'pending',size_bytes:10,created_at:'now'}]),
   row(),row([{id:uploadId,state:'created',created_at:'now'}]),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-2')).resolves.toMatchObject({
   id:uploadId,state:'created',media_asset_id:assetId,asset_status:'pending',size_bytes:10,
  });
  expect(clientQuery.mock.calls[0][1]).toEqual(['owner:idem-2']);
  expect(clientQuery.mock.calls[1][0]).toContain('media_uploads');
  expect(clientQuery.mock.calls[3][0]).toContain('storage_quota_bytes');
  expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO media_assets');
  expect(clientQuery.mock.calls[5][1]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/),valid.capturedAt,valid.capturedTimezone,true]);
  expect(clientQuery.mock.calls[6][0]).toContain('request_fingerprint');
 });

 it('fails closed when storage plans are missing',async()=>{
  runTransaction([row(),row(),row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-3')).rejects.toMatchObject({status:503});
 });

 it('enforces the plan upload-size ceiling and total storage quota',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'5',used_bytes:'0'}])]);
  await expect(media.createUpload('owner',valid,'idem-4')).rejects.toMatchObject({status:413});
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'10',max_upload_bytes:'100',used_bytes:'5'}])]);
  await expect(media.createUpload('owner',valid,'idem-5')).rejects.toMatchObject({status:413});
 });

 it('rejects an upload key longer than the supported idempotency limit',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'x'.repeat(129))).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('cancels an owned pending upload and queues its part objects for deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:uploadId,state:'uploading',media_asset_id:assetId,asset_status:'pending',storage_provider:'local'}]),
   row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:false});
  expect(clientQuery.mock.calls[3][0]).toContain('DELETE FROM media_upload_parts');
  expect(clientQuery.mock.calls[4][0]).toContain("state='cancelled'");
  expect(clientQuery.mock.calls[5][0]).toContain("status='deleted'");
 });

 it('returns an idempotent result for an already cancelled upload',async()=>{
  const clientQuery=runTransaction([row(),row([{state:'cancelled'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects cancellation of received uploads and uploads owned by another user',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row([{state:'uploaded'}])]);
  await expect(media.cancelUpload('owner',uploadId)).rejects.toMatchObject({status:409});
  runTransaction([row(),row()]);
  await expect(media.cancelUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
  await expect(media.cancelUpload('owner','bad-id')).rejects.toBeInstanceOf(BadRequestException);
 });

 it('retrieves one upload and returns a bounded list of the caller uploads',async()=>{
  const upload={id:uploadId,state:'uploading',received_parts:[{partNumber:0}]};
  query.mockResolvedValueOnce(row([upload])).mockResolvedValueOnce(row([upload]));
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('owner',uploadId)).resolves.toEqual(upload);
  await expect(media.listMine('owner',1000)).resolves.toEqual([upload]);
  expect(query.mock.calls[1][1]).toEqual(['owner',100]);
 });

 it('does not disclose an upload that is not owned by the caller',async()=>{
  query.mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
 });

 it('returns an idempotent result when an asset is already deleted',async()=>{
  const clientQuery=runTransaction([row(),row([{status:'deleted'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,alreadyDeleted:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('queues original and variant objects and detaches all references on asset deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:assetId,status:'ready',size_bytes:100,storage_key_original:'original/key',storage_provider:'s3'}]),
   row([{storage_key:'variants/thumb.webp',size_bytes:20,storage_provider:'s3'}]),
   row(),row(),row(),row(),row(),row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,queuedStorageObjects:2});
  expect(clientQuery.mock.calls[3][0]).toContain('media_storage_deletions');
  expect(clientQuery.mock.calls[4][0]).toContain('media_processing_jobs');
  expect(clientQuery.mock.calls[5][0]).toContain('UPDATE posts');
  expect(clientQuery.mock.calls[6][0]).toContain('space_album_items');
  expect(clientQuery.mock.calls[7][0]).toContain('DELETE FROM timeline_entries');
  expect(clientQuery.mock.calls[8][0]).toContain('user_profiles');
  expect(clientQuery.mock.calls[9][0]).toContain("status='deleted'");
  expect(clientQuery.mock.calls[11][0]).toContain('storage_usage_events');
 });

 it('rejects deletion of assets that are not owned by the caller',async()=>{
  runTransaction([row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('attacker',assetId)).rejects.toMatchObject({status:404});
  await expect(media.deleteAsset('owner','not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
 });
});


describe('MediaService upload edge contracts',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const bytes=Buffer.from('edge-contract-part');
 const checksum=createHash('sha256').update(bytes).digest('hex');
 const storage=new LocalMediaStorage();
 const media=new MediaService({query,transaction} as unknown as DatabaseService,storage);
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  return clientQuery;
 };
 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['JPEG',Buffer.from([0xff,0xd8,0xff,0x00]),'image/jpeg'],
  ['PNG',Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),'image/png'],
  ['WebP',Buffer.from('RIFFxxxxWEBP'),'image/webp'],
  ['HEIC',Buffer.from('xxxxftypheic'),'image/heic'],
  ['HEIF sequence',Buffer.from('xxxxftypmsf1'),'image/heif'],
  ['QuickTime',Buffer.from('xxxxftypqt  '),'video/quicktime'],
  ['MP4',Buffer.from('xxxxftypisom'),'video/mp4'],
  ['unknown',Buffer.from('not-media'),null],
 ])('detects the content signature for %s',(_label,signature,expected)=>{
  expect((media as any).detectMime(signature)).toBe(expected);
 });

 it('rejects part uploads once the parent upload has left the receiving states',async()=>{
  query.mockResolvedValueOnce(row([{state:'assembling',size_bytes:100,storage_provider:'local'}]));
  const put=jest.spyOn(storage,'put');
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
  put.mockRestore();
 });

 it('removes a stored part when its transaction discovers the upload is no longer accepting parts',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockImplementationOnce(async(work:any)=>work({query:jest.fn().mockResolvedValueOnce(row([{state:'assembling',size_bytes:100}]))}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),bytes,'local');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects a part when the accumulated bytes would exceed the declared upload size and removes its object',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length}]))
   .mockResolvedValueOnce(row([{total:String(bytes.length)}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(PayloadTooLargeException);
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('returns a duplicate when a concurrent transaction inserted the identical part first',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:100}]))
   .mockResolvedValueOnce(row([{total:0}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/0-'+checksum}]))
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .resolves.toEqual({uploadId,partNumber:0,received:true,duplicate:true});
  expect(remove).toHaveBeenCalledWith(expect.stringMatching(new RegExp('/0-'+checksum+'-[0-9a-f-]+,async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toThrow('database unavailable');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects an assembly request with a malformed upload id before opening a transaction',async()=>{
  await expect(media.completeResumableUpload('owner','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('rejects assembly when the owned upload has no received parts and restores its state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(clientQuery.mock.calls[1][0]).toContain("state='assembling'");
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });

 it('rejects an assembly with a missing part number and restores the upload state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{part_number:1,byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/1-'+checksum,storage_provider:'local'}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });
});


describe('MediaService asset read contracts',()=>{
 const assetId='123e4567-e89b-42d3-a456-426614174000';
 const asset={
  id:assetId,status:'ready',owner_id:'owner',
  storage_key_original:'original/asset.jpg',storage_provider:'s3',
  mime_type_detected:'image/jpeg',original_filename:'memory.jpg',size_bytes:4096,
  width:1920,height:1080,created_at:'2026-11-29T00:00:00.000Z',
  processing_completed_at:'2026-11-29T00:01:00.000Z',moderation_scan_status:'clean',
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 it('returns original asset metadata for an authorized viewer',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const storage={openReadStream:jest.fn()};
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,storage as any);
  await expect(media.getAssetContent('viewer',assetId)).resolves.toEqual({
   storageKey:'original/asset.jpg',mimeType:'image/jpeg',filename:'memory.jpg',
   sizeBytes:4096,storageProvider:'s3',
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("a.status='ready'");
 });

 it('returns a requested variant with a safe derived filename',async()=>{
  const query=jest.fn()
   .mockResolvedValueOnce(row([asset]))
   .mockResolvedValueOnce(row([{storage_key:'variants/preview.webp',mime_type:'image/webp',size_bytes:512,storage_provider:'s3'}]));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer',assetId,'preview')).resolves.toEqual({
   storageKey:'variants/preview.webp',mimeType:'image/webp',filename:'preview.webp',
   sizeBytes:512,storageProvider:'s3',
  });
  expect(query.mock.calls[1][1]).toEqual([assetId,'preview']);
 });

 it('rejects unsupported or missing variants without exposing storage details',async()=>{
  const query=jest.fn();
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  await expect(media.getAssetContent('viewer',assetId,'raw')).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();

  query.mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row());
  await expect(media.getAssetContent('viewer',assetId,'thumbnail')).rejects.toBeInstanceOf(NotFoundException);
 });

 it('opens the authorized original stream using its exact storage provider and size',async()=>{
  const stream={marker:'readable-stream'};
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const openReadStream=jest.fn().mockResolvedValueOnce({stream,sizeBytes:4096});
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream} as any);
  await expect(media.openAssetContent('viewer',assetId)).resolves.toEqual({
   stream,mimeType:'image/jpeg',filename:'memory.jpg',sizeBytes:4096,
  });
  expect(openReadStream).toHaveBeenCalledWith('original/asset.jpg',4096,'s3');
 });

 it('returns asset details together with the available variant metadata',async()=>{
  const variants=[{variant_type:'thumbnail',mime_type:'image/webp',size_bytes:256,width:160,height:90}];
  const query=jest.fn().mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row(variants));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).resolves.toMatchObject({...asset,variants});
  expect(query.mock.calls[1][0]).toContain('FROM media_variants');
  expect(query.mock.calls[1][1]).toEqual([assetId]);
 });

 it('does not return media that the viewer is not authorized to access',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).rejects.toBeInstanceOf(NotFoundException);
  expect(query).toHaveBeenCalledTimes(1);
 });
});
));
   expect(await readFile(join(root,storedKey))).toEqual(bytes);
   putFile.mockRestore();
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged resumable parts with a mismatched checksum before database access',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-part-stream-invalid-'));
  const staged=join(root,'part.bin');
  const bytes=Buffer.from('part-stream-content');
  await writeFile(staged,bytes);
  try {
   await expect(service.receiveUploadPartFile('u','123e4567-e89b-42d3-a456-426614174000',0,staged,bytes.length,'0'.repeat(64)))
    .rejects.toThrow('Part checksum mismatch.');
   expect(query).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   await rm(root,{recursive:true,force:true});
  }
 });
 it('returns an idempotent result when the same upload part is submitted twice',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('same-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/u/'+uploadId+'/0-'+checksum,storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .resolves.toMatchObject({uploadId,partNumber:0,received:true,duplicate:true});
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects a different payload for an already occupied upload part number',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('replacement-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:4,checksum_sha256:'0'.repeat(64),storage_key:'parts/u/'+uploadId+'/0-old',storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('does not let another account upload a part into someone else\'s upload',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('private-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  await expect(service.receiveUploadPart('attacker','123e4567-e89b-42d3-a456-426614174000',0,bytes,checksum))
   .rejects.toBeInstanceOf(NotFoundException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects an upload part with an invalid checksum before database or storage writes',async()=>{
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('part-data');
  await expect(service.receiveUploadPart('owner','123e4567-e89b-42d3-a456-426614174000',0,bytes,'0'.repeat(64)))
   .rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('persists matching bytes and keeps the asset quarantined',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-1',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-1',declared_mime_type:'image/jpeg',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-1',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async (operation:(client:unknown)=>Promise<unknown>) =>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUpload('u',uploadId,bytes);
   const stored=await readFile(join(root,'pending','u','asset-1'));
   expect(stored).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(transaction).toHaveBeenCalledTimes(1);
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('streams a staged upload, verifies checksum and quarantines the asset',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-stream',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-stream',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async(operation:(client:unknown)=>Promise<unknown>)=>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUploadFile('u',uploadId,staged,bytes.length);
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(await readFile(join(root,'pending/u/asset-stream'))).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged upload checksum mismatch before writing to media storage',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-invalid-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream-invalid',
   size_bytes:bytes.length,checksum_sha256:'0'.repeat(64),
   storage_key_original:'pending/u/asset-stream-invalid',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  const storage=new LocalMediaStorage();
  const putFile=jest.spyOn(storage,'putFile');
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,storage);
   await expect(uploadService.receiveUploadFile('u',uploadId,staged,bytes.length)).rejects.toThrow('SHA-256 checksum mismatch.');
   expect(putFile).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('requires a SHA-256 checksum',async()=>{
  await expect(service.createUpload('u',{fileName:'photo.jpg',sizeBytes:100,checksumSha256:'bad'},'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('does not expose shared media owned by suspended accounts',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  await expect((service as any).findViewableAsset('viewer-1','asset-1')).rejects.toBeInstanceOf(NotFoundException);
  expect(query.mock.calls[0][0]).toContain("asset_owner.status='active'");
  expect(query.mock.calls[0][0]).toContain("media_viewer.status='active'");
  expect(query.mock.calls[0][0]).toContain("post_author.status='active'");
  expect(query.mock.calls[0][0]).toContain("album_adder.status='active'");
  expect(query.mock.calls[0][0]).toContain('b.blocked_id=i.added_by');
  expect(query.mock.calls[0][0]).toContain("timeline_post.audience='space'");
  expect(query.mock.calls[0][0]).toContain("timeline_post.status='published'");
  expect(query.mock.calls[0][0]).toContain("album_space.status IN ('active','archived')");
 });

});


describe('MediaService upload metadata, quota and library lifecycle',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const assetId='223e4567-e89b-42d3-a456-426614174000';
 const valid={
  fileName:'moment.jpg',mimeType:'image/jpeg',sizeBytes:10,
  checksumSha256:'a'.repeat(64),capturedAt:'2026-11-29T12:00:00.000Z',
  capturedTimezone:'America/Guayaquil',gpsConsent:true,
 };
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
  return clientQuery;
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['null payload',null],
  ['array payload',[]],
  ['unsupported property',{...valid,unexpected:true}],
  ['blank file name',{...valid,fileName:'  '}],
  ['overlong file name',{...valid,fileName:'x'.repeat(256)}],
  ['unsupported mime type',{...valid,mimeType:'text/plain'}],
  ['unsafe integer size',{...valid,sizeBytes:Number.MAX_SAFE_INTEGER+1}],
  ['invalid capture date',{...valid,capturedAt:'yesterday-ish'}],
  ['oversized timezone',{...valid,capturedTimezone:'x'.repeat(65)}],
  ['non-boolean GPS consent',{...valid,gpsConsent:'yes'}],
 ])('rejects invalid upload metadata (%s)',async(_label,input)=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',input,'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('returns the prior upload when the same idempotency key and fingerprint are replayed',async()=>{
  const prior={upload_id:uploadId,state:'created'};
  const clientQuery=runTransaction([row(),row([prior])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  const input={...valid,capturedAt:undefined,capturedTimezone:undefined,gpsConsent:false};
  const expected=await media.createUpload('owner',input,'idem-1');
  expect(expected).toEqual(prior);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects reusing an idempotency key for a different upload request',async()=>{
  runTransaction([row(),row([{request_fingerprint:'different'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-1')).rejects.toMatchObject({status:409});
 });

 it('creates a pending asset and records metadata when the free storage quota permits it',async()=>{
  const clientQuery=runTransaction([
   row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'100',used_bytes:'20'}]),
   row([{id:assetId,status:'pending',size_bytes:10,created_at:'now'}]),
   row(),row([{id:uploadId,state:'created',created_at:'now'}]),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-2')).resolves.toMatchObject({
   id:uploadId,state:'created',media_asset_id:assetId,asset_status:'pending',size_bytes:10,
  });
  expect(clientQuery.mock.calls[0][1]).toEqual(['owner:idem-2']);
  expect(clientQuery.mock.calls[1][0]).toContain('media_uploads');
  expect(clientQuery.mock.calls[3][0]).toContain('storage_quota_bytes');
  expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO media_assets');
  expect(clientQuery.mock.calls[5][1]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/),valid.capturedAt,valid.capturedTimezone,true]);
  expect(clientQuery.mock.calls[6][0]).toContain('request_fingerprint');
 });

 it('fails closed when storage plans are missing',async()=>{
  runTransaction([row(),row(),row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-3')).rejects.toMatchObject({status:503});
 });

 it('enforces the plan upload-size ceiling and total storage quota',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'5',used_bytes:'0'}])]);
  await expect(media.createUpload('owner',valid,'idem-4')).rejects.toMatchObject({status:413});
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'10',max_upload_bytes:'100',used_bytes:'5'}])]);
  await expect(media.createUpload('owner',valid,'idem-5')).rejects.toMatchObject({status:413});
 });

 it('rejects an upload key longer than the supported idempotency limit',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'x'.repeat(129))).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('cancels an owned pending upload and queues its part objects for deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:uploadId,state:'uploading',media_asset_id:assetId,asset_status:'pending',storage_provider:'local'}]),
   row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:false});
  expect(clientQuery.mock.calls[3][0]).toContain('DELETE FROM media_upload_parts');
  expect(clientQuery.mock.calls[4][0]).toContain("state='cancelled'");
  expect(clientQuery.mock.calls[5][0]).toContain("status='deleted'");
 });

 it('returns an idempotent result for an already cancelled upload',async()=>{
  const clientQuery=runTransaction([row(),row([{state:'cancelled'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects cancellation of received uploads and uploads owned by another user',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row([{state:'uploaded'}])]);
  await expect(media.cancelUpload('owner',uploadId)).rejects.toMatchObject({status:409});
  runTransaction([row(),row()]);
  await expect(media.cancelUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
  await expect(media.cancelUpload('owner','bad-id')).rejects.toBeInstanceOf(BadRequestException);
 });

 it('retrieves one upload and returns a bounded list of the caller uploads',async()=>{
  const upload={id:uploadId,state:'uploading',received_parts:[{partNumber:0}]};
  query.mockResolvedValueOnce(row([upload])).mockResolvedValueOnce(row([upload]));
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('owner',uploadId)).resolves.toEqual(upload);
  await expect(media.listMine('owner',1000)).resolves.toEqual([upload]);
  expect(query.mock.calls[1][1]).toEqual(['owner',100]);
 });

 it('does not disclose an upload that is not owned by the caller',async()=>{
  query.mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
 });

 it('returns an idempotent result when an asset is already deleted',async()=>{
  const clientQuery=runTransaction([row(),row([{status:'deleted'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,alreadyDeleted:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('queues original and variant objects and detaches all references on asset deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:assetId,status:'ready',size_bytes:100,storage_key_original:'original/key',storage_provider:'s3'}]),
   row([{storage_key:'variants/thumb.webp',size_bytes:20,storage_provider:'s3'}]),
   row(),row(),row(),row(),row(),row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,queuedStorageObjects:2});
  expect(clientQuery.mock.calls[3][0]).toContain('media_storage_deletions');
  expect(clientQuery.mock.calls[4][0]).toContain('media_processing_jobs');
  expect(clientQuery.mock.calls[5][0]).toContain('UPDATE posts');
  expect(clientQuery.mock.calls[6][0]).toContain('space_album_items');
  expect(clientQuery.mock.calls[7][0]).toContain('DELETE FROM timeline_entries');
  expect(clientQuery.mock.calls[8][0]).toContain('user_profiles');
  expect(clientQuery.mock.calls[9][0]).toContain("status='deleted'");
  expect(clientQuery.mock.calls[11][0]).toContain('storage_usage_events');
 });

 it('rejects deletion of assets that are not owned by the caller',async()=>{
  runTransaction([row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('attacker',assetId)).rejects.toMatchObject({status:404});
  await expect(media.deleteAsset('owner','not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
 });
});


describe('MediaService upload edge contracts',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const bytes=Buffer.from('edge-contract-part');
 const checksum=createHash('sha256').update(bytes).digest('hex');
 const storage=new LocalMediaStorage();
 const media=new MediaService({query,transaction} as unknown as DatabaseService,storage);
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  return clientQuery;
 };
 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['JPEG',Buffer.from([0xff,0xd8,0xff,0x00]),'image/jpeg'],
  ['PNG',Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),'image/png'],
  ['WebP',Buffer.from('RIFFxxxxWEBP'),'image/webp'],
  ['HEIC',Buffer.from('xxxxftypheic'),'image/heic'],
  ['HEIF sequence',Buffer.from('xxxxftypmsf1'),'image/heif'],
  ['QuickTime',Buffer.from('xxxxftypqt  '),'video/quicktime'],
  ['MP4',Buffer.from('xxxxftypisom'),'video/mp4'],
  ['unknown',Buffer.from('not-media'),null],
 ])('detects the content signature for %s',(_label,signature,expected)=>{
  expect((media as any).detectMime(signature)).toBe(expected);
 });

 it('rejects part uploads once the parent upload has left the receiving states',async()=>{
  query.mockResolvedValueOnce(row([{state:'assembling',size_bytes:100,storage_provider:'local'}]));
  const put=jest.spyOn(storage,'put');
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
  put.mockRestore();
 });

 it('removes a stored part when its transaction discovers the upload is no longer accepting parts',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockImplementationOnce(async(work:any)=>work({query:jest.fn().mockResolvedValueOnce(row([{state:'assembling',size_bytes:100}]))}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),bytes,'local');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects a part when the accumulated bytes would exceed the declared upload size and removes its object',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length}]))
   .mockResolvedValueOnce(row([{total:String(bytes.length)}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(PayloadTooLargeException);
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('returns a duplicate when a concurrent transaction inserted the identical part first',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:100}]))
   .mockResolvedValueOnce(row([{total:0}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/0-'+checksum}]))
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .resolves.toEqual({uploadId,partNumber:0,received:true,duplicate:true});
  expect(remove).not.toHaveBeenCalled();
  put.mockRestore();remove.mockRestore();
 });

 it('removes a newly stored part when the database transaction fails',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toThrow('database unavailable');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects an assembly request with a malformed upload id before opening a transaction',async()=>{
  await expect(media.completeResumableUpload('owner','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('rejects assembly when the owned upload has no received parts and restores its state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(clientQuery.mock.calls[1][0]).toContain("state='assembling'");
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });

 it('rejects an assembly with a missing part number and restores the upload state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{part_number:1,byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/1-'+checksum,storage_provider:'local'}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });
});


describe('MediaService asset read contracts',()=>{
 const assetId='123e4567-e89b-42d3-a456-426614174000';
 const asset={
  id:assetId,status:'ready',owner_id:'owner',
  storage_key_original:'original/asset.jpg',storage_provider:'s3',
  mime_type_detected:'image/jpeg',original_filename:'memory.jpg',size_bytes:4096,
  width:1920,height:1080,created_at:'2026-11-29T00:00:00.000Z',
  processing_completed_at:'2026-11-29T00:01:00.000Z',moderation_scan_status:'clean',
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 it('returns original asset metadata for an authorized viewer',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const storage={openReadStream:jest.fn()};
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,storage as any);
  await expect(media.getAssetContent('viewer',assetId)).resolves.toEqual({
   storageKey:'original/asset.jpg',mimeType:'image/jpeg',filename:'memory.jpg',
   sizeBytes:4096,storageProvider:'s3',
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("a.status='ready'");
 });

 it('returns a requested variant with a safe derived filename',async()=>{
  const query=jest.fn()
   .mockResolvedValueOnce(row([asset]))
   .mockResolvedValueOnce(row([{storage_key:'variants/preview.webp',mime_type:'image/webp',size_bytes:512,storage_provider:'s3'}]));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer',assetId,'preview')).resolves.toEqual({
   storageKey:'variants/preview.webp',mimeType:'image/webp',filename:'preview.webp',
   sizeBytes:512,storageProvider:'s3',
  });
  expect(query.mock.calls[1][1]).toEqual([assetId,'preview']);
 });

 it('rejects unsupported or missing variants without exposing storage details',async()=>{
  const query=jest.fn();
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  await expect(media.getAssetContent('viewer',assetId,'raw')).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();

  query.mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row());
  await expect(media.getAssetContent('viewer',assetId,'thumbnail')).rejects.toBeInstanceOf(NotFoundException);
 });

 it('opens the authorized original stream using its exact storage provider and size',async()=>{
  const stream={marker:'readable-stream'};
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const openReadStream=jest.fn().mockResolvedValueOnce({stream,sizeBytes:4096});
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream} as any);
  await expect(media.openAssetContent('viewer',assetId)).resolves.toEqual({
   stream,mimeType:'image/jpeg',filename:'memory.jpg',sizeBytes:4096,
  });
  expect(openReadStream).toHaveBeenCalledWith('original/asset.jpg',4096,'s3');
 });

 it('returns asset details together with the available variant metadata',async()=>{
  const variants=[{variant_type:'thumbnail',mime_type:'image/webp',size_bytes:256,width:160,height:90}];
  const query=jest.fn().mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row(variants));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).resolves.toMatchObject({...asset,variants});
  expect(query.mock.calls[1][0]).toContain('FROM media_variants');
  expect(query.mock.calls[1][1]).toEqual([assetId]);
 });

 it('does not return media that the viewer is not authorized to access',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).rejects.toBeInstanceOf(NotFoundException);
  expect(query).toHaveBeenCalledTimes(1);
 });
});
)),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('removes a newly stored part when the database transaction fails',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toThrow('database unavailable');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects an assembly request with a malformed upload id before opening a transaction',async()=>{
  await expect(media.completeResumableUpload('owner','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('rejects assembly when the owned upload has no received parts and restores its state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(clientQuery.mock.calls[1][0]).toContain("state='assembling'");
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });

 it('rejects an assembly with a missing part number and restores the upload state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{part_number:1,byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/1-'+checksum,storage_provider:'local'}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });
});


describe('MediaService asset read contracts',()=>{
 const assetId='123e4567-e89b-42d3-a456-426614174000';
 const asset={
  id:assetId,status:'ready',owner_id:'owner',
  storage_key_original:'original/asset.jpg',storage_provider:'s3',
  mime_type_detected:'image/jpeg',original_filename:'memory.jpg',size_bytes:4096,
  width:1920,height:1080,created_at:'2026-11-29T00:00:00.000Z',
  processing_completed_at:'2026-11-29T00:01:00.000Z',moderation_scan_status:'clean',
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 it('returns original asset metadata for an authorized viewer',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const storage={openReadStream:jest.fn()};
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,storage as any);
  await expect(media.getAssetContent('viewer',assetId)).resolves.toEqual({
   storageKey:'original/asset.jpg',mimeType:'image/jpeg',filename:'memory.jpg',
   sizeBytes:4096,storageProvider:'s3',
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("a.status='ready'");
 });

 it('returns a requested variant with a safe derived filename',async()=>{
  const query=jest.fn()
   .mockResolvedValueOnce(row([asset]))
   .mockResolvedValueOnce(row([{storage_key:'variants/preview.webp',mime_type:'image/webp',size_bytes:512,storage_provider:'s3'}]));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer',assetId,'preview')).resolves.toEqual({
   storageKey:'variants/preview.webp',mimeType:'image/webp',filename:'preview.webp',
   sizeBytes:512,storageProvider:'s3',
  });
  expect(query.mock.calls[1][1]).toEqual([assetId,'preview']);
 });

 it('rejects unsupported or missing variants without exposing storage details',async()=>{
  const query=jest.fn();
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  await expect(media.getAssetContent('viewer',assetId,'raw')).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();

  query.mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row());
  await expect(media.getAssetContent('viewer',assetId,'thumbnail')).rejects.toBeInstanceOf(NotFoundException);
 });

 it('opens the authorized original stream using its exact storage provider and size',async()=>{
  const stream={marker:'readable-stream'};
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const openReadStream=jest.fn().mockResolvedValueOnce({stream,sizeBytes:4096});
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream} as any);
  await expect(media.openAssetContent('viewer',assetId)).resolves.toEqual({
   stream,mimeType:'image/jpeg',filename:'memory.jpg',sizeBytes:4096,
  });
  expect(openReadStream).toHaveBeenCalledWith('original/asset.jpg',4096,'s3');
 });

 it('returns asset details together with the available variant metadata',async()=>{
  const variants=[{variant_type:'thumbnail',mime_type:'image/webp',size_bytes:256,width:160,height:90}];
  const query=jest.fn().mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row(variants));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).resolves.toMatchObject({...asset,variants});
  expect(query.mock.calls[1][0]).toContain('FROM media_variants');
  expect(query.mock.calls[1][1]).toEqual([assetId]);
 });

 it('does not return media that the viewer is not authorized to access',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).rejects.toBeInstanceOf(NotFoundException);
  expect(query).toHaveBeenCalledTimes(1);
 });
});
));
   expect(await readFile(join(root,storedKey))).toEqual(bytes);
   putFile.mockRestore();
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged resumable parts with a mismatched checksum before database access',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-part-stream-invalid-'));
  const staged=join(root,'part.bin');
  const bytes=Buffer.from('part-stream-content');
  await writeFile(staged,bytes);
  try {
   await expect(service.receiveUploadPartFile('u','123e4567-e89b-42d3-a456-426614174000',0,staged,bytes.length,'0'.repeat(64)))
    .rejects.toThrow('Part checksum mismatch.');
   expect(query).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   await rm(root,{recursive:true,force:true});
  }
 });
 it('returns an idempotent result when the same upload part is submitted twice',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('same-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/u/'+uploadId+'/0-'+checksum,storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .resolves.toMatchObject({uploadId,partNumber:0,received:true,duplicate:true});
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects a different payload for an already occupied upload part number',async()=>{
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const bytes=Buffer.from('replacement-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  query.mockResolvedValueOnce({rowCount:1,rows:[{state:'uploading',size_bytes:100,storage_provider:'local'}]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{byte_size:4,checksum_sha256:'0'.repeat(64),storage_key:'parts/u/'+uploadId+'/0-old',storage_provider:'local'}]});
  const put=jest.spyOn(service['storage'],'put');
  await expect(service.receiveUploadPart('u',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('does not let another account upload a part into someone else\'s upload',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('private-part');
  const checksum=createHash('sha256').update(bytes).digest('hex');
  await expect(service.receiveUploadPart('attacker','123e4567-e89b-42d3-a456-426614174000',0,bytes,checksum))
   .rejects.toBeInstanceOf(NotFoundException);
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('rejects an upload part with an invalid checksum before database or storage writes',async()=>{
  const put=jest.spyOn(service['storage'],'put');
  const bytes=Buffer.from('part-data');
  await expect(service.receiveUploadPart('owner','123e4567-e89b-42d3-a456-426614174000',0,bytes,'0'.repeat(64)))
   .rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  put.mockRestore();
 });
 it('persists matching bytes and keeps the asset quarantined',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-1',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-1',declared_mime_type:'image/jpeg',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-1',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async (operation:(client:unknown)=>Promise<unknown>) =>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUpload('u',uploadId,bytes);
   const stored=await readFile(join(root,'pending','u','asset-1'));
   expect(stored).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(transaction).toHaveBeenCalledTimes(1);
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('streams a staged upload, verifies checksum and quarantines the asset',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream',
   size_bytes:bytes.length,checksum_sha256:createHash('sha256').update(bytes).digest('hex'),
   storage_key_original:'pending/u/asset-stream',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  query.mockResolvedValueOnce({rowCount:1,rows:[{id:uploadId,state:'uploaded',media_asset_id:'asset-stream',asset_status:'quarantined'}]});
  const transactionQueries:string[]=[];
  transaction.mockImplementation(async(operation:(client:unknown)=>Promise<unknown>)=>
   operation({query:jest.fn(async(sql:string)=>{
    transactionQueries.push(String(sql));
    if(String(sql).includes('SELECT state FROM media_uploads')) return {rowCount:1,rows:[{state:'created'}]};
    return {rowCount:1,rows:[]};
   })}));
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
   const result=await uploadService.receiveUploadFile('u',uploadId,staged,bytes.length);
   expect(transactionQueries[0]).toContain('FOR UPDATE');
   expect(await readFile(join(root,'pending/u/asset-stream'))).toEqual(bytes);
   expect(result).toMatchObject({state:'uploaded',asset_status:'quarantined'});
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('rejects staged upload checksum mismatch before writing to media storage',async()=>{
  const root=await mkdtemp(join(tmpdir(),'momentia-media-stream-invalid-'));
  const previous=process.env.MEDIA_STORAGE_DIR;
  process.env.MEDIA_STORAGE_DIR=root;
  const bytes=Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x43,0x00]);
  const uploadId='123e4567-e89b-42d3-a456-426614174000';
  const staged=join(root,'incoming.bin');
  await writeFile(staged,bytes);
  query.mockResolvedValueOnce({rowCount:1,rows:[{
   id:uploadId,state:'created',uploader_id:'u',media_asset_id:'asset-stream-invalid',
   size_bytes:bytes.length,checksum_sha256:'0'.repeat(64),
   storage_key_original:'pending/u/asset-stream-invalid',declared_mime_type:'image/jpeg',storage_provider:'local',
  }]});
  const storage=new LocalMediaStorage();
  const putFile=jest.spyOn(storage,'putFile');
  try {
   const uploadService=new MediaService({query,transaction} as unknown as DatabaseService,storage);
   await expect(uploadService.receiveUploadFile('u',uploadId,staged,bytes.length)).rejects.toThrow('SHA-256 checksum mismatch.');
   expect(putFile).not.toHaveBeenCalled();
   expect(transaction).not.toHaveBeenCalled();
  } finally {
   if(previous===undefined) delete process.env.MEDIA_STORAGE_DIR;
   else process.env.MEDIA_STORAGE_DIR=previous;
   await rm(root,{recursive:true,force:true});
  }
 });
 it('requires a SHA-256 checksum',async()=>{
  await expect(service.createUpload('u',{fileName:'photo.jpg',sizeBytes:100,checksumSha256:'bad'},'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('does not expose shared media owned by suspended accounts',async()=>{
  query.mockResolvedValueOnce({rowCount:0,rows:[]});
  await expect((service as any).findViewableAsset('viewer-1','asset-1')).rejects.toBeInstanceOf(NotFoundException);
  expect(query.mock.calls[0][0]).toContain("asset_owner.status='active'");
  expect(query.mock.calls[0][0]).toContain("media_viewer.status='active'");
  expect(query.mock.calls[0][0]).toContain("post_author.status='active'");
  expect(query.mock.calls[0][0]).toContain("album_adder.status='active'");
  expect(query.mock.calls[0][0]).toContain('b.blocked_id=i.added_by');
  expect(query.mock.calls[0][0]).toContain("timeline_post.audience='space'");
  expect(query.mock.calls[0][0]).toContain("timeline_post.status='published'");
  expect(query.mock.calls[0][0]).toContain("album_space.status IN ('active','archived')");
 });

});


describe('MediaService upload metadata, quota and library lifecycle',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const assetId='223e4567-e89b-42d3-a456-426614174000';
 const valid={
  fileName:'moment.jpg',mimeType:'image/jpeg',sizeBytes:10,
  checksumSha256:'a'.repeat(64),capturedAt:'2026-11-29T12:00:00.000Z',
  capturedTimezone:'America/Guayaquil',gpsConsent:true,
 };
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(operation:any)=>operation({query:clientQuery}));
  return clientQuery;
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['null payload',null],
  ['array payload',[]],
  ['unsupported property',{...valid,unexpected:true}],
  ['blank file name',{...valid,fileName:'  '}],
  ['overlong file name',{...valid,fileName:'x'.repeat(256)}],
  ['unsupported mime type',{...valid,mimeType:'text/plain'}],
  ['unsafe integer size',{...valid,sizeBytes:Number.MAX_SAFE_INTEGER+1}],
  ['invalid capture date',{...valid,capturedAt:'yesterday-ish'}],
  ['oversized timezone',{...valid,capturedTimezone:'x'.repeat(65)}],
  ['non-boolean GPS consent',{...valid,gpsConsent:'yes'}],
 ])('rejects invalid upload metadata (%s)',async(_label,input)=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',input,'key')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('returns the prior upload when the same idempotency key and fingerprint are replayed',async()=>{
  const prior={upload_id:uploadId,state:'created'};
  const clientQuery=runTransaction([row(),row([prior])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  const input={...valid,capturedAt:undefined,capturedTimezone:undefined,gpsConsent:false};
  const expected=await media.createUpload('owner',input,'idem-1');
  expect(expected).toEqual(prior);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects reusing an idempotency key for a different upload request',async()=>{
  runTransaction([row(),row([{request_fingerprint:'different'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-1')).rejects.toMatchObject({status:409});
 });

 it('creates a pending asset and records metadata when the free storage quota permits it',async()=>{
  const clientQuery=runTransaction([
   row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'100',used_bytes:'20'}]),
   row([{id:assetId,status:'pending',size_bytes:10,created_at:'now'}]),
   row(),row([{id:uploadId,state:'created',created_at:'now'}]),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-2')).resolves.toMatchObject({
   id:uploadId,state:'created',media_asset_id:assetId,asset_status:'pending',size_bytes:10,
  });
  expect(clientQuery.mock.calls[0][1]).toEqual(['owner:idem-2']);
  expect(clientQuery.mock.calls[1][0]).toContain('media_uploads');
  expect(clientQuery.mock.calls[3][0]).toContain('storage_quota_bytes');
  expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO media_assets');
  expect(clientQuery.mock.calls[5][1]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/),valid.capturedAt,valid.capturedTimezone,true]);
  expect(clientQuery.mock.calls[6][0]).toContain('request_fingerprint');
 });

 it('fails closed when storage plans are missing',async()=>{
  runTransaction([row(),row(),row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'idem-3')).rejects.toMatchObject({status:503});
 });

 it('enforces the plan upload-size ceiling and total storage quota',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'1000',max_upload_bytes:'5',used_bytes:'0'}])]);
  await expect(media.createUpload('owner',valid,'idem-4')).rejects.toMatchObject({status:413});
  runTransaction([row(),row(),row(),row([{storage_quota_bytes:'10',max_upload_bytes:'100',used_bytes:'5'}])]);
  await expect(media.createUpload('owner',valid,'idem-5')).rejects.toMatchObject({status:413});
 });

 it('rejects an upload key longer than the supported idempotency limit',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.createUpload('owner',valid,'x'.repeat(129))).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('cancels an owned pending upload and queues its part objects for deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:uploadId,state:'uploading',media_asset_id:assetId,asset_status:'pending',storage_provider:'local'}]),
   row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:false});
  expect(clientQuery.mock.calls[3][0]).toContain('DELETE FROM media_upload_parts');
  expect(clientQuery.mock.calls[4][0]).toContain("state='cancelled'");
  expect(clientQuery.mock.calls[5][0]).toContain("status='deleted'");
 });

 it('returns an idempotent result for an already cancelled upload',async()=>{
  const clientQuery=runTransaction([row(),row([{state:'cancelled'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.cancelUpload('owner',uploadId)).resolves.toEqual({cancelled:true,alreadyCancelled:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('rejects cancellation of received uploads and uploads owned by another user',async()=>{
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  runTransaction([row(),row([{state:'uploaded'}])]);
  await expect(media.cancelUpload('owner',uploadId)).rejects.toMatchObject({status:409});
  runTransaction([row(),row()]);
  await expect(media.cancelUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
  await expect(media.cancelUpload('owner','bad-id')).rejects.toBeInstanceOf(BadRequestException);
 });

 it('retrieves one upload and returns a bounded list of the caller uploads',async()=>{
  const upload={id:uploadId,state:'uploading',received_parts:[{partNumber:0}]};
  query.mockResolvedValueOnce(row([upload])).mockResolvedValueOnce(row([upload]));
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('owner',uploadId)).resolves.toEqual(upload);
  await expect(media.listMine('owner',1000)).resolves.toEqual([upload]);
  expect(query.mock.calls[1][1]).toEqual(['owner',100]);
 });

 it('does not disclose an upload that is not owned by the caller',async()=>{
  query.mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.getUpload('attacker',uploadId)).rejects.toMatchObject({status:404});
 });

 it('returns an idempotent result when an asset is already deleted',async()=>{
  const clientQuery=runTransaction([row(),row([{status:'deleted'}])]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,alreadyDeleted:true});
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

 it('queues original and variant objects and detaches all references on asset deletion',async()=>{
  const clientQuery=runTransaction([
   row(),row([{id:assetId,status:'ready',size_bytes:100,storage_key_original:'original/key',storage_provider:'s3'}]),
   row([{storage_key:'variants/thumb.webp',size_bytes:20,storage_provider:'s3'}]),
   row(),row(),row(),row(),row(),row(),row(),row(),row(),
  ]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('owner',assetId)).resolves.toEqual({deleted:true,queuedStorageObjects:2});
  expect(clientQuery.mock.calls[3][0]).toContain('media_storage_deletions');
  expect(clientQuery.mock.calls[4][0]).toContain('media_processing_jobs');
  expect(clientQuery.mock.calls[5][0]).toContain('UPDATE posts');
  expect(clientQuery.mock.calls[6][0]).toContain('space_album_items');
  expect(clientQuery.mock.calls[7][0]).toContain('DELETE FROM timeline_entries');
  expect(clientQuery.mock.calls[8][0]).toContain('user_profiles');
  expect(clientQuery.mock.calls[9][0]).toContain("status='deleted'");
  expect(clientQuery.mock.calls[11][0]).toContain('storage_usage_events');
 });

 it('rejects deletion of assets that are not owned by the caller',async()=>{
  runTransaction([row(),row()]);
  const media=new MediaService({query,transaction} as unknown as DatabaseService,new LocalMediaStorage());
  await expect(media.deleteAsset('attacker',assetId)).rejects.toMatchObject({status:404});
  await expect(media.deleteAsset('owner','not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
 });
});


describe('MediaService upload edge contracts',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const uploadId='123e4567-e89b-42d3-a456-426614174000';
 const bytes=Buffer.from('edge-contract-part');
 const checksum=createHash('sha256').update(bytes).digest('hex');
 const storage=new LocalMediaStorage();
 const media=new MediaService({query,transaction} as unknown as DatabaseService,storage);
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});
 const runTransaction=(results:any[])=>{
  const clientQuery=jest.fn();
  for(const result of results) clientQuery.mockResolvedValueOnce(result);
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  return clientQuery;
 };
 beforeEach(()=>{query.mockReset();transaction.mockReset();});

 it.each([
  ['JPEG',Buffer.from([0xff,0xd8,0xff,0x00]),'image/jpeg'],
  ['PNG',Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),'image/png'],
  ['WebP',Buffer.from('RIFFxxxxWEBP'),'image/webp'],
  ['HEIC',Buffer.from('xxxxftypheic'),'image/heic'],
  ['HEIF sequence',Buffer.from('xxxxftypmsf1'),'image/heif'],
  ['QuickTime',Buffer.from('xxxxftypqt  '),'video/quicktime'],
  ['MP4',Buffer.from('xxxxftypisom'),'video/mp4'],
  ['unknown',Buffer.from('not-media'),null],
 ])('detects the content signature for %s',(_label,signature,expected)=>{
  expect((media as any).detectMime(signature)).toBe(expected);
 });

 it('rejects part uploads once the parent upload has left the receiving states',async()=>{
  query.mockResolvedValueOnce(row([{state:'assembling',size_bytes:100,storage_provider:'local'}]));
  const put=jest.spyOn(storage,'put');
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
  put.mockRestore();
 });

 it('removes a stored part when its transaction discovers the upload is no longer accepting parts',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockImplementationOnce(async(work:any)=>work({query:jest.fn().mockResolvedValueOnce(row([{state:'assembling',size_bytes:100}]))}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(ConflictException);
  expect(put).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),bytes,'local');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects a part when the accumulated bytes would exceed the declared upload size and removes its object',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:bytes.length}]))
   .mockResolvedValueOnce(row([{total:String(bytes.length)}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toBeInstanceOf(PayloadTooLargeException);
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('returns a duplicate when a concurrent transaction inserted the identical part first',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',size_bytes:100}]))
   .mockResolvedValueOnce(row([{total:0}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/0-'+checksum}]))
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .resolves.toEqual({uploadId,partNumber:0,received:true,duplicate:true});
  expect(remove).not.toHaveBeenCalled();
  put.mockRestore();remove.mockRestore();
 });

 it('removes a newly stored part when the database transaction fails',async()=>{
  query.mockResolvedValueOnce(row([{state:'uploading',size_bytes:100,storage_provider:'local'}]));
  query.mockResolvedValueOnce(row());
  const put=jest.spyOn(storage,'put').mockResolvedValue(undefined);
  const remove=jest.spyOn(storage,'remove').mockResolvedValue(undefined);
  transaction.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(media.receiveUploadPart('owner',uploadId,0,bytes,checksum))
   .rejects.toThrow('database unavailable');
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/0-'+checksum),'local');
  put.mockRestore();remove.mockRestore();
 });

 it('rejects an assembly request with a malformed upload id before opening a transaction',async()=>{
  await expect(media.completeResumableUpload('owner','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('rejects assembly when the owned upload has no received parts and restores its state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row());
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(clientQuery.mock.calls[1][0]).toContain("state='assembling'");
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });

 it('rejects an assembly with a missing part number and restores the upload state',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce(row([{state:'uploading',uploader_id:'owner',size_bytes:bytes.length,checksum_sha256:checksum,storage_provider:'local'}]))
   .mockResolvedValueOnce(row())
   .mockResolvedValueOnce(row([{part_number:1,byte_size:bytes.length,checksum_sha256:checksum,storage_key:'parts/owner/'+uploadId+'/1-'+checksum,storage_provider:'local'}]));
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  query.mockResolvedValueOnce(row());
  await expect(media.completeResumableUpload('owner',uploadId)).rejects.toBeInstanceOf(ConflictException);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("SET state='uploading'"),[uploadId,'owner']);
 });
});


describe('MediaService asset read contracts',()=>{
 const assetId='123e4567-e89b-42d3-a456-426614174000';
 const asset={
  id:assetId,status:'ready',owner_id:'owner',
  storage_key_original:'original/asset.jpg',storage_provider:'s3',
  mime_type_detected:'image/jpeg',original_filename:'memory.jpg',size_bytes:4096,
  width:1920,height:1080,created_at:'2026-11-29T00:00:00.000Z',
  processing_completed_at:'2026-11-29T00:01:00.000Z',moderation_scan_status:'clean',
 };
 const row=(rows:any[]=[])=>({rows,rowCount:rows.length});

 it('returns original asset metadata for an authorized viewer',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const storage={openReadStream:jest.fn()};
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,storage as any);
  await expect(media.getAssetContent('viewer',assetId)).resolves.toEqual({
   storageKey:'original/asset.jpg',mimeType:'image/jpeg',filename:'memory.jpg',
   sizeBytes:4096,storageProvider:'s3',
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("a.status='ready'");
 });

 it('returns a requested variant with a safe derived filename',async()=>{
  const query=jest.fn()
   .mockResolvedValueOnce(row([asset]))
   .mockResolvedValueOnce(row([{storage_key:'variants/preview.webp',mime_type:'image/webp',size_bytes:512,storage_provider:'s3'}]));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer',assetId,'preview')).resolves.toEqual({
   storageKey:'variants/preview.webp',mimeType:'image/webp',filename:'preview.webp',
   sizeBytes:512,storageProvider:'s3',
  });
  expect(query.mock.calls[1][1]).toEqual([assetId,'preview']);
 });

 it('rejects unsupported or missing variants without exposing storage details',async()=>{
  const query=jest.fn();
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAssetContent('viewer','invalid-id')).rejects.toBeInstanceOf(BadRequestException);
  await expect(media.getAssetContent('viewer',assetId,'raw')).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();

  query.mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row());
  await expect(media.getAssetContent('viewer',assetId,'thumbnail')).rejects.toBeInstanceOf(NotFoundException);
 });

 it('opens the authorized original stream using its exact storage provider and size',async()=>{
  const stream={marker:'readable-stream'};
  const query=jest.fn().mockResolvedValueOnce(row([asset]));
  const openReadStream=jest.fn().mockResolvedValueOnce({stream,sizeBytes:4096});
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream} as any);
  await expect(media.openAssetContent('viewer',assetId)).resolves.toEqual({
   stream,mimeType:'image/jpeg',filename:'memory.jpg',sizeBytes:4096,
  });
  expect(openReadStream).toHaveBeenCalledWith('original/asset.jpg',4096,'s3');
 });

 it('returns asset details together with the available variant metadata',async()=>{
  const variants=[{variant_type:'thumbnail',mime_type:'image/webp',size_bytes:256,width:160,height:90}];
  const query=jest.fn().mockResolvedValueOnce(row([asset])).mockResolvedValueOnce(row(variants));
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).resolves.toMatchObject({...asset,variants});
  expect(query.mock.calls[1][0]).toContain('FROM media_variants');
  expect(query.mock.calls[1][1]).toEqual([assetId]);
 });

 it('does not return media that the viewer is not authorized to access',async()=>{
  const query=jest.fn().mockResolvedValueOnce(row());
  const media=new MediaService({query,transaction:jest.fn()} as unknown as DatabaseService,{openReadStream:jest.fn()} as any);
  await expect(media.getAsset('viewer',assetId)).rejects.toBeInstanceOf(NotFoundException);
  expect(query).toHaveBeenCalledTimes(1);
 });
});
