jest.mock('../auth/oidc-bearer.guard',()=>({OidcBearerGuard:class OidcBearerGuardMock {}}));
import { CoupleInvitationsController } from './couple-invitations.controller';
import { CoupleInvitationsService } from './couple-invitations.service';

describe('CoupleInvitationsController',()=>{
  const invitations={create:jest.fn(),listInbox:jest.fn(),respond:jest.fn(),cancel:jest.fn()};
  const controller=new CoupleInvitationsController(invitations as unknown as CoupleInvitationsService);
  beforeEach(()=>jest.clearAllMocks());
  it('routes invitation creation and inbox to the authenticated user',()=>{
    const req={userId:'user-1'};
    controller.create(req as never,{inviteeUserId:'user-2',name:'Us'});
    controller.inbox(req as never);
    expect(invitations.create).toHaveBeenCalledWith('user-1',{inviteeUserId:'user-2',name:'Us'});
    expect(invitations.listInbox).toHaveBeenCalledWith('user-1');
  });
  it('routes responses and cancellation with the authenticated user',()=>{
    const req={userId:'user-2'};
    controller.respond(req as never,'invite-1',{decision:'accept'});
    controller.cancel(req as never,'invite-1');
    expect(invitations.respond).toHaveBeenCalledWith('user-2','invite-1','accept');
    expect(invitations.cancel).toHaveBeenCalledWith('user-2','invite-1');
  });
});
