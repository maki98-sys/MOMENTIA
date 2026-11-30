import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import type { MediaProcessingService } from './media-processing.service';
jest.mock('../auth/oidc-bearer.guard',()=>({OidcBearerGuard:class OidcBearerGuard{}}));
import { MediaOperationsController } from './media-operations.controller';

describe('MediaOperationsController',()=>{
  const listDeadLetterDeletions=jest.fn();
  const service={listDeadLetterDeletions} as unknown as MediaProcessingService;
  const controller=new MediaOperationsController(service);
  const req={userId:'moderator-1'} as Request&AuthenticatedRequest;
  beforeEach(()=>listDeadLetterDeletions.mockReset());

  it('passes the authenticated moderator and a default or requested limit to the service',()=>{
    listDeadLetterDeletions.mockReturnValueOnce([{id:'deletion-1'}]).mockReturnValueOnce([]);
    expect(controller.deadLetterDeletions(req)).toEqual([{id:'deletion-1'}]);
    expect(listDeadLetterDeletions).toHaveBeenLastCalledWith('moderator-1',50);
    expect(controller.deadLetterDeletions(req,'12')).toEqual([]);
    expect(listDeadLetterDeletions).toHaveBeenLastCalledWith('moderator-1',12);
  });
});
