import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import type { MediaProcessingService } from './media-processing.service';
import type { MediaInventoryService } from './media-inventory.service';
jest.mock('../auth/oidc-bearer.guard',()=>({OidcBearerGuard:class OidcBearerGuard{}}));
import { MediaOperationsController } from './media-operations.controller';

describe('MediaOperationsController',()=>{
  const listDeadLetterDeletions=jest.fn();
  const listOrphanObjects=jest.fn();
  const processing={listDeadLetterDeletions} as unknown as MediaProcessingService;
  const inventory={listOrphanObjects} as unknown as MediaInventoryService;
  const controller=new MediaOperationsController(processing,inventory);
  const req={userId:'moderator-1'} as Request&AuthenticatedRequest;
  beforeEach(()=>{listDeadLetterDeletions.mockReset();listOrphanObjects.mockReset();});

  it('passes the authenticated moderator and a default or requested limit to the deletion queue',()=>{
    listDeadLetterDeletions.mockReturnValueOnce([{id:'deletion-1'}]).mockReturnValueOnce([]);
    expect(controller.deadLetterDeletions(req)).toEqual([{id:'deletion-1'}]);
    expect(listDeadLetterDeletions).toHaveBeenLastCalledWith('moderator-1',50);
    expect(controller.deadLetterDeletions(req,'12')).toEqual([]);
    expect(listDeadLetterDeletions).toHaveBeenLastCalledWith('moderator-1',12);
  });

  it('passes inventory filters and bounded-page request to the read-only inventory service',()=>{
    listOrphanObjects.mockReturnValue({scannedCount:1,orphanCount:1,orphanObjects:[],nextCursor:null});
    expect(controller.storageOrphans(req,'users/u1/','page-token','25')).toEqual({
      scannedCount:1,orphanCount:1,orphanObjects:[],nextCursor:null,
    });
    expect(listOrphanObjects).toHaveBeenCalledWith('moderator-1','users/u1/','page-token',25);
  });
});
