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
 it('lists only pending unexpired inbox invitations under the shared authorization lock',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rows:[],rowCount:1})
   .mockResolvedValueOnce({rows:[{id:'11111111-1111-4111-8111-111111111111',event_name:'Birthday'}],rowCount:1});
  useTx(q);
  await expect(service.listInbox('u2')).resolves.toEqual([{id:'11111111-1111-4111-8111-111111111111',event_name:'Birthday'}]);
  expect(q).toHaveBeenCalledTimes(2);
  expect(q.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(q.mock.calls[1][0]).toContain("i.status='pending' AND i.expires_at>now()");
  expect(q.mock.calls[1][0]).toContain('user_blocks');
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
  expect(q.mock.calls[6][0]).toContain("state IN ('invited','left','removed')");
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

 it('validates shareable event invite link options',async()=>{
  await expect(service.createLink('u1','s1',null)).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.createLink('u1','s1',{role:'admin'})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.createLink('u1','s1',{maxUses:501})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.createLink('u1','s1',{expiresInHours:721})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });
 it('creates a shareable event link while storing only its token hash',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'s1'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'link-1',role:'guest',max_uses:12}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  useTx(q);
  const result=await service.createLink('u1','s1',{role:'guest',maxUses:12,expiresInHours:48});
  expect(result).toMatchObject({id:'link-1',role:'guest'});
  expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(q.mock.calls[1][0]).toContain("sm.role IN ('owner','admin')");
  expect(q.mock.calls[2][0]).toContain('token_hash');
  expect(q.mock.calls[2][1][2]).not.toBe(result.token);
  expect(q.mock.calls[3][0]).toContain('event.invite_link_created');
 });
 it('redeems a valid invite link and atomically counts its use',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // advisory lock
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'link-1',space_id:'s1',created_by:'u1',owner_id:'u1',role:'guest'}]}) // link
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'u2'}]}) // active account
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no block
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // no membership
   .mockResolvedValueOnce({rowCount:1,rows:[]}) // membership insert
   .mockResolvedValueOnce({rowCount:1,rows:[{uses:1,max_uses:12}]}) // consume use
   .mockResolvedValueOnce({rowCount:1,rows:[]}); // audit
  useTx(q);
  const token='A'.repeat(43);
  await expect(service.redeemLink('u2',{token})).resolves.toEqual({spaceId:'s1',role:'guest',uses:1,maxUses:12});
  expect(q.mock.calls[1][0]).toContain('token_hash=$1');
  expect(q.mock.calls[1][0]).toContain('creator_membership');
  expect(q.mock.calls[5][0]).toContain('space_memberships');
  expect(q.mock.calls[6][0]).toContain('uses=uses+1');
  expect(q.mock.calls[7][0]).toContain('event.invite_link_redeemed');
 });
 it('does not allow banned users to redeem event links',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'link-1',space_id:'s1',created_by:'u1',owner_id:'u1',role:'member'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'u2'}]})
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{state:'banned'}]});
  useTx(q);
  await expect(service.redeemLink('u2',{token:'B'.repeat(43)})).rejects.toBeInstanceOf(NotFoundException);
  expect(q).toHaveBeenCalledTimes(5);
 });
 it('rejects malformed or unknown invite tokens before granting access',async()=>{
  await expect(service.redeemLink('u2',{token:'short'})).rejects.toBeInstanceOf(BadRequestException);
  await expect(service.redeemLink('u2',{token:'A'.repeat(43),extra:true})).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

 it('lists active invite links only while the caller has current event admin access',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]}) // shared authorization lock
   .mockResolvedValueOnce({rowCount:1,rows:[{}]}) // active owner/admin
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'link-1',role:'member',uses:2,max_uses:10}]});
  useTx(q);
  await expect(service.listLinks('u1','s1')).resolves.toEqual([{id:'link-1',role:'member',uses:2,max_uses:10}]);
  expect(q.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
  expect(q.mock.calls[1][0]).toContain("sm.role IN ('owner','admin')");
  expect(q.mock.calls[2][0]).toContain('uses<max_uses');
 });
 it('does not list invite links after event admin access is lost',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:0,rows:[]});
  useTx(q);
  await expect(service.listLinks('u2','s1')).rejects.toBeInstanceOf(NotFoundException);
  expect(q).toHaveBeenCalledTimes(2);
 });
 it('revokes an invite link with an audit event for an authorized creator or admin',async()=>{
  const q=jest.fn()
   .mockResolvedValueOnce({rowCount:0,rows:[]})
   .mockResolvedValueOnce({rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',revoked_at:'now'}]})
   .mockResolvedValueOnce({rowCount:1,rows:[]});
  useTx(q);
  await expect(service.revokeLink('u1','s1','11111111-1111-4111-8111-111111111111')).resolves.toMatchObject({id:'11111111-1111-4111-8111-111111111111'});
  expect(q.mock.calls[1][0]).toContain('(i.created_by=$3 OR sm.role IN (\'owner\',\'admin\'))');
  expect(q.mock.calls[2][0]).toContain('event.invite_link_revoked');
 });
 it('rejects malformed invite-link IDs before opening a transaction',async()=>{
  await expect(service.revokeLink('u1','s1','bad')).rejects.toBeInstanceOf(BadRequestException);
  expect(transaction).not.toHaveBeenCalled();
 });

});
