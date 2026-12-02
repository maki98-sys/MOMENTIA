import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, createWriteStream, Dirent } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { lstat, mkdir, readdir, rename, rm, stat, writeFile, readFile } from 'fs/promises';
import { join, resolve } from 'path';

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return hash.digest('hex');
}

function s3EncryptionParams(): { ServerSideEncryption: 'AES256' | 'aws:kms'; SSEKMSKeyId?: string } {
  const kmsKeyId = process.env.MEDIA_S3_SSE_KMS_KEY_ID?.trim();
  return kmsKeyId
    ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: kmsKeyId }
    : { ServerSideEncryption: 'AES256' };
}

/** Reject existing symlinks before path-based filesystem operations. This is a
 * defense-in-depth preflight check, not an atomic openat/openat2 guarantee;
 * the media root must remain writable only by trusted service identities. */
async function assertNoSymlinkPath(root: string, target: string, createParents = false): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new ServiceUnavailableException('Media storage root must be a real directory.');
  }
  const relative = target.slice(root.length + 1);
  const segments = relative.split('/');
  let current = root;
  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index]);
    const parent = index < segments.length - 1;
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new ServiceUnavailableException('Symbolic links are not allowed in media storage.');
      if (parent && !info.isDirectory()) throw new ServiceUnavailableException('Media storage path parent is not a directory.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (createParents && parent) await mkdir(current, { mode: 0o700 });
    }
  }
}

/**
 * Storage boundary for original media and generated variants.
 * The API stores opaque keys in PostgreSQL; physical paths never leave this adapter.
 * A remote object-store implementation can replace this provider without changing
 * upload, authorization, quota, or processing orchestration.
 */
export abstract class MediaStorage {
  abstract put(storageKey: string, bytes: Buffer, provider?: string): Promise<void>;
  abstract putFile(storageKey: string, filePath: string, expectedSize: number, checksumSha256: string, provider?: string): Promise<void>;
  abstract remove(storageKey: string, provider?: string): Promise<void>;
  abstract locate(storageKey: string, expectedSize?: number, provider?: string): Promise<string>;
  abstract read(storageKey: string, provider?: string): Promise<Buffer>;
  abstract openReadStream(storageKey: string, expectedSize?: number, provider?: string): Promise<{ stream: Readable; sizeBytes: number }>;
  abstract listObjects(prefix?: string, continuationToken?: string, limit?: number, provider?: string): Promise<{ objects: Array<{ key: string; size: number }>; nextToken?: string }>;
  abstract objectExists(storageKey: string, provider?: string): Promise<boolean>;
}

@Injectable()
export class LocalMediaStorage extends MediaStorage {
  private readonly root = resolve(process.env.MEDIA_STORAGE_DIR || '/var/lib/momentia/media');

  private pathFor(storageKey: string): string {
    if (!storageKey || storageKey.startsWith('/') || storageKey.includes('..') || storageKey.includes('\\') || storageKey.includes('\0')) {
      throw new ServiceUnavailableException('Invalid media storage key.');
    }
    const target = resolve(join(this.root, storageKey));
    if (!target.startsWith(this.root + '/') ) throw new ServiceUnavailableException('Invalid media storage destination.');
    return target;
  }

