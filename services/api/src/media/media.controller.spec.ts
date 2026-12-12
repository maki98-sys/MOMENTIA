jest.mock('../auth/oidc-bearer.guard', () => ({ OidcBearerGuard: class OidcBearerGuard {} }));
import { readFile, stat } from 'fs/promises';
import { Readable } from 'stream';
import { StreamableFile } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

describe('MediaController streamed uploads', () => {
  const media = {
    assertUploadOwner: jest.fn(),
    receiveUploadFile: jest.fn(),
    receiveUploadPartFile: jest.fn(),
    openAssetContent: jest.fn(),
  };
  const controller = new MediaController(media as unknown as MediaService);
  const uploadId = '123e4567-e89b-42d3-a456-426614174000';

  beforeEach(() => jest.clearAllMocks());

  it('releases staging capacity after every successful part upload', async () => {
    media.receiveUploadPartFile.mockResolvedValue({ received: true });
    for (let index = 0; index < 6; index++) {
      const request = Object.assign(Readable.from([Buffer.from('part-' + index)]), { userId: 'owner' });
      await expect(controller.uploadPart(request as never, uploadId, '0', 'application/octet-stream', 'a'.repeat(64)))
        .resolves.toEqual({ received: true });
    }
    expect(media.receiveUploadPartFile).toHaveBeenCalledTimes(6);
  });

  it('stages a direct upload as a file and removes the temporary file afterwards', async () => {
    const payload = Buffer.from('streamed-direct-upload');
    let stagedPath = '';
    media.receiveUploadFile.mockImplementation(async (_userId: string, _id: string, filePath: string, size: number) => {
      stagedPath = filePath;
      expect(size).toBe(payload.length);
      expect(await readFile(filePath)).toEqual(payload);
      return { state: 'uploaded' };
    });
    const request = Object.assign(Readable.from([payload]), { userId: 'owner' });
    await expect(controller.uploadContent(request as never, uploadId, 'application/octet-stream'))
      .resolves.toEqual({ state: 'uploaded' });
    expect(media.assertUploadOwner).toHaveBeenCalledWith('owner', uploadId);
    expect(media.receiveUploadFile).toHaveBeenCalledTimes(1);
    await expect(stat(stagedPath)).rejects.toBeDefined();
  });

  it('stages resumable parts to disk and enforces ownership before storage', async () => {
    const payload = Buffer.from('streamed-part');
    const checksum = 'a'.repeat(64);
    let stagedPath = '';
    media.receiveUploadPartFile.mockImplementation(async (_userId: string, _id: string, _part: number, filePath: string, size: number, _checksum: string) => {
      stagedPath = filePath;
      expect(size).toBe(payload.length);
      expect(await readFile(filePath)).toEqual(payload);
      return { received: true };
    });
    const request = Object.assign(Readable.from([payload]), { userId: 'owner' });
    await expect(controller.uploadPart(request as never, uploadId, '0', 'application/octet-stream', checksum))
      .resolves.toEqual({ received: true });
    expect(media.assertUploadOwner).toHaveBeenCalledWith('owner', uploadId);
    expect(media.receiveUploadPartFile).toHaveBeenCalledWith('owner', uploadId, 0, stagedPath, payload.length, checksum);
    await expect(stat(stagedPath)).rejects.toBeDefined();
  });
 
  describe('authenticated media delivery', () => {
    const assetId = '223e4567-e89b-42d3-a456-426614174000';

    function responseMock() {
      return { setHeader: jest.fn(), once: jest.fn() };
    }

    it('releases the authorization lease when the response stream ends or is closed', async () => {
      const stream = new Readable({ read() {} });
      const releaseAuthorizationLock = jest.fn().mockResolvedValue(undefined);
      media.openAssetContent.mockResolvedValue({
        stream,
        mimeType: 'image/jpeg',
        filename: 'private.jpg',
        sizeBytes: 10,
        releaseAuthorizationLock,
      });
      const response = responseMock();
      await controller.getAssetContent({ userId: 'viewer' } as never, assetId, response as never);
      expect(response.once).toHaveBeenCalledWith('close', expect.any(Function));
      stream.emit('end');
      expect(releaseAuthorizationLock).toHaveBeenCalledTimes(1);
      stream.emit('close');
      expect(releaseAuthorizationLock).toHaveBeenCalledTimes(1);
    });

    it('streams the original only through the authenticated service path with private no-store headers', async () => {
      const stream = Readable.from([Buffer.from('private-original')]);
      media.openAssetContent.mockResolvedValue({
        stream,
        mimeType: 'image/jpeg',
        filename: 'private photo.jpg',
        sizeBytes: 16,
      });
      const response = responseMock();

      const result = await controller.getAssetContent(
        { userId: 'viewer' } as never,
        assetId,
        response as never,
      );

      expect(media.openAssetContent).toHaveBeenCalledWith('viewer', assetId, 'original');
      expect(response.setHeader).toHaveBeenNthCalledWith(1, 'Cache-Control', 'private, no-store, max-age=0');
      expect(response.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(response.setHeader).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'same-origin');
      expect(response.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
      expect(response.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
      expect(response.setHeader).toHaveBeenCalledWith('Expires', '0');
      expect(result).toBeInstanceOf(StreamableFile);
    });

    it('streams a requested derivative through the same authenticated path', async () => {
      const stream = Readable.from([Buffer.from('private-thumbnail')]);
      media.openAssetContent.mockResolvedValue({
        stream,
        mimeType: 'image/webp',
        filename: 'thumbnail.webp',
        sizeBytes: 17,
      });
      const response = responseMock();

      const result = await controller.getAssetVariant(
        { userId: 'circle-member' } as never,
        assetId,
        'thumbnail',
        response as never,
      );

      expect(media.openAssetContent).toHaveBeenCalledWith('circle-member', assetId, 'thumbnail');
      expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store, max-age=0');
      expect(response.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(response.setHeader).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'same-origin');
      expect(response.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
      expect(response.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
      expect(response.setHeader).toHaveBeenCalledWith('Expires', '0');
      expect(result).toBeInstanceOf(StreamableFile);
    });
  });
});
