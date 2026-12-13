import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { EventRsvpsService } from './event-rsvps.service';

describe('EventRsvpsService',()=>{
  const query=jest.fn(),transaction=jest.fn();
  const service=new EventRsvpsService({query,transaction} as unknown as DatabaseService);
  beforeEach(()=>{query.mockReset();transaction.mockReset();});

  const useTransaction=(clientQuery:jest.Mock)=>{
    transaction.mockImplementationOnce(async(work:any)=>work({query:clientQuery}));
  };

  it('keeps RSVP summary access stable and returns active attendees to moderators',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{role:'admin'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{going:2,interested:1,declined:0,additional_guests:1}],rowCount:1})
      .mockResolvedValueOnce({rows:[{response:'going',guest_count:1,note:'On my way'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{user_id:'u2',display_name:'Member',response:'going'}],rowCount:1});
    useTransaction(clientQuery);
    await expect(service.summary('u1','s1')).resolves.toMatchObject({
      going:2,interested:1,my_rsvp:{response:'going',guest_count:1,note:'On my way'},attendees:[{user_id:'u2',display_name:'Member',response:'going'}],
    });
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[2][0]).toContain("u.status='active'");
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[3][0]).toContain('FROM event_rsvps WHERE space_id=$1 AND user_id=$2');
    expect(clientQuery.mock.calls[4][0]).toContain("u.status='active'");
    expect(clientQuery.mock.calls[4][0]).toContain("sm.state='active'");
  });

  it('does not return RSVP counts to a user without active membership',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    useTransaction(clientQuery);
    await expect(service.summary('u1','s1')).rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('returns only aggregate counts to a regular active member',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{role:'member'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{going:3,interested:2,declined:1,additional_guests:4}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    useTransaction(clientQuery);
    await expect(service.summary('u1','event-1')).resolves.toEqual({
      going:3,interested:2,declined:1,additional_guests:4,my_rsvp:null,
    });
    expect(clientQuery).toHaveBeenCalledTimes(4);
    expect(clientQuery.mock.calls[3][1]).toEqual(['event-1','u1']);
  });

  it.each([
    ['missing payload',null],
    ['array payload',[]],
    ['unknown field',{response:'going',extra:true}],
    ['invalid response',{response:'maybe'}],
    ['negative guest count',{response:'going',guestCount:-1}],
    ['fractional guest count',{response:'going',guestCount:1.5}],
    ['guest count above limit',{response:'going',guestCount:21}],
    ['oversized note',{response:'going',note:'x'.repeat(501)}],
    ['guests for declined RSVP',{response:'declined',guestCount:1}],
  ])('rejects invalid RSVP input: %s',async(_label,input)=>{
    await expect(service.respond('u1','event-1',input)).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('creates or updates the caller RSVP and writes an audit event',async()=>{
    const saved={id:'rsvp-1',space_id:'event-1',user_id:'u1',response:'going',guest_count:2,note:'See you'};
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'u1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'event-1',ends_at:null,role:'member'}],rowCount:1})
      .mockResolvedValueOnce({rows:[saved],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    useTransaction(clientQuery);
    await expect(service.respond('u1','event-1',{
      response:'going',guestCount:2,note:'See you',
    })).resolves.toEqual(saved);
    expect(clientQuery).toHaveBeenCalledTimes(5);
    expect(clientQuery.mock.calls[0][0]).toContain('pg_advisory_xact_lock_shared');
    expect(clientQuery.mock.calls[3][0]).toContain('ON CONFLICT(space_id,user_id)');
    expect(clientQuery.mock.calls[4][0]).toContain('event.rsvp_updated');
  });

  it('does not allow an inactive account to submit an RSVP',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    useTransaction(clientQuery);
    await expect(service.respond('u1','event-1',{response:'going'}))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery).toHaveBeenCalledTimes(2);
  });

  it('hides events without an active membership when submitting an RSVP',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'u1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    useTransaction(clientQuery);
    await expect(service.respond('u1','event-1',{response:'going'}))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(clientQuery.mock.calls[2][0]).toContain("sm.state='active'");
  });

  it('rejects RSVPs for events that have already ended',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'u1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'event-1',ends_at:'2000-01-01T00:00:00.000Z',role:'member'}],rowCount:1});
    useTransaction(clientQuery);
    await expect(service.respond('u1','event-1',{response:'going'}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(clientQuery).toHaveBeenCalledTimes(3);
  });

  it('removes only the caller RSVP from an event where they remain an active member',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'rsvp-1'}],rowCount:1})
      .mockResolvedValueOnce({rows:[],rowCount:1});
    useTransaction(clientQuery);
    await expect(service.remove('u1','event-1')).resolves.toEqual({removed:true});
    expect(clientQuery.mock.calls[1][0]).toContain("sm.state='active'");
    expect(clientQuery.mock.calls[1][0]).toContain("u.status='active'");
    expect(clientQuery.mock.calls[2][0]).toContain("'event.rsvp_removed'");
    expect(clientQuery.mock.calls[2][1]).toEqual(['event-1','u1','rsvp-1']);
  });

  it('returns not found when the caller has no removable RSVP',async()=>{
    const clientQuery=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockResolvedValueOnce({rows:[],rowCount:0});
    useTransaction(clientQuery);
    await expect(service.remove('u1','event-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