  async put(storageKey: string, bytes: Buffer, _provider?: string): Promise<void> {
    const destination = this.pathFor(storageKey);
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      await assertNoSymlinkPath(this.root, destination, true);
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      await rename(temporary, destination);
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new ServiceUnavailableException('Media storage is unavailable.');
    }
  }

  async putFile(storageKey: string, filePath: string, expectedSize: number, checksumSha256: string, _provider?: string): Promise<void> {
    const destination = this.pathFor(storageKey);
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      const sourceInfo = await stat(filePath);
      if (!sourceInfo.isFile() || sourceInfo.size !== expectedSize || expectedSize < 1) {
        throw new Error('Staged upload size mismatch');
      }
      await assertNoSymlinkPath(this.root, destination, true);
      await pipeline(
        createReadStream(filePath),
        createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
      );
      const copied = await stat(temporary);
      if (copied.size !== expectedSize || await sha256File(temporary) !== checksumSha256.toLowerCase()) throw new Error('Stored media integrity mismatch');
      await rename(temporary, destination);
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new ServiceUnavailableException('Media storage is unavailable.');
    }
  }

  async remove(storageKey: string, _provider?: string): Promise<void> {
    const target = this.pathFor(storageKey);
    await assertNoSymlinkPath(this.root, target);
    await rm(target, { force: true });
  }

  async read(storageKey: string, _provider?: string): Promise<Buffer> {
    const target = await this.locate(storageKey);
    try { return await readFile(target); }
    catch { throw new ServiceUnavailableException('Media content is unavailable.'); }
  }

  async openReadStream(storageKey: string, expectedSize?: number, _provider?: string): Promise<{ stream: Readable; sizeBytes: number }> {
    const target = await this.locate(storageKey, expectedSize);
    const info = await stat(target);
    return { stream: createReadStream(target), sizeBytes: info.size };
  }

  async listObjects(prefix = '', continuationToken?: string, limit = 100, _provider?: string): Promise<{ objects: Array<{ key: string; size: number }>; nextToken?: string }> {
    if (prefix.startsWith('/') || prefix.includes('..') || prefix.includes('\\') || prefix.includes('\0')) {
      throw new ServiceUnavailableException('Invalid media inventory prefix.');
    }
    const batch = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const objects: Array<{ key: string; size: number }> = [];
    const walk = async (directory: string, relative: string): Promise<void> => {
      // Inventory must remain strictly read-only: unlike write/read path
      // validation, never call assertNoSymlinkPath here because it mkdirs root.
      const directoryInfo = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!directoryInfo) return;
      if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
        throw new ServiceUnavailableException('Media inventory directories must be real directories.');
      }
      const entries: Dirent[] = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException): Dirent[] => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of entries.sort((a, b) => {
        // Compare the full object-key prefix: directory entries sort as
        // "name/", not just "name", so DFS preserves global key order.
        const left = a.name + (a.isDirectory() ? '/' : '');
        const right = b.name + (b.isDirectory() ? '/' : '');
        return left < right ? -1 : left > right ? 1 : 0;
      })) {
        const key = relative ? relative + '/' + entry.name : entry.name;
        const target = join(directory, entry.name);
        const info = await lstat(target);
        if (info.isSymbolicLink()) throw new ServiceUnavailableException('Symbolic links are not allowed in media inventory.');
        if (info.isDirectory()) await walk(target, key);
        else if (info.isFile() && key.startsWith(prefix) && (!continuationToken || key > continuationToken)) {
          objects.push({ key, size: info.size });
          if (objects.length > batch) return;
        }
        if (objects.length > batch) return;
      }
    };
    await walk(this.root, '');
    const hasMore = objects.length > batch;
    const page = objects.slice(0, batch);
    return { objects: page, ...(hasMore && page.length ? { nextToken: page[page.length - 1].key } : {}) };
  }

  async objectExists(storageKey: string, _provider?: string): Promise<boolean> {
    const target=this.pathFor(storageKey);
    const rootInfo=await lstat(this.root).catch((error:NodeJS.ErrnoException)=>{
      if(error.code==='ENOENT') return null;
      throw error;
    });
    if(!rootInfo) return false;
    if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory()) throw new ServiceUnavailableException('Media storage root must be a real directory.');
    const relative=target.slice(this.root.length+1);
    const segments=relative.split('/');
    let current=this.root;
    for(let index=0;index<segments.length;index++) {
      current=join(current,segments[index]);
      const info=await lstat(current).catch((error:NodeJS.ErrnoException)=>{
        if(error.code==='ENOENT') return null;
        throw error;
      });
      if(!info) return false;
      if(info.isSymbolicLink()) throw new ServiceUnavailableException('Symbolic links are not allowed in media storage.');
      if(index<segments.length-1&&!info.isDirectory()) return false;
      if(index===segments.length-1) return info.isFile();
    }
    return false;
  }

  async locate(storageKey: string, expectedSize?: number): Promise<string> {
    const target = this.pathFor(storageKey);
    await assertNoSymlinkPath(this.root, target);
    const info = await stat(target).catch(() => null);
    if (!info || !info.isFile() || (expectedSize !== undefined && info.size !== expectedSize)) {
      throw new ServiceUnavailableException('Media content is unavailable.');
    }
    return target;
  }
}


@Injectable()
export class S3MediaStorage extends MediaStorage {
  private readonly bucket = process.env.MEDIA_S3_BUCKET!;
  private readonly client = new S3Client({
    region: process.env.MEDIA_S3_REGION || 'us-east-1',
    endpoint: process.env.MEDIA_S3_ENDPOINT || undefined,
    forcePathStyle: process.env.MEDIA_S3_FORCE_PATH_STYLE === 'true',
    credentials: process.env.MEDIA_S3_ACCESS_KEY_ID && process.env.MEDIA_S3_SECRET_ACCESS_KEY
      ? { accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID, secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY }
      : undefined,
  });

  private key(storageKey: string): string {
    if (!storageKey || storageKey.startsWith('/') || storageKey.includes('..') || storageKey.includes('\\') || storageKey.includes('\0')) {
      throw new ServiceUnavailableException('Invalid media storage key.');
    }
    return storageKey;
  }

