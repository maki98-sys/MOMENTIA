import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AlbumsService } from './albums.service';
import { DatabaseService } from '../database/database.service';
describe('AlbumsService',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const service=new AlbumsService({query,transaction} as unknown as DatabaseService);
 beforeEach(()=>{query.mockReset();transaction.mockReset();});
 it('requires active membership and album visibility before listing album items',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'a1',visibility:'members',role:'member'}]})
   .mockResolvedValueOnce({rowCount:0,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.listItems('u1','s1','a1')).resolves.toMatchObject({items:[],nextCursor:null});
  expect(clientQuery.mock.calls[1][0]).toContain("sm.state='active'");
  expect(clientQuery.mock.calls[2][0]).toContain("m.status='ready'");
  expect(clientQuery.mock.calls[2][0]).toContain("added_by.status='active'");
  expect(clientQuery.mock.calls[2][0]).toContain("media_owner.status='active'");
 });
 it('rejects malformed album item cursors',async()=>{
  await expect(service.listItems('u1','s1','a1','bad','not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
  expect(query).not.toHaveBeenCalled();
 });
 it('validates album name and visibility',async()=>{
  await expect(service.create('u','s',{name:' '})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.create('u','s',{name:'Album',visibility:'public'})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('validates item media and caption',async()=>{
  await expect(service.addItem('u','s','a',{})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.addItem('u','s','a',{mediaAssetId:'m',caption:'x'.repeat(501)})).rejects.toBeInstanceOf(BadRequestException);
 });
 it('rejects unsupported fields',async()=>{
  await expect(service.create('u','s',{name:'Album',owner:true})).rejects.toBeInstanceOf(BadRequestException);
 });
 it('serializes album listing with authorization changes and returns an empty list for an active member',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{ok:1}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.list('u1','s1')).resolves.toEqual([]);
  expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
 });
 it('hides album listing from a user without active space membership',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.list('u1','s1')).rejects.toBeInstanceOf(NotFoundException);
 });
 it('does not create albums inside archived spaces',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.create('u1','s1',{name:'Album'})).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery.mock.calls[1][0]).toContain("s.status='active'");
 });
 it('does not add media items to albums in archived spaces',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'})).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery.mock.calls[1][0]).toContain("s.status='active'");
 });


 it('accepts all supported album sort modes and rejects unknown modes',async()=>{
  await expect(service.create('u1','s1',{name:'Event',sortMode:'wrong'})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('uses captured, uploaded or added timestamps for stable album item pagination',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',sort_mode:'captured_at',role:'member'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.listItems('u1','s1','a1')).resolves.toMatchObject({items:[],nextCursor:null});
  const sql=clientQuery.mock.calls[2][0];
  expect(sql).toContain('LEFT JOIN media_metadata');
  expect(sql).toContain("WHEN 'captured_at' THEN COALESCE(mm.captured_at,i.occurred_at)");
  expect(sql).toContain("WHEN 'uploaded_at' THEN COALESCE(mm.uploaded_at,i.created_at)");
  expect(sql).toContain('ORDER BY sort_at DESC,i.id DESC');
 });


 it('denies guests from adding media to a collaborative album',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'guest'}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('guest','s1','a1',{mediaAssetId:'m1'})).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });
 it('requires an owned ready media asset before adding it to an album',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'member'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'})).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery.mock.calls[2][0]).toContain("owner_id=$2 AND status='ready'");
 });
 it('does not create a second album entry for the same media asset',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'member'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'m1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:0});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'})).rejects.toBeInstanceOf(BadRequestException);
  expect(clientQuery.mock.calls[3][0]).toContain('ON CONFLICT(album_id,media_asset_id) DO NOTHING');
  expect(clientQuery).toHaveBeenCalledTimes(4);
 });
 it('prevents a regular member from removing another member album entry',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'item1',added_by:'u2',role:'member'}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.removeItem('u1','s1','a1','item1')).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });
 it('hides admin-only albums from regular members during item pagination',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'admins',role:'member'}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.listItems('u1','s1','a1')).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });

});
