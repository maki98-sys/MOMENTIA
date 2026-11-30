import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { EventInvitationsService } from './event-invitations.service';

describe('EventInvitationsService',()=>{
 const query=jest.fn(),transaction=jest.fn();
 const service=new EventInvitationsService({query,transaction} as unknown as DatabaseService);
 beforeEach(()=>{query.mockReset();transaction.mockReset();});
 const useTx=(q:jest.Mock)=>transaction.mockImplementationOnce(async(work:any)=>work({query:q}));

 it('validates invitation payloads before opening a transaction',async()=>{
  await expect(service.create('u1','s1',null)).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.create('u1','s1',{inviteeUserId:'bad'})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.create('u1','s1',{inviteeUserId:'123e4567-e89b-42d3-a456-426614174000',extra:true})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('creates an invitation only for an active event admin and an unblocked active account',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // advisory lock
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]}) // active event admin
   .mockResolvedValueOnce({rowCount:2,rows:[{id:'u1'},{id:'u2'}]}) // active accounts
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no block
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no membership
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no expired invitations
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no pending duplicate
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',status:'pending'}]}) // insert
   .mockResolvedValueOnce({rowCount:1,rows:[]}); // audit
  useTx(q);
  await expect(service.create('u1','s1',{inviteeUserId:'123e4567-e89b-42d3-a456-426614174000'})).resolves.toMatchObject({status:'pending'});
  expect(q.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
  expect(q.mock.calls[1][0]).toContain("sm.role IN ('owner','admin')");
  expect(q.mock.calls[7][0]).toContain('INSERT INTO event_invitations');
  expect(q.mock.calls[8][0]).toContain('event.invitation_created');
 });
 it('rejects an already active member or banned user',async()=>{
  const active=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // advisory lock
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]}) // event
   .mockResolvedValueOnce({rowCount:2,rows:[{id:'u1'},{id:'u2'}]}) // accounts
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // blocks
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'active'}]});
  useTx(active);
  await expect(service.create('u1','s1',{inviteeUserId:'123e4567-e89b-42d3-a456-426614174000'})).rejects.toBeInstanceOf(BadRequestException);
  const banned=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // advisory lock
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]}) // event
   .mockResolvedValueOnce({rowCount:2,rows:[{id:'u1'},{id:'u2'}]}) // accounts
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // blocks
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'banned'}]});
  useTx(banned);
  await expect(service.create('u1','s1',{inviteeUserId:'123e4567-e89b-42d3-a456-426614174000'})).rejects.toBeInstanceOf(NotFoundException);
 });
 it('rejects invitations across a block relationship',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // advisory lock
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]}) // event
   .mockResolvedValueOnce({rowCount:2,rows:[{id:'u1'},{id:'u2'}]}) // accounts
   .mockResolvedValueOnce({rowCount:1,rows:[{}]}); // block relationship
  useTx(q);
  await expect(service.create('u1','s1',{inviteeUserId:'123e4567-e89b-42d3-a456-426614174000'})).rejects.toBeInstanceOf(ForbiddenException);
 });
 it('lists only pending unexpired inbox invitations without a block relationship',async()=>{
  query.mockResolvedValueOnce({rows:[{id:'11111111-1111-4111-8111-111111111111',event_name:'Birthday'}],rowCount:1});
  await expect(service.listInbox('u2')).resolves.toEqual([{id:'11111111-1111-4111-8111-111111111111',event_name:'Birthday'}]);
  expect(query.mock.calls[0][0]).toContain("i.status='pending' AND i.expires_at>now()");
  expect(query.mock.calls[0][0]).toContain('user_blocks');
 });
 it('allows the invitee to accept and reactivate a prior non-banned membership',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',space_id:'s1',inviter_id:'u1',status:'pending',expires_at:new Date(Date.now()+86400000).toISOString()}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]})
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'left'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  useTx(q);
  await expect(service.respond('u2','11111111-1111-4111-8111-111111111111','accept')).resolves.toEqual({invitationId:'11111111-1111-4111-8111-111111111111',spaceId:'s1',status:'accepted'});
  expect(q.mock.calls[6][0]).toContain("state IN ('left','removed')");
  expect(q.mock.calls[8][0]).toContain('event.invitation_accepted');
 });
 it('does not let a banned user accept an event invitation',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',space_id:'s1',inviter_id:'u1',status:'pending',expires_at:new Date(Date.now()+86400000).toISOString()}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]})
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'banned'}]});
  useTx(q);
  await expect(service.respond('u2','11111111-1111-4111-8111-111111111111','accept')).rejects.toBeInstanceOf(NotFoundException);
 });
 it('rejects invitations not addressed to the authenticated user',async()=>{
  const q=jest.fn().mockResolvedValueOnce({rowCount:0,rows:[]}).mockResolvedValueOnce({rowCount:0,rows:[]});
  useTx(q);
  await expect(service.respond('u2','11111111-1111-4111-8111-111111111111','accept')).rejects.toBeInstanceOf(NotFoundException);
 });
 it('allows only the event owner or admin to cancel an invitation',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',status:'cancelled'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  useTx(q);
  await expect(service.cancel('u1','s1','11111111-1111-4111-8111-111111111111')).resolves.toMatchObject({status:'cancelled'});
  expect(q.mock.calls[1][0]).toContain("sm.role IN ('owner','admin')");
  expect(q.mock.calls[2][0]).toContain('event.invitation_cancelled');
 });
 it('rejects invalid invitation decisions and identifiers',async()=>{
  await expect(service.respond('u1','bad','yes')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
});
