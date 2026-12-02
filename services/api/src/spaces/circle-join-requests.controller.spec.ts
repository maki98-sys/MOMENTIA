jest.mock('../auth/oidc-bearer.guard', () => ({ OidcBearerGuard: class OidcBearerGuardMock {} }));
import { CircleJoinRequestsController } from './circle-join-requests.controller';
import { CircleJoinRequestsService } from './circle-join-requests.service';

describe('CircleJoinRequestsController', () => {
  const requests = { create: jest.fn(), list: jest.fn(), respond: jest.fn(), cancel: jest.fn() };
  const controller = new CircleJoinRequestsController(requests as unknown as CircleJoinRequestsService);
  beforeEach(() => jest.clearAllMocks());

  it('routes creation and inbox to the authenticated user and space', () => {
    const req = { userId: 'user-1' };
    controller.create(req as never, 'circle-1');
    controller.list(req as never, 'circle-1');
    expect(requests.create).toHaveBeenCalledWith('user-1', 'circle-1');
    expect(requests.list).toHaveBeenCalledWith('user-1', 'circle-1');
  });

  it('routes decisions and cancellation with the authenticated user', () => {
    const req = { userId: 'moderator-1' };
    controller.respond(req as never, 'circle-1', 'request-1', { decision: 'approve' });
    controller.cancel(req as never, 'circle-1', 'request-1');
    expect(requests.respond).toHaveBeenCalledWith('moderator-1', 'circle-1', 'request-1', 'approve');
    expect(requests.cancel).toHaveBeenCalledWith('moderator-1', 'circle-1', 'request-1');
  });

  it('passes an undefined decision for malformed request bodies', () => {
    controller.respond({ userId: 'moderator-1' } as never, 'circle-1', 'request-1', null);
    expect(requests.respond).toHaveBeenCalledWith('moderator-1', 'circle-1', 'request-1', undefined);
  });
});
