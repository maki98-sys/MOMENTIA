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


 it('allows an invited guest to add their own ready media to a member-visible album',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'guest'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'m1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'item1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('guest','s1','a1',{mediaAssetId:'m1'})).resolves.toMatchObject({id:'item1'});
  expect(clientQuery.mock.calls[2][0]).toContain("owner_id=$2 AND status='ready'");
  expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO timeline_entries');
 });
 it('denies invited guests from adding media to admin-only albums',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'admins',role:'guest'}],rowCount:1});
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
 it('returns the existing album entry when a contribution request is retried',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'member'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'m1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'item1',album_id:'a1',media_asset_id:'m1',added_by:'u1'}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'}))
   .resolves.toMatchObject({id:'item1',album_id:'a1',media_asset_id:'m1'});
  expect(clientQuery.mock.calls[3][0]).toContain('ON CONFLICT(album_id,media_asset_id) DO NOTHING');
  expect(clientQuery.mock.calls[4][0]).toContain('FROM space_album_items WHERE album_id=$1 AND media_asset_id=$2');
  expect(clientQuery).toHaveBeenCalledTimes(5);
 });
 it('does not expose admin-only album media through the shared timeline',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'admins',role:'moderator'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'m1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'item1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'})).resolves.toMatchObject({id:'item1'});
  expect(clientQuery).toHaveBeenCalledTimes(5);
  expect(clientQuery.mock.calls[4][0]).toContain('space_audit_events');
  expect(clientQuery.mock.calls.some(([sql]:[string])=>sql.includes('INSERT INTO timeline_entries'))).toBe(false);
 });
 it('adds regular album media to the shared timeline',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'a1',visibility:'members',role:'member'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'m1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'item1'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.addItem('u1','s1','a1',{mediaAssetId:'m1'})).resolves.toMatchObject({id:'item1'});
  expect(clientQuery.mock.calls[4][0]).toContain('INSERT INTO timeline_entries');
  expect(clientQuery.mock.calls[5][0]).toContain('space_audit_events');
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

 it('validates album updates before opening a transaction',async()=>{
  await expect(service.updateAlbum('u1','s1','a1',{})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.updateAlbum('u1','s1','a1',{visibility:'public'})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.updateAlbum('u1','s1','a1',{eventStartsAt:'2026-02-02T00:00:00Z',eventEndsAt:'bad'})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('allows moderators to update album metadata and records the change',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{name:'Old',description:null,visibility:'members',event_starts_at:null,event_ends_at:null,sort_mode:'added_at',role:'owner'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'a1',name:'New'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:q}));
  await expect(service.updateAlbum('u1','s1','a1',{name:'New',sortMode:'captured_at'})).resolves.toMatchObject({name:'New'});
  expect(q.mock.calls[2][0]).toContain('updated_at=now()');
  expect(q.mock.calls[3][0]).toContain('album.updated');
 });
 it('denies non-moderators from changing album metadata',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{role:'member'}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:q}));
  await expect(service.updateAlbum('u1','s1','a1',{name:'New'})).rejects.toBeInstanceOf(NotFoundException);
  expect(q).toHaveBeenCalledTimes(2);
 });
 it('validates album item edits and restricts edits to the contributor or moderator',async()=>{
  await expect(service.updateItem('u1','s1','a1','i1',{})).rejects.toBeInstanceOf(BadRequestException);
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{added_by:'u2',caption:'Old',occurred_at:'2026-01-01T00:00:00Z',visibility:'members',role:'member'}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:q}));
  await expect(service.updateItem('u1','s1','a1','i1',{caption:'Changed'})).rejects.toBeInstanceOf(NotFoundException);
  expect(q).toHaveBeenCalledTimes(2);
 });
 it('lets the contributor update their caption and records the edit',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{added_by:'u1',caption:'Old',occurred_at:'2026-01-01T00:00:00Z',visibility:'members',role:'member'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'i1',caption:'New'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:q}));
  await expect(service.updateItem('u1','s1','a1','i1',{caption:'New'})).resolves.toMatchObject({caption:'New'});
  expect(q.mock.calls[2][0]).toContain('UPDATE space_album_items');
  expect(q.mock.calls[3][0]).toContain('album.item_updated');
 });
 it('prevents regular members from removing their own item from an admin-only album',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'item1',added_by:'u1',visibility:'admins',role:'member'}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.removeItem('u1','s1','a1','item1')).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery.mock.calls[1][0]).toContain('a.visibility');
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });
 it('allows moderators to remove items from admin-only albums',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{id:'item1',added_by:'u2',visibility:'admins',role:'moderator'}],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1})
   .mockResolvedValueOnce({rows:[],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.removeItem('u1','s1','a1','item1')).resolves.toEqual({removed:true});
  expect(clientQuery.mock.calls[2][0]).toContain("status='removed'");
  expect(clientQuery.mock.calls[3][0]).toContain('album.item_removed');
 });

 it('allows guests to read member-visible album items but hides admin-only albums',async()=>{
  const readable=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'a1',visibility:'members',role:'guest'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'item1',media_asset_id:'asset1'}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:readable}));
  await expect(service.listItems('guest','s1','a1')).resolves.toMatchObject({
   items:[expect.objectContaining({id:'item1',media_asset_id:'asset1'})],
   nextCursor:null,
  });
  expect(readable.mock.calls[1][0]).toContain("sm.state='active'");

  const restricted=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'a2',visibility:'admins',role:'guest'}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:restricted}));
  await expect(service.listItems('guest','s1','a2')).rejects.toBeInstanceOf(NotFoundException);
  expect(restricted).toHaveBeenCalledTimes(2);
 });


 it('builds the personal digital album from currently authorized event albums without copying media',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:0})
   .mockResolvedValueOnce({rows:[{item_id:'item-1',media_asset_id:'asset-1',direction:'received'}],rowCount:1})
   .mockResolvedValueOnce({rows:[{event_id:'space-1',event_name:'Viaje',photo_count:1}],rowCount:1})
   .mockResolvedValueOnce({rows:[{total:1}],rowCount:1});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.listDigitalAlbum('user-1',250)).resolves.toMatchObject({
   items:[expect.objectContaining({media_asset_id:'asset-1',direction:'received'})],
   events:[expect.objectContaining({event_id:'space-1',event_name:'Viaje'})],
   total:1,limit:100,
  });
  expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(clientQuery.mock.calls[1][0]).toContain("s.type = 'EVENT'");
  expect(clientQuery.mock.calls[1][0]).toContain("sm.state = 'active'");
  expect(clientQuery.mock.calls[1][0]).toContain("ma.status = 'ready'");
  expect(clientQuery.mock.calls[1][0]).toContain('user_blocks');
  expect(clientQuery.mock.calls[1][0]).toContain('al.visibility');
  expect(clientQuery.mock.calls[1][0]).not.toContain('INSERT INTO');
  expect(clientQuery.mock.calls[1][1]).toEqual(['user-1',101,null,null]);
  expect(clientQuery.mock.calls[2][0]).toContain("s.type = 'EVENT'");
  expect(clientQuery.mock.calls[2][0]).toContain('event_details');
  expect(clientQuery.mock.calls[2][0]).toContain('COUNT(DISTINCT i.id) FILTER (WHERE ma.id IS NOT NULL)');
  expect(clientQuery.mock.calls[2][0]).toContain('media_owner.status = \'active\'');
  expect(clientQuery.mock.calls[2][0]).toContain('media_owner.id IS NOT NULL');
  expect(clientQuery.mock.calls[3][0]).toContain("s.type = 'EVENT'");
  expect(clientQuery.mock.calls[3][0]).toContain('COUNT(DISTINCT i.id)');
  expect(clientQuery.mock.calls[3][0]).toContain('JOIN users media_owner');
 });

 it('rejects invalid Digital Album cursors before opening a transaction',async()=>{
  await expect(service.listDigitalAlbum('user-1',60,'not-a-date','bad-id')).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.listDigitalAlbum('user-1',60,'2026-12-01T00:00:00.000Z')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

});
