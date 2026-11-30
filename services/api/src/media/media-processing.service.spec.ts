import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MediaProcessingService } from './media-processing.service';

describe('MediaProcessingService',()=>{
  const query=jest.fn();
  const transaction=jest.fn();
  const service=new MediaProcessingService({query,transaction} as unknown as DatabaseService);
  const previousModerators=process.env.MOMENTIA_MODERATOR_USER_IDS;
  const worker='media-worker-01';
  const jobId='11111111-1111-4111-8111-111111111111';
  const assetId='22222222-2222-4222-8222-222222222222';
  const deletionId='33333333-3333-4333-8333-333333333333';
  const variant={
    variantType:'thumbnail',storageKey:'variants/22222222-2222-4222-8222-222222222222/thumb.webp',mimeType:'image/webp',
    sizeBytes:2048,width:320,height:240,checksumSha256:'a'.repeat(64),
  };

  beforeEach(()=>{query.mockReset();transaction.mockReset();});
  afterAll(()=>{if(previousModerators===undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS; else process.env.MOMENTIA_MODERATOR_USER_IDS=previousModerators;});

  it('rejects invalid worker identifiers before claiming jobs',async()=>{
    await expect(service.claim('x')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('claims a bounded batch with SKIP LOCKED and loads asset metadata',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[{id:jobId}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'virus_scan'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.claim(worker,1000)).resolves.toHaveLength(1);
    expect(clientQuery.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(clientQuery.mock.calls[0][1]).toEqual([50,worker]);
    expect(clientQuery.mock.calls[1][0]).toContain('storage_key_original');
  });

  it('rejects completion from a stale attempt even when worker identity matches',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,scanVerdict:'clean'}))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery.mock.calls[1][0]).toContain('j.attempts=$3');
    expect(clientQuery.mock.calls[1][1]).toEqual([jobId,worker,1]);
  });

  it('records a clean virus scan and schedules the correct variant stage',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'virus_scan',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,scanVerdict:'clean'}))
      .resolves.toMatchObject({jobId,status:'completed',mediaAssetId:assetId,nextStage:'variants'});
    expect(clientQuery.mock.calls[2][0]).toContain('moderation_scan_status');
    expect(clientQuery.mock.calls[3][0]).toContain('VALUES($1,$2)');
    expect(clientQuery.mock.calls[3][1]).toEqual([assetId,'image_variants']);
    expect(clientQuery.mock.calls[4][0]).toContain("status='completed'");
  });

  it('keeps media quarantined and retries when virus scanning is unavailable',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'virus_scan',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'quarantined'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,scanVerdict:'unavailable'}))
      .resolves.toMatchObject({jobId,status:'failed',retryable:true,mediaAssetId:assetId,nextStage:'blocked'});
    expect(clientQuery.mock.calls[2][0]).toContain("moderation_scan_status='unavailable'");
    expect(clientQuery.mock.calls[2][0]).toContain("THEN 'quarantined'");
    expect(clientQuery.mock.calls[3][0]).toContain("last_error_code='SCANNER_UNAVAILABLE'");
    expect(clientQuery.mock.calls[3][0]).toContain("status='failed'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO media_processing_jobs'))).toBe(false);
  });

  it('stops retrying an unavailable scanner after the configured attempt limit',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'virus_scan',attempts:5,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'quarantined'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:5,success:true,scanVerdict:'unavailable'}))
      .resolves.toMatchObject({jobId,status:'failed',retryable:false,nextStage:'blocked'});
    expect(clientQuery.mock.calls[3][0]).toContain("last_error_code='SCANNER_UNAVAILABLE'");
    expect(clientQuery.mock.calls[3][0]).toContain("status='failed'");
  });

  it('rejects a variant result with unsafe storage keys',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[{...variant,storageKey:'variants/../secret'}]}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects a variant key belonging to a different media asset',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[{...variant,storageKey:'variants/33333333-3333-4333-8333-333333333333/thumb.webp'}]}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects variants whose dimensions exceed the processing pixel budget',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[{...variant,width:10000,height:10000}]}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects variants with an output size above the upload ceiling',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[{...variant,sizeBytes:200*1024*1024+1}]}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('rejects duplicate variant types so quota reservation matches the rows that will persist',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing',owner_id:'owner-1'}],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[variant,{...variant,storageKey:variant.storageKey+'-duplicate'}]}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('persists validated variants and schedules finalization',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'s3',asset_status:'processing',owner_id:'owner-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{storage_quota_bytes:'100000',used_bytes:'100'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{used_bytes:'0'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[variant]}))
      .resolves.toMatchObject({status:'completed',nextStage:'continue'});
    expect(clientQuery.mock.calls[2][0]).toContain('pg_advisory_xact_lock');
    expect(clientQuery.mock.calls[3][0]).toContain('storage_quota_bytes');
    expect(clientQuery.mock.calls[4][0]).toContain('sum(size_bytes)');
    expect(clientQuery.mock.calls[5][0]).toContain('INSERT INTO media_variants');
    expect(clientQuery.mock.calls[5][1][8]).toBe('s3');
    expect(clientQuery.mock.calls[6][0]).toContain("'finalize'");
  });

  it('queues generated variants for deletion and fails media when their bytes exceed the owner quota',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'image_variants',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing',owner_id:'owner-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{storage_quota_bytes:'1000',used_bytes:'900'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{used_bytes:'0'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true,variants:[variant]}))
      .resolves.toMatchObject({jobId,status:'failed',retryable:false,reason:'STORAGE_QUOTA_EXCEEDED'});
    expect(clientQuery.mock.calls[5][0]).toContain('INSERT INTO media_storage_deletions');
    expect(clientQuery.mock.calls[6][0]).toContain("status='failed'");
    expect(clientQuery.mock.calls[7][0]).toContain("last_error_code='STORAGE_QUOTA_EXCEEDED'");
    expect(clientQuery.mock.calls.some(call=>String(call[0]).includes('INSERT INTO media_variants'))).toBe(false);
  });

  it('finalizes only scanned media with at least one variant',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:jobId,media_asset_id:assetId,job_type:'finalize',attempts:1,max_attempts:5,mime_type_detected:'image/jpeg',storage_provider:'local',asset_status:'processing'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{status:'processing',moderation_scan_status:'clean'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{total:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.complete(worker,jobId,{attempts:1,success:true}))
      .resolves.toMatchObject({status:'completed',nextStage:'ready'});
    expect(clientQuery.mock.calls[3][0]).toContain('count(*)');
    expect(clientQuery.mock.calls[4][0]).toContain("status='ready'");
    expect(clientQuery.mock.calls[5][0]).toContain("state='completed'");
  });

  it('releases stale processing and deletion leases under the authorization lock',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{media_asset_id:assetId,attempts:5,max_attempts:5}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:deletionId},{id:'44444444-4444-4444-8444-444444444444'}],rowCount:2});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.releaseStaleLocks(10)).resolves.toEqual({released:3});
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(clientQuery.mock.calls[2][0]).toContain("status='failed'");
    expect(clientQuery.mock.calls[3][0]).toContain('media_storage_deletions');
    expect(clientQuery.mock.calls[3][0]).toContain('attempts>=max_attempts');
    expect(clientQuery.mock.calls[3][0]).toContain('dead_lettered_at');
    expect(clientQuery.mock.calls[3][0]).toContain('RETRY_EXHAUSTED:WORKER_LEASE_EXPIRED');
  });

  it('cleans expired uploads without issuing unnecessary part queries',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.cleanupExpiredUploads(1000))
      .resolves.toEqual({expired:0,storageDeletions:[],removedParts:0});
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(clientQuery.mock.calls[1][0]).toContain('media_uploads');
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('queues expired multipart objects for deletion and removes their part records',async()=>{
    const uploadId='44444444-4444-4444-8444-444444444444';
    const partKey='parts/u/'+uploadId+'/0-checksum';
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'deletion-original',media_asset_id:assetId,storage_key:'original/key',storage_provider:'local'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:uploadId}],rowCount:1})
      .mockResolvedValueOnce({rows:[{upload_id:uploadId,storage_key:partKey,storage_provider:'local',media_asset_id:assetId}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
    await expect(service.cleanupExpiredUploads(25)).resolves.toMatchObject({
      expired:1,removedParts:1,storageDeletions:[{id:'deletion-original',storage_key:'original/key'}],
    });
    expect(clientQuery.mock.calls[2][0]).toContain("state='cancelled'");
    expect(clientQuery.mock.calls[3][0]).toContain('media_upload_parts');
    expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO media_storage_deletions');
    expect(clientQuery.mock.calls[4][1][0]).toContain(partKey);
    expect(clientQuery.mock.calls[5][0]).toContain('DELETE FROM media_upload_parts');
    expect(clientQuery.mock.calls[5][1]).toEqual([[uploadId]]);
  });

  it('limits deletion claims to the requested media owner',async()=>{
    const ownerId='55555555-5555-4555-8555-555555555555';
    query.mockResolvedValueOnce({rows:[{id:deletionId,media_asset_id:assetId,storage_key:'owned/key',storage_provider:'local',attempts:1}],rowCount:1});
    await expect(service.claimDeletions(worker,7,ownerId)).resolves.toHaveLength(1);
    expect(query.mock.calls[0][0]).toContain('a.owner_id=$3');
    expect(query.mock.calls[0][1]).toEqual([7,worker,ownerId]);
  });

  it('rejects completion from a stale storage-deletion attempt',async()=>{
    query.mockResolvedValueOnce({rows:[],rowCount:0});
    await expect(service.completeDeletion(worker,deletionId,{attempts:1,success:true}))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(query.mock.calls[0][0]).toContain('AND attempts=$3');
    expect(query.mock.calls[0][1]).toEqual([deletionId,worker,1,'completed',null]);
  });

  it('claims and completes storage deletion tasks for the owning worker',async()=>{
    query.mockResolvedValueOnce({rows:[{id:deletionId,media_asset_id:assetId,storage_key:'original/key',storage_provider:'s3',attempts:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:deletionId,status:'completed',media_asset_id:assetId}],rowCount:1});
    await expect(service.claimDeletions(worker,1000)).resolves.toHaveLength(1);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF d SKIP LOCKED');
    expect(query.mock.calls[0][0]).toContain('d.attempts<d.max_attempts');
    expect(query.mock.calls[0][0]).toContain('d.dead_lettered_at IS NULL');
    await expect(service.completeDeletion(worker,deletionId,{attempts:1,success:true}))
      .resolves.toMatchObject({id:deletionId,status:'completed'});
    expect(query.mock.calls[1][1]).toEqual([deletionId,worker,1,'completed',null]);
  });


  it('dead-letters a storage deletion after its bounded retry budget is exhausted',async()=>{
    query.mockResolvedValueOnce({
      rows:[{id:deletionId,status:'failed',media_asset_id:assetId,dead_lettered_at:'2026-11-22T00:00:00.000Z'}],
      rowCount:1,
    });
    await expect(service.completeDeletion(worker,deletionId,{attempts:1,success:false,errorCode:'S3_UNAVAILABLE'}))
      .resolves.toMatchObject({id:deletionId,status:'failed',dead_lettered_at:expect.any(String)});
    expect(query.mock.calls[0][0]).toContain('attempts>=max_attempts');
    expect(query.mock.calls[0][0]).toContain('dead_lettered_at');
    expect(query.mock.calls[0][0]).toContain('RETRY_EXHAUSTED:');
  });

  it('rejects completion by a worker that does not own the deletion task',async()=>{
    query.mockResolvedValueOnce({rows:[],rowCount:0});
    await expect(service.completeDeletion(worker,deletionId,{attempts:1,success:true}))
      .rejects.toBeInstanceOf(NotFoundException);
  });
  it('lists dead-letter deletion metadata for moderators without exposing storage identifiers',async()=>{
    const rows=[{id:deletionId,media_asset_id:assetId,attempts:5,max_attempts:5,last_error_code:'RETRY_EXHAUSTED:S3_UNAVAILABLE',dead_lettered_at:'2026-11-30T00:00:00.000Z',created_at:'2026-11-29T00:00:00.000Z',total_count:1}];
    query.mockResolvedValueOnce({rows,rowCount:1});
    process.env.MOMENTIA_MODERATOR_USER_IDS='moderator-1';
    await expect(service.listDeadLetterDeletions('moderator-1',500)).resolves.toEqual(rows);
    expect(query.mock.calls[0][0]).toContain('dead_lettered_at IS NOT NULL');
    expect(query.mock.calls[0][0]).not.toContain('storage_key');
    expect(query.mock.calls[0][0]).not.toContain('storage_provider');
    expect(query.mock.calls[0][1]).toEqual([100]);
  });

  it('denies dead-letter deletion visibility to non-moderators',async()=>{
    process.env.MOMENTIA_MODERATOR_USER_IDS='moderator-1';
    await expect(service.listDeadLetterDeletions('ordinary-user')).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

});