  async put(storageKey: string, bytes: Buffer, _provider?: string): Promise<void> {
    try { await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.key(storageKey), Body: bytes, ...s3EncryptionParams() })); }
    catch { throw new ServiceUnavailableException('Remote media storage is unavailable.'); }
  }

  async putFile(storageKey: string, filePath: string, expectedSize: number, checksumSha256: string, _provider?: string): Promise<void> {
    const key = this.key(storageKey);
    const expected = Buffer.from(checksumSha256, 'hex').toString('base64');
    let putSucceeded = false;
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size !== expectedSize || expectedSize < 1 || !/^[a-f0-9]{64}$/i.test(checksumSha256)) {
        throw new Error('Staged upload size or checksum is invalid');
      }
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: createReadStream(filePath),
        ContentLength: info.size,
        ChecksumSHA256: expected,
        ...s3EncryptionParams(),
      }));
      putSucceeded = true;
      const stored = await this.client.send(new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ChecksumMode: 'ENABLED',
      }));
      if (Number(stored.ContentLength) !== info.size || stored.ChecksumSHA256 !== expected) {
        throw new Error('Uploaded media object failed size or SHA-256 verification');
      }
    } catch {
      if (putSucceeded) await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })).catch(() => undefined);
      throw new ServiceUnavailableException('Remote media storage is unavailable or failed integrity verification.');
    }
  }

  async remove(storageKey: string, _provider?: string): Promise<void> {
    try { await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.key(storageKey) })); }
    catch { throw new ServiceUnavailableException('Remote media deletion failed.'); }
  }

  async read(storageKey: string, _provider?: string): Promise<Buffer> {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(storageKey) }));
      if (!response.Body) throw new Error('Object body missing');
      return Buffer.from(await response.Body.transformToByteArray());
    } catch { throw new ServiceUnavailableException('Remote media content is unavailable.'); }
  }

  async openReadStream(storageKey: string, expectedSize?: number, _provider?: string): Promise<{ stream: Readable; sizeBytes: number }> {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(storageKey) }));
      if (!response.Body || response.ContentLength === undefined ||
          (expectedSize !== undefined && response.ContentLength !== expectedSize)) {
        throw new Error('Object size mismatch or body missing');
      }
      return { stream: Readable.from(response.Body as AsyncIterable<Uint8Array>), sizeBytes: response.ContentLength };
    } catch { throw new ServiceUnavailableException('Remote media content is unavailable.'); }
  }

  async listObjects(prefix = '', continuationToken?: string, limit = 100): Promise<{ objects: Array<{ key: string; size: number }>; nextToken?: string }> {
    if (prefix.startsWith('/') || prefix.includes('..') || prefix.includes('\\') || prefix.includes('\0')) {
      throw new ServiceUnavailableException('Invalid media inventory prefix.');
    }
    const batch = Math.min(Math.max(Number(limit) || 100, 1), 500);
    try {
      const response = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix || undefined,
        ContinuationToken: continuationToken,
        MaxKeys: batch,
      }));
      const objects = (response.Contents ?? [])
        .filter(item => typeof item.Key === 'string' && Number.isSafeInteger(item.Size) && Number(item.Size) >= 0)
        .map(item => ({ key: String(item.Key), size: Number(item.Size) }));
      return { objects, ...(response.IsTruncated && response.NextContinuationToken ? { nextToken: response.NextContinuationToken } : {}) };
    } catch {
      throw new ServiceUnavailableException('Remote media inventory is unavailable.');
    }
  }

  async objectExists(storageKey: string, _provider?: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({Bucket:this.bucket,Key:this.key(storageKey)}));
      return true;
    } catch(error) {
      const candidate=error as { name?:string; $metadata?:{httpStatusCode?:number} };
      if(candidate.name==='NotFound'||candidate.name==='NoSuchKey'||candidate.$metadata?.httpStatusCode===404) return false;
      throw new ServiceUnavailableException('Remote media existence check is unavailable.');
    }
  }

  async locate(_storageKey: string, _expectedSize?: number, _provider?: string): Promise<string> {
    throw new ServiceUnavailableException('Remote objects do not have local filesystem paths.');
  }
}


@Injectable()
export class RoutedMediaStorage extends MediaStorage {
  constructor(private readonly local: LocalMediaStorage, private readonly remote: S3MediaStorage) { super(); }
  private select(provider?: string): MediaStorage {
    const selected = provider ?? process.env.MEDIA_STORAGE_PROVIDER ?? 'local';
    if (selected === 'local') return this.local;
    if (selected === 's3') return this.remote;
    throw new ServiceUnavailableException('Unknown media storage provider.');
  }
  put(key: string, bytes: Buffer, provider?: string) { return this.select(provider).put(key,bytes); }
  putFile(key: string, filePath: string, expectedSize: number, checksumSha256: string, provider?: string) { return this.select(provider).putFile(key,filePath,expectedSize,checksumSha256); }
  remove(key: string, provider?: string) { return this.select(provider).remove(key); }
  locate(key: string, size?: number, provider?: string) { return this.select(provider).locate(key,size); }
  read(key: string, provider?: string) { return this.select(provider).read(key); }
  openReadStream(key: string, size?: number, provider?: string) { return this.select(provider).openReadStream(key,size); }
  listObjects(prefix?: string, continuationToken?: string, limit?: number, provider?: string) { return this.select(provider).listObjects(prefix,continuationToken,limit); }
  objectExists(key: string, provider?: string) { return this.select(provider).objectExists(key); }
}
