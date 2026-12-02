import { ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MediaStorage } from './media-storage.service';
import { MediaInventoryService } from './media-inventory.service';

describe('MediaInventoryService',()=>{
  const query=jest.fn();
  const listObjects=jest.fn();
  const objectExists=jest.fn();
  const db={query} as unknown as DatabaseService;
  const storage={listObjects,objectExists} as unknown as MediaStorage;
  const service=new MediaInventoryService(db,storage);
  const previous=process.env.MOMENTIA_MODERATOR_USER_IDS;
  const previousProvider=process.env.MEDIA_STORAGE_PROVIDER;

  beforeEach(()=>{
    process.env.MOMENTIA_MODERATOR_USER_IDS='moderator-1';
    delete process.env.MEDIA_STORAGE_PROVIDER;
    query.mockReset();
    listObjects.mockReset();
    objectExists.mockReset();
  });
  afterAll(()=>{
    if(previous===undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    else process.env.MOMENTIA_MODERATOR_USER_IDS=previous;
    if(previousProvider===undefined) delete process.env.MEDIA_STORAGE_PROVIDER;
    else process.env.MEDIA_STORAGE_PROVIDER=previousProvider;
  });

  it('requires a platform moderator before listing storage objects',async()=>{
    await expect(service.listOrphanObjects('user-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(listObjects).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('compares one bounded provider page against originals, variants and upload parts without exposing keys',async()=>{
    listObjects.mockResolvedValue({
      objects:[
        {key:'originals/a.jpg',size:100},
        {key:'variants/a.webp',size:40},
        {key:'uploads/part-1',size:20},
        {key:'orphan/unknown.bin',size:9},
      ],
      nextToken:'opaque-page-token',
    });
    query.mockResolvedValue({rows:[
      {storage_key:'originals/a.jpg'},
      {storage_key:'variants/a.webp'},
      {storage_key:'uploads/part-1'},
    ]});

    const result=await service.listOrphanObjects('moderator-1','orphan/',undefined,25);
    expect(listObjects).toHaveBeenCalledWith('orphan/',undefined,25,'local');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('media_upload_parts'),[
      ['originals/a.jpg','variants/a.webp','uploads/part-1','orphan/unknown.bin'],'local',
    ]);
    expect(result).toEqual({
      scannedCount:4,
      orphanCount:1,
      orphanObjects:[{fingerprint:expect.stringMatching(/^[a-f0-9]{16}$/),sizeBytes:9}],
      nextCursor:'opaque-page-token',
    });
    expect(JSON.stringify(result)).not.toContain('orphan/unknown.bin');
  });

  it('selects the configured storage provider for both inventory and database comparison',async()=>{
    process.env.MEDIA_STORAGE_PROVIDER='s3';
    listObjects.mockResolvedValue({objects:[]});
    await service.listOrphanObjects('moderator-1');
    expect(listObjects).toHaveBeenCalledWith('',undefined,100,'s3');
  });

  it('returns an empty page without querying PostgreSQL',async()=>{
    listObjects.mockResolvedValue({objects:[]});
    await expect(service.listOrphanObjects('moderator-1')).resolves.toEqual({
      scannedCount:0,orphanCount:0,orphanObjects:[],nextCursor:null,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('checks a bounded set of database references and reports missing objects without exposing keys',async()=>{
    query.mockResolvedValue({rows:[
      {storage_key:'originals/missing.jpg'},
      {storage_key:'variants/present.webp'},
    ]});
    objectExists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const result=await service.listMissingObjects('moderator-1',undefined,25);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('media_upload_parts'),['local',null,26]);
    expect(objectExists).toHaveBeenNthCalledWith(1,'originals/missing.jpg','local');
    expect(objectExists).toHaveBeenNthCalledWith(2,'variants/present.webp','local');
    expect(result).toEqual({
      checkedCount:2,
      missingCount:1,
      missingReferences:[{fingerprint:expect.stringMatching(/^[a-f0-9]{16}$/)}],
      nextCursor:null,
    });
    expect(JSON.stringify(result)).not.toContain('originals/missing.jpg');
  });

  it('returns a continuation cursor when another bounded reference page exists',async()=>{
    query.mockResolvedValue({rows:[
      {storage_key:'a/object.jpg'},
      {storage_key:'b/object.jpg'},
      {storage_key:'c/object.jpg'},
    ]});
    objectExists.mockResolvedValue(true);
    const result=await service.listMissingObjects('moderator-1',undefined,2);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('storage_key>$2'),['local',null,3]);
    expect(result).toEqual({checkedCount:2,missingCount:0,missingReferences:[],nextCursor:Buffer.from('b/object.jpg','utf8').toString('base64url')});
  });

  it('decodes an opaque continuation cursor before querying the next page',async()=>{
    query.mockResolvedValue({rows:[]});
    const cursor=Buffer.from('b/object.jpg','utf8').toString('base64url');
    await service.listMissingObjects('moderator-1',cursor,10);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('storage_key>$2'),['local','b/object.jpg',11]);
  });

  it('rejects malformed continuation cursors before querying storage references',async()=>{
    await expect(service.listMissingObjects('moderator-1','not a cursor',10)).rejects.toThrow('Invalid media reference cursor.');
    expect(query).not.toHaveBeenCalled();
  });

  it('requires moderator authorization before checking database references',async()=>{
    await expect(service.listMissingObjects('user-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
    expect(objectExists).not.toHaveBeenCalled();
  });

  it('uses the configured S3 provider for missing-object checks',async()=>{
    process.env.MEDIA_STORAGE_PROVIDER='s3';
    query.mockResolvedValue({rows:[{storage_key:'asset/object.jpg'}]});
    objectExists.mockResolvedValue(true);
    await service.listMissingObjects('moderator-1',undefined,100);
    expect(objectExists).toHaveBeenCalledWith('asset/object.jpg','s3');
  });

  it('rejects unsafe prefixes before accessing storage',async()=>{
    for (const prefix of ['../private','unsafe\\path',`unsafe${String.fromCharCode(0)}prefix`]) {
      await expect(service.listOrphanObjects('moderator-1',prefix)).rejects.toThrow('Invalid media inventory prefix.');
    }
    expect(listObjects).not.toHaveBeenCalled();
  });
});
