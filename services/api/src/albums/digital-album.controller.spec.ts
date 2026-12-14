import type { Request } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { AlbumsService } from './albums.service';

jest.mock('../auth/oidc-bearer.guard', () => ({
  OidcBearerGuard: class OidcBearerGuard {},
}));

import { DigitalAlbumController } from './digital-album.controller';

describe('DigitalAlbumController', () => {
  const listDigitalAlbum = jest.fn();
  const service = { listDigitalAlbum } as unknown as AlbumsService;
  const controller = new DigitalAlbumController(service);
  const request = { userId: '11111111-1111-4111-8111-111111111111' } as Request & AuthenticatedRequest;

  beforeEach(() => listDigitalAlbum.mockReset());

  it('uses the authenticated account and clamps service limits', () => {
    listDigitalAlbum.mockReturnValueOnce({ items: [], events: [], total: 0, limit: 100 });
    expect(controller.list(request, '250', '2026-12-01T00:00:00.000Z', '123e4567-e89b-42d3-a456-426614174000')).toEqual({ items: [], events: [], total: 0, limit: 100 });
    expect(listDigitalAlbum).toHaveBeenCalledWith(request.userId, 250, '2026-12-01T00:00:00.000Z', '123e4567-e89b-42d3-a456-426614174000');
  });

  it('uses a default page size when the query is missing', () => {
    controller.list(request);
    expect(listDigitalAlbum).toHaveBeenCalledWith(request.userId, 60, undefined, undefined);
  });
});
