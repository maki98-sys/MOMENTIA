import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TimelineService } from './timeline.service';
import { DatabaseService } from '../database/database.service';

describe('TimelineService',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const service=new TimelineService({query,transaction} as unknown as DatabaseService);
 beforeEach(()=>{query.mockReset();transaction.mockReset();});
 it('requires exactly one source object',async()=>{
  await expect(service.add('u','s',{})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.add('u','s',{postId:'p',mediaAssetId:'m'})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('rejects unsupported fields and invalid source',async()=>{
  await expect(service.add('u','s',{mediaAssetId:'m',unexpected:true})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.add('u','s',{mediaAssetId:'m',source:'system'})).rejects.toBeInstanceOf(BadRequestException);
 });
 it('rejects invalid event time',async()=>{
  await expect(service.add('u','s',{mediaAssetId:'m',occurredAt:'yesterday-ish'})).rejects.toBeInstanceOf(BadRequestException);
 });
 it('filters blocked authors and inaccessible media from timeline reads',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{ok:1}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.list('u1','s1')).resolves.toEqual([]);
  const sql=clientQuery.mock.calls[1][0] as string;
  expect(sql).toContain('user_blocks');
  expect(sql).toContain('post_author.id IS NOT NULL');
  expect(sql).toContain('media_owner.id IS NOT NULL');
  expect(sql).toContain('media_block.blocker_id=$1 AND media_block.blocked_id=m.owner_id');
  expect(sql).toContain('media_block.blocker_id=m.owner_id AND media_block.blocked_id=$1');
  expect(sql).toContain("p.audience='public'");
  expect(sql).toContain("private_album.visibility='admins'");
  expect(sql).toContain("private_item.status='active'");
  expect(sql).toContain("shared_album.visibility='members'");
  expect(sql).toContain("sm.role IN ('owner','admin','moderator')");
  expect(clientQuery.mock.calls[1][1]).toEqual(['u1','s1',null,null,30]);
  expect(clientQuery.mock.calls[2][0]).toContain("viewer.status='active'");
 });
 it('allows the content owner to remove only the timeline entry and records an audit event',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'entry-1',content_owner_id:'u1',role:'member'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.remove('u1','s1','entry-1')).resolves.toEqual({removed:true});
  expect(clientQuery.mock.calls[2][0]).toContain('DELETE FROM timeline_entries');
  expect(clientQuery.mock.calls[2][1]).toEqual(['entry-1','s1']);
  expect(clientQuery.mock.calls[3][0]).toContain("'timeline.entry_removed'");
 });
 it('prevents a regular member from removing another member timeline entry',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'entry-1',content_owner_id:'u2',role:'member'}]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.remove('u1','s1','entry-1')).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery).toHaveBeenCalledTimes(2);
 });
 it('allows a moderator to remove another member timeline entry',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'entry-1',content_owner_id:'u2',role:'moderator'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.remove('u1','s1','entry-1')).resolves.toEqual({removed:true});
 });
 it('rejects adding a post with an incompatible audience or blocked author',async()=>{
  const clientQuery=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{role:'member'}]})
   .mockResolvedValueOnce({rowCount:0,rows:[]});
  transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  await expect(service.add('u1','s1',{postId:'post-id'})).rejects.toBeInstanceOf(NotFoundException);
  expect(clientQuery.mock.calls[2][0]).toContain("audience='space'");
  expect(clientQuery.mock.calls[2][0]).toContain('user_blocks');
 });
});
