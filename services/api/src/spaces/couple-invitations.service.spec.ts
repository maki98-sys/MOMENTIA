import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { CoupleInvitationsService } from './couple-invitations.service';

describe('CoupleInvitationsService',()=>{
  const query=jest.fn(), transaction=jest.fn();
  const db={query,transaction} as unknown as DatabaseService;
  const service=new CoupleInvitationsService(db);
  beforeEach(()=>{query.mockReset();transaction.mockReset();});

  it('rejects self invitations and unsupported fields before database access',async()=>{
    await expect(service.create('user-1',{inviteeUserId:'user-1',name:'Us'})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create('user-1',{inviteeUserId:'user-2',name:'Us',role:'owner'})).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('creates an invitation only for two active, unblocked accounts',async()=>{
    const q=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'user-1'},{id:'user-2'}],rowCount:2})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'invite-1',status:'pending'}],rowCount:1});
    transaction.mockImplementationOnce((work:(client:unknown)=>Promise<unknown>)=>work({query:q}));
    await expect(service.create('user-1',{inviteeUserId:'22222222-2222-4222-8222-222222222222',name:'  Us  '}))
      .resolves.toMatchObject({id:'invite-1',status:'pending'});
    expect(q.mock.calls[5][1]).toEqual(['user-1','22222222-2222-4222-8222-222222222222','Us']);
  });

  it('does not create a couple space if the invitation is not addressed to the responder',async()=>{
    const q=jest.fn().mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[],rowCount:0});
    transaction.mockImplementationOnce((work:(client:unknown)=>Promise<unknown>)=>work({query:q}));
    await expect(service.respond('user-3','11111111-1111-4111-8111-111111111111','accept')).rejects.toBeInstanceOf(NotFoundException);
    expect(q).toHaveBeenCalledTimes(2);
  });

  it('rejects invitations when either user has blocked the other',async()=>{
    const q=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'user-1'},{id:'user-2'}],rowCount:2})
      .mockResolvedValueOnce({rows:[{one:1}],rowCount:1});
    transaction.mockImplementationOnce((work:(client:unknown)=>Promise<unknown>)=>work({query:q}));
    await expect(service.create('user-1',{inviteeUserId:'22222222-2222-4222-8222-222222222222',name:'Us'}))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('creates the couple space and both memberships atomically after acceptance',async()=>{
    const q=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'invite-1',inviter_id:'owner-1',invitee_id:'partner-1',space_name:'Us',status:'pending',expires_at:new Date(Date.now()+86400000)}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'owner-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{max_spaces:5,features:{couples:true}}],rowCount:1})
      .mockResolvedValueOnce({rows:[{total:0}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'space-1',type:'COUPLE',name:'Us'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:2})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    transaction.mockImplementationOnce((work:(client:unknown)=>Promise<unknown>)=>work({query:q}));
    await expect(service.respond('partner-1','11111111-1111-4111-8111-111111111111','accept'))
      .resolves.toMatchObject({id:'space-1',memberCount:2});
    expect(q.mock.calls[7][0]).toContain("VALUES($1,$2,'owner','active',now()),($1,$3,'member','active',now())");
    expect(q.mock.calls[8][0]).toContain('couple_details');
    expect(q.mock.calls[10][0]).toContain("status='accepted'");
  });
});
