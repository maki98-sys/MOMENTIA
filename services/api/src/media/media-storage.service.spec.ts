import { ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalMediaStorage, RoutedMediaStorage, S3MediaStorage } from './media-storage.service';

describe('LocalMediaStorage symlink path hardening', () => {
  let root: string;
  let previousRoot: string | undefined;
  let storage: LocalMediaStorage;

  beforeEach(async () => {
    previousRoot = process.env.MEDIA_STORAGE_DIR;
    root = await mkdtemp(join(tmpdir(), 'momentia-api-media-'));
    process.env.MEDIA_STORAGE_DIR = root;
    storage = new LocalMediaStorage();
  });

  afterEach(async () => {
    if (previousRoot === undefined) delete process.env.MEDIA_STORAGE_DIR;
    else process.env.MEDIA_STORAGE_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  });

  it('supports put, read, locate, stream and remove for regular files', async () => {
    const payload = Buffer.from('momentia-media');
    await storage.put('users/u1/photo.bin', payload);
    expect(await storage.read('users/u1/photo.bin')).toEqual(payload);
    expect(await storage.locate('users/u1/photo.bin', payload.length)).toContain('users/u1/photo.bin');
    const opened = await storage.openReadStream('users/u1/photo.bin', payload.length);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(payload);
    await storage.remove('users/u1/photo.bin');
    await expect(readFile(join(root, 'users/u1/photo.bin'))).rejects.toBeDefined();
  });

  it('streams a staged file into local storage without constructing a media Buffer', async () => {
    const source = join(root, 'staged-upload.bin');
    const payload = Buffer.from('streamed-media-content');
    await writeFile(source, payload);
    await storage.putFile('users/u1/streamed.bin', source, payload.length, createHash('sha256').update(payload).digest('hex'));
    expect(await readFile(join(root, 'users/u1/streamed.bin'))).toEqual(payload);
  });

  it('does not publish a local staged object when its checksum differs', async () => {
    const source = join(root, 'bad-staged-upload.bin');
    const payload = Buffer.from('tampered-media');
    await writeFile(source, payload);
    await expect(storage.putFile('users/u1/tampered.bin', source, payload.length, '0'.repeat(64)))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(readFile(join(root, 'users/u1/tampered.bin'))).rejects.toBeDefined();
  });

  it('rejects symlinked parent directories before writes', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'momentia-api-outside-'));
    try {
      await symlink(outside, join(root, 'escape'), 'dir');
      await expect(storage.put('escape/payload.bin', Buffer.from('secret')))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(readFile(join(outside, 'payload.bin'))).rejects.toBeDefined();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects symlinked files for read, locate, stream and remove', async () => {
    const outside = join(root, '..', 'momentia-api-secret-' + Date.now());
    await writeFile(outside, 'secret');
    try {
      await symlink(outside, join(root, 'secret-link.bin'));
      await expect(storage.read('secret-link.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(storage.locate('secret-link.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(storage.openReadStream('secret-link.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(storage.remove('secret-link.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(await readFile(outside, 'utf8')).toBe('secret');
    } finally {
      await rm(outside, { force: true });
    }
  });

  it('rejects a symlink used as the configured storage root', async () => {
    const realRoot = await mkdtemp(join(tmpdir(), 'momentia-api-real-root-'));
    const linkRoot = root + '-link';
    await symlink(realRoot, linkRoot, 'dir');
    process.env.MEDIA_STORAGE_DIR = linkRoot;
    try {
      const linkedStorage = new LocalMediaStorage();
      await expect(linkedStorage.put('photo.bin', Buffer.from('x')))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
    } finally {
      await rm(linkRoot, { force: true });
      await rm(realRoot, { recursive: true, force: true });
    }
  });
});


describe('S3MediaStorage server-side encryption', () => {
  const originalBucket = process.env.MEDIA_S3_BUCKET;
  const originalKmsKey = process.env.MEDIA_S3_SSE_KMS_KEY_ID;
  let sendSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.MEDIA_S3_BUCKET = 'momentia-test';
    delete process.env.MEDIA_S3_SSE_KMS_KEY_ID;
    sendSpy = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
  });

  afterEach(() => {
    sendSpy.mockRestore();
    if (originalBucket === undefined) delete process.env.MEDIA_S3_BUCKET;
    else process.env.MEDIA_S3_BUCKET = originalBucket;
    if (originalKmsKey === undefined) delete process.env.MEDIA_S3_SSE_KMS_KEY_ID;
    else process.env.MEDIA_S3_SSE_KMS_KEY_ID = originalKmsKey;
  });

  it('uses SSE-S3 by default for every object upload', async () => {
    const storage = new S3MediaStorage();
    await storage.put('users/u1/photo.bin', Buffer.from('photo'));
    const command = sendSpy.mock.calls[0][0] as PutObjectCommand;
    expect(command.input.ServerSideEncryption).toBe('AES256');
  });

  it('streams staged files to S3 with a fixed content length and server-side encryption', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'momentia-s3-staged-'));
    const source = join(stage, 'upload.bin');
    const payload = Buffer.from('streamed-s3-content');
    await writeFile(source, payload);
    try {
      const checksum = createHash('sha256').update(payload).digest('hex');
      const checksumBase64 = Buffer.from(checksum, 'hex').toString('base64');
      sendSpy.mockImplementation(async (command: any) => {
        if (command instanceof PutObjectCommand) {
          const body = command.input.Body;
          if (!body) throw new Error('Missing upload body');
          for await (const _chunk of body as AsyncIterable<Uint8Array>) { /* consume upload stream */ }
          return {} as never;
        }
        if (command instanceof HeadObjectCommand) {
          return { ContentLength: payload.length, ChecksumSHA256: checksumBase64 } as never;
        }
        return {} as never;
      });
      const storage = new S3MediaStorage();
      await storage.putFile('users/u1/streamed.bin', source, payload.length, checksum);
      const command = sendSpy.mock.calls[0][0] as PutObjectCommand;
      expect(command.input.ContentLength).toBe(payload.length);
      expect(command.input.ChecksumSHA256).toBe(checksumBase64);
      expect(command.input.Body).toBeDefined();
      expect(command.input.ServerSideEncryption).toBe('AES256');
      expect(sendSpy.mock.calls[1][0]).toBeInstanceOf(HeadObjectCommand);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });

  it('does not delete an existing S3 key when pre-upload checksum validation fails', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'momentia-s3-invalid-checksum-'));
    const source = join(stage, 'upload.bin');
    await writeFile(source, Buffer.from('payload'));
    try {
      const storage = new S3MediaStorage();
      await expect(storage.putFile('users/u1/existing.bin', source, 7, 'invalid-checksum'))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });

  it('deletes an S3 object when its post-upload checksum does not match', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'momentia-s3-checksum-mismatch-'));
    const source = join(stage, 'upload.bin');
    const payload = Buffer.from('streamed-s3-content');
    await writeFile(source, payload);
    sendSpy.mockImplementation(async (command: any) => {
      if (command instanceof PutObjectCommand) {
        const body = command.input.Body;
        if (!body) throw new Error('Missing upload body');
        for await (const _chunk of body as AsyncIterable<Uint8Array>) { /* consume upload stream */ }
        return {} as never;
      }
      if (command instanceof HeadObjectCommand) {
        return { ContentLength: payload.length, ChecksumSHA256: 'mismatched' } as never;
      }
      return {} as never;
    });
    try {
      const storage = new S3MediaStorage();
      const checksum = createHash('sha256').update(payload).digest('hex');
      await expect(storage.putFile('users/u1/mismatch.bin', source, payload.length, checksum))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(sendSpy.mock.calls.some(([command]) => command instanceof DeleteObjectCommand)).toBe(true);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });

  it('removes a newly uploaded S3 object when post-upload verification is unavailable', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'momentia-s3-head-failure-'));
    const source = join(stage, 'upload.bin');
    const payload = Buffer.from('verified-after-upload');
    await writeFile(source, payload);
    sendSpy.mockImplementation(async (command: any) => {
      if (command instanceof PutObjectCommand) {
        const body = command.input.Body;
        if (!body) throw new Error('Missing upload body');
        for await (const _chunk of body as AsyncIterable<Uint8Array>) { /* consume upload stream */ }
        return {} as never;
      }
      if (command instanceof HeadObjectCommand) throw new Error('S3 HEAD unavailable');
      return {} as never;
    });
    try {
      const storage = new S3MediaStorage();
      const checksum = createHash('sha256').update(payload).digest('hex');
      await expect(storage.putFile('users/u1/head-failure.bin', source, payload.length, checksum))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(sendSpy.mock.calls.some(([command]) => command instanceof DeleteObjectCommand)).toBe(true);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });

  it('rejects unsafe S3 object keys before making remote requests', async () => {
    const storage = new S3MediaStorage();
    await expect(storage.put('../escape.bin', Buffer.from('x'))).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(storage.remove('/absolute.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(storage.read('nested\\\\escape.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('uses the configured customer-managed KMS key when provided', async () => {
    process.env.MEDIA_S3_SSE_KMS_KEY_ID = 'arn:aws:kms:us-east-1:123456789012:key/momentia';
    const storage = new S3MediaStorage();
    await storage.put('users/u1/photo.bin', Buffer.from('photo'));
    const command = sendSpy.mock.calls[0][0] as PutObjectCommand;
    expect(command.input.ServerSideEncryption).toBe('aws:kms');
    expect(command.input.SSEKMSKeyId).toBe(process.env.MEDIA_S3_SSE_KMS_KEY_ID);
  });
});


describe('S3MediaStorage read and delete contract', () => {
  const originalBucket = process.env.MEDIA_S3_BUCKET;
  let sendSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.MEDIA_S3_BUCKET = 'momentia-test';
    sendSpy = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
  });

  afterEach(() => {
    sendSpy.mockRestore();
    if (originalBucket === undefined) delete process.env.MEDIA_S3_BUCKET;
    else process.env.MEDIA_S3_BUCKET = originalBucket;
  });

  it('reads the complete object body from S3', async () => {
    const payload = Buffer.from('remote-media');
    sendSpy.mockResolvedValueOnce({
      Body: { transformToByteArray: async () => new Uint8Array(payload) },
    } as never);
    const storage = new S3MediaStorage();
    await expect(storage.read('users/u1/photo.bin')).resolves.toEqual(payload);
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });

  it('rejects an S3 read response without a body', async () => {
    sendSpy.mockResolvedValueOnce({ Body: undefined } as never);
    const storage = new S3MediaStorage();
    await expect(storage.read('users/u1/missing.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('opens an S3 object as a stream and reports its verified content length', async () => {
    const chunks = [Buffer.from('remote-'), Buffer.from('stream')];
    const body = {
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    };
    sendSpy.mockResolvedValueOnce({ Body: body, ContentLength: 13 } as never);
    const storage = new S3MediaStorage();
    const opened = await storage.openReadStream('users/u1/stream.bin', 13);
    const received: Buffer[] = [];
    for await (const chunk of opened.stream) received.push(Buffer.from(chunk));
    expect(opened.sizeBytes).toBe(13);
    expect(Buffer.concat(received).toString()).toBe('remote-stream');
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });

  it('rejects missing, unknown-size, and mismatched S3 stream responses', async () => {
    const storage = new S3MediaStorage();
    sendSpy.mockResolvedValueOnce({ Body: undefined, ContentLength: 4 } as never);
    await expect(storage.openReadStream('users/u1/a.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockResolvedValueOnce({ Body: { async *[Symbol.asyncIterator]() {} } } as never);
    await expect(storage.openReadStream('users/u1/b.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockResolvedValueOnce({ Body: { async *[Symbol.asyncIterator]() {} }, ContentLength: 5 } as never);
    await expect(storage.openReadStream('users/u1/c.bin', 6)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('deletes S3 objects using their opaque storage keys', async () => {
    const storage = new S3MediaStorage();
    await storage.remove('users/u1/delete-me.bin');
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(DeleteObjectCommand);
    expect((sendSpy.mock.calls[0][0] as DeleteObjectCommand).input.Key).toBe('users/u1/delete-me.bin');
  });

  it('maps remote read and delete failures to service-unavailable errors', async () => {
    const storage = new S3MediaStorage();
    sendSpy.mockRejectedValueOnce(new Error('S3 read failed'));
    await expect(storage.read('users/u1/read-error.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockRejectedValueOnce(new Error('S3 delete failed'));
    await expect(storage.remove('users/u1/delete-error.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not expose a local path for remote objects', async () => {
    const storage = new S3MediaStorage();
    await expect(storage.locate('users/u1/photo.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe('RoutedMediaStorage provider selection', () => {
  const previousProvider = process.env.MEDIA_STORAGE_PROVIDER;

  afterEach(() => {
    if (previousProvider === undefined) delete process.env.MEDIA_STORAGE_PROVIDER;
    else process.env.MEDIA_STORAGE_PROVIDER = previousProvider;
  });

  it('routes each storage operation to the explicitly selected provider', async () => {
    const local = {
      put: jest.fn().mockResolvedValue(undefined),
      putFile: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
      locate: jest.fn().mockResolvedValue('/media/file'),
      read: jest.fn().mockResolvedValue(Buffer.from('local')),
      openReadStream: jest.fn().mockResolvedValue({ stream: null, sizeBytes: 5 }),
    };
    const remote = {
      put: jest.fn().mockResolvedValue(undefined),
      putFile: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
      locate: jest.fn().mockResolvedValue('/remote/file'),
      read: jest.fn().mockResolvedValue(Buffer.from('remote')),
      openReadStream: jest.fn().mockResolvedValue({ stream: null, sizeBytes: 6 }),
    };
    const storage = new RoutedMediaStorage(local as any, remote as any);
    const payload = Buffer.from('payload');
    await storage.put('key', payload, 's3');
    await storage.putFile('key', '/tmp/stage', 7, 'a'.repeat(64), 'local');
    await storage.remove('key', 's3');
    await storage.locate('key', 7, 'local');
    await storage.read('key', 's3');
    await storage.openReadStream('key', 7, 'local');
    expect(remote.put).toHaveBeenCalledWith('key', payload);
    expect(local.putFile).toHaveBeenCalledWith('key', '/tmp/stage', 7, 'a'.repeat(64));
    expect(remote.remove).toHaveBeenCalledWith('key');
    expect(local.locate).toHaveBeenCalledWith('key', 7);
    expect(remote.read).toHaveBeenCalledWith('key');
    expect(local.openReadStream).toHaveBeenCalledWith('key', 7);
    expect(local.put).not.toHaveBeenCalled();
  });

  it('uses the configured default provider and rejects unknown providers', async () => {
    process.env.MEDIA_STORAGE_PROVIDER = 's3';
    const local = { put: jest.fn() };
    const remote = { put: jest.fn().mockResolvedValue(undefined) };
    const storage = new RoutedMediaStorage(local as any, remote as any);
    await storage.put('key', Buffer.from('x'));
    expect(remote.put).toHaveBeenCalledWith('key', Buffer.from('x'));
    await expect(storage.put('key', Buffer.from('x'), 'unknown')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});


describe('S3MediaStorage read and delete contract', () => {
  const originalBucket = process.env.MEDIA_S3_BUCKET;
  let sendSpy: jest.SpyInstance;
  beforeEach(() => {
    process.env.MEDIA_S3_BUCKET = 'momentia-test';
    sendSpy = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
  });
  afterEach(() => {
    sendSpy.mockRestore();
    if (originalBucket === undefined) delete process.env.MEDIA_S3_BUCKET;
    else process.env.MEDIA_S3_BUCKET = originalBucket;
  });
  it('reads the complete object body from S3', async () => {
    const payload = Buffer.from('remote-media');
    sendSpy.mockResolvedValueOnce({Body:{transformToByteArray:async()=>new Uint8Array(payload)}} as never);
    const storage = new S3MediaStorage();
    await expect(storage.read('users/u1/photo.bin')).resolves.toEqual(payload);
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });
  it('rejects an S3 read response without a body', async () => {
    sendSpy.mockResolvedValueOnce({Body:undefined} as never);
    await expect(new S3MediaStorage().read('users/u1/missing.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('opens an S3 object as a stream and reports its content length', async () => {
    const chunks=[Buffer.from('remote-'),Buffer.from('stream')];
    const body={async *[Symbol.asyncIterator](){for(const chunk of chunks) yield chunk;}};
    sendSpy.mockResolvedValueOnce({Body:body,ContentLength:13} as never);
    const opened=await new S3MediaStorage().openReadStream('users/u1/stream.bin',13);
    const received:Buffer[]=[];
    for await(const chunk of opened.stream) received.push(Buffer.from(chunk));
    expect(opened.sizeBytes).toBe(13);
    expect(Buffer.concat(received).toString()).toBe('remote-stream');
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });
  it('rejects missing, unknown-size, and mismatched S3 stream responses', async () => {
    const storage=new S3MediaStorage();
    sendSpy.mockResolvedValueOnce({Body:undefined,ContentLength:4} as never);
    await expect(storage.openReadStream('users/u1/a.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockResolvedValueOnce({Body:{async *[Symbol.asyncIterator](){}}} as never);
    await expect(storage.openReadStream('users/u1/b.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockResolvedValueOnce({Body:{async *[Symbol.asyncIterator](){ }},ContentLength:5} as never);
    await expect(storage.openReadStream('users/u1/c.bin',6)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('deletes S3 objects using their opaque storage keys', async () => {
    await new S3MediaStorage().remove('users/u1/delete-me.bin');
    expect(sendSpy.mock.calls[0][0]).toBeInstanceOf(DeleteObjectCommand);
    expect((sendSpy.mock.calls[0][0] as DeleteObjectCommand).input.Key).toBe('users/u1/delete-me.bin');
  });
  it('maps remote read and delete failures to service-unavailable errors', async () => {
    const storage=new S3MediaStorage();
    sendSpy.mockRejectedValueOnce(new Error('S3 read failed'));
    await expect(storage.read('users/u1/read-error.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    sendSpy.mockRejectedValueOnce(new Error('S3 delete failed'));
    await expect(storage.remove('users/u1/delete-error.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('does not expose a local path for remote objects', async () => {
    await expect(new S3MediaStorage().locate('users/u1/photo.bin')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe('RoutedMediaStorage provider selection', () => {
  const previousProvider=process.env.MEDIA_STORAGE_PROVIDER;
  afterEach(()=>{if(previousProvider===undefined) delete process.env.MEDIA_STORAGE_PROVIDER; else process.env.MEDIA_STORAGE_PROVIDER=previousProvider;});
  it('routes each storage operation to the explicitly selected provider', async () => {
    const local={put:jest.fn().mockResolvedValue(undefined),putFile:jest.fn().mockResolvedValue(undefined),remove:jest.fn().mockResolvedValue(undefined),locate:jest.fn().mockResolvedValue('/media/file'),read:jest.fn().mockResolvedValue(Buffer.from('local')),openReadStream:jest.fn().mockResolvedValue({stream:null,sizeBytes:5})};
    const remote={put:jest.fn().mockResolvedValue(undefined),putFile:jest.fn().mockResolvedValue(undefined),remove:jest.fn().mockResolvedValue(undefined),locate:jest.fn().mockResolvedValue('/remote/file'),read:jest.fn().mockResolvedValue(Buffer.from('remote')),openReadStream:jest.fn().mockResolvedValue({stream:null,sizeBytes:6})};
    const storage=new RoutedMediaStorage(local as any,remote as any);
    const payload=Buffer.from('payload');
    await storage.put('key',payload,'s3'); await storage.putFile('key','/tmp/stage',7,'a'.repeat(64),'local');
    await storage.remove('key','s3'); await storage.locate('key',7,'local'); await storage.read('key','s3'); await storage.openReadStream('key',7,'local');
    expect(remote.put).toHaveBeenCalledWith('key',payload);
    expect(local.putFile).toHaveBeenCalledWith('key','/tmp/stage',7,'a'.repeat(64));
    expect(remote.remove).toHaveBeenCalledWith('key'); expect(local.locate).toHaveBeenCalledWith('key',7);
    expect(remote.read).toHaveBeenCalledWith('key'); expect(local.openReadStream).toHaveBeenCalledWith('key',7);
    expect(local.put).not.toHaveBeenCalled();
  });
  it('uses the configured default provider and rejects unknown providers', async () => {
    process.env.MEDIA_STORAGE_PROVIDER='s3';
    const local={put:jest.fn()}; const remote={put:jest.fn().mockResolvedValue(undefined)};
    const storage=new RoutedMediaStorage(local as any,remote as any);
    await storage.put('key',Buffer.from('x'));
    expect(remote.put).toHaveBeenCalledWith('key',Buffer.from('x'));
    await expect(storage.put('key',Buffer.from('x'),'unknown')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
