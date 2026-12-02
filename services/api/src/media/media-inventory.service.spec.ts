import { ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MediaStorage } from './media-storage.service';
import { MediaInventoryService } from './media-inventory.service';

describe('MediaInventoryService',()=>{
  const query=jest.fn();
  const listObjects=jest.fn();
  const db={query} as unknown as DatabaseService;
  const storage={listObjects} as unknown as MediaStorage;
  const service=new MediaInventoryService(db,storage);
  const previous=process.env.MOMENTIA_MODERATOR_USER_IDS;

  beforeEach(()=>{
    process.env.MOMENTIA_MODERATOR_USER_IDS='moderator-1';
    query.mockReset();
    listObjects.mockReset();
  });
  afterAll(()=>{
    if(previous===undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    else process.env.MOMENTIA_MODERATOR_USER_IDS=previous;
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
    expect(listObjects).toHaveBeenCalledWith('orphan/',undefined,25);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('media_upload_parts'),[
      ['originals/a.jpg','variants/a.webp','uploads/part-1','orphan/unknown.bin'],
    ]);
    expect(result).toEqual({
      scannedCount:4,
      orphanCount:1,
      orphanObjects:[{fingerprint:expect.stringMatching(/^[a-f0-9]{16}$/),sizeBytes:9}],
      nextCursor:'opaque-page-token',
    });
    expect(JSON.stringify(result)).not.toContain('orphan/unknown.bin');
  });

  it('returns an empty page without querying PostgreSQL',async()=>{
    listObjects.mockResolvedValue({objects:[]});
    await expect(service.listOrphanObjects('moderator-1')).resolves.toEqual({
      scannedCount:0,orphanCount:0,orphanObjects:[],nextCursor:null,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects unsafe prefixes before accessing storage',async()=>{
    await expect(service.listOrphanObjects('moderator-1','../private')).rejects.toThrow('Invalid media inventory prefix.');
    expect(listObjects).not.toHaveBeenCalled();
  });
});
